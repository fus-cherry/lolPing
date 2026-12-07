import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { CQZ_LIMITS, type DeskAudience, type DeskError, type DeskInbox, type DeskMember, type DeskRequest,
  type DeskResult, type DeskRoom, type DeskSelection, type RoomPhase } from '../../shared/cqz/desk';
import { sanitizeText } from '../../shared/roomProtocol';

export type DeskSnapshot = { rooms: DeskRoom[]; members: DeskMember[]; inbox: DeskInbox[] };
const good = <T>(value: T): DeskResult<T> => ({ ok: true, value });
const bad = (error: DeskError): DeskResult<never> => ({ ok: false, error });
const normalized = (name: string): string => name.normalize('NFKC').trim().toLowerCase();

/** Authoritative host desk. UI focus is never used to authorize or route a command. */
export class CqzDesk extends EventEmitter {
  private rooms = new Map<string, DeskRoom>();
  private members = new Map<string, DeskMember>();
  private inbox = new Map<string, DeskInbox>();
  private readonly senderOffset = new Map<string, number>();
  private readonly roomOrder = new Map<string, string[]>();
  private readonly pending = new Map<string, DeskRequest>();

  constructor(private readonly now: () => number = Date.now, private readonly id: () => string = randomUUID) { super(); }

  restoreRooms(data: unknown): void {
    if (!Array.isArray(data) || this.rooms.size > 0) return;
    for (const r of data.slice(0, 128)) {
      if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^[a-f0-9-]{36}$/.test(r.id) ||
        typeof r.name !== 'string' || !this.checkName(r.name).ok || !['open', 'paused', 'closed', 'archived'].includes(r.phase) ||
        !Number.isSafeInteger(r.epoch) || r.epoch < 1 || this.rooms.has(r.id)) continue;
      const phase = (r.phase === 'open' || r.phase === 'paused') && this.activeRoomCount() >= CQZ_LIMITS.openRooms ? 'closed' : r.phase;
      this.rooms.set(r.id, { id: r.id, name: r.name, phase, epoch: r.epoch + 1, pinned: r.pinned === true, muted: r.muted === true, onlyTasks: r.onlyTasks === true });
    }
  }

  restoreHistory(members: unknown, inbox: unknown): void {
    if (Array.isArray(members)) {
      for (const m of members.slice(0, 4096)) {
        if (!m || typeof m !== 'object' || typeof m.roomId !== 'string' || !this.rooms.has(m.roomId) ||
          typeof m.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(m.id) ||
          typeof m.name !== 'string' || m.name.length > 128 || this.members.has(this.memberKey(m.roomId, m.id))) continue;
        this.members.set(this.memberKey(m.roomId, m.id), { id: m.id, roomId: m.roomId, name: m.name, phase: 'offline', session: this.id() });
      }
    }
    if (Array.isArray(inbox)) {
      for (const e of inbox.slice(0, 128_000)) {
        if (!e || typeof e !== 'object' || e.kind !== 'message' || typeof e.id !== 'string' || this.inbox.has(e.id) ||
          typeof e.roomId !== 'string' || !this.rooms.has(e.roomId) || typeof e.actorId !== 'string' ||
          typeof e.text !== 'string' || typeof e.time !== 'number' || !Number.isSafeInteger(e.time) ||
          e.time < this.now() - 7 * 86_400_000 || e.time > this.now() + 60_000) continue;
        const text = sanitizeText(e.text);
        if (text) this.addEvent({ id: e.id, roomId: e.roomId, actorId: e.actorId, kind: 'message',
          text, time: e.time, unread: e.unread === true, task: e.task === true });
      }
    }
  }

  history(): DeskSnapshot {
    const data = this.snapshot();
    return { ...data, inbox: data.inbox.filter((e) => e.kind === 'message') };
  }

  clearHistory(roomId: string): boolean {
    if (!this.rooms.has(roomId)) return false;
    const order = this.roomOrder.get(roomId);
    if (!order) return true;
    const retained: string[] = [];
    for (const id of order) {
      if (this.inbox.get(id)?.kind === 'message') this.inbox.delete(id);
      else retained.push(id);
    }
    this.roomOrder.set(roomId, retained);
    this.emit('state');
    return true;
  }

  snapshot(): DeskSnapshot {
    this.expireRequests();
    this.pruneHistory();
    return {
      rooms: [...this.rooms.values()].map((r) => ({ ...r })),
      members: [...this.members.values()].map((m) => ({ ...m })),
      inbox: [...this.inbox.values()].sort((a, b) => b.time - a.time)
        .map((e) => e.kind === 'join' ? { ...e, request: { ...e.request } } : { ...e }),
    };
  }

  create(name: string): DeskResult<DeskRoom> {
    if (this.activeRoomCount() >= CQZ_LIMITS.openRooms) return bad('capacity');
    const checked = this.checkName(name);
    if (!checked.ok) return checked;
    if (this.rooms.size >= 128) return bad('capacity');
    const room: DeskRoom = { id: this.id(), name: checked.value, phase: 'open', epoch: 1, pinned: false, muted: false };
    this.rooms.set(room.id, room);
    this.emit('state');
    return good({ ...room });
  }

  move(roomId: string, before: string, delta: -1 | 1): boolean {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    const all = [...this.rooms.values()];
    const group = all.filter((r) => r.pinned === room.pinned);
    const index = group.findIndex((r) => r.id === roomId);
    const neighbor = group[index + delta];
    // Require the exact neighbor observed by the UI, even if another view just reordered it.
    if (!neighbor || neighbor.id !== before) return false;
    const left = all.indexOf(room);
    const right = all.indexOf(neighbor);
    [all[left], all[right]] = [all[right], all[left]];
    this.rooms = new Map(all.map((r) => [r.id, r]));
    this.emit('state');
    return true;
  }

  rename(roomId: string, name: string): DeskResult<DeskRoom> {
    const room = this.rooms.get(roomId);
    if (!room || room.phase === 'archived') return bad('invalid');
    const checked = this.checkName(name, roomId);
    if (!checked.ok) return checked;
    room.name = checked.value;
    this.emit('state');
    return good({ ...room });
  }

  phase(roomId: string, phase: RoomPhase): DeskResult<DeskRoom> {
    const room = this.rooms.get(roomId);
    if (!room) return bad('invalid');
    if (room.phase === phase) return good({ ...room });
    if (room.phase === 'archived') return bad('invalid');
    if (phase === 'archived' && room.phase !== 'closed') return bad('roomClosed');
    if ((phase === 'open' || phase === 'paused') && room.phase === 'closed' && this.activeRoomCount() >= CQZ_LIMITS.openRooms)
      return bad('capacity');
    if (phase === 'closed' || phase === 'archived' || room.phase === 'closed') {
      room.epoch++;
      for (const member of this.members.values()) {
        if (member.roomId !== roomId) continue;
        member.phase = 'offline';
        member.session = this.id();
      }
    }
    if (phase !== 'open') {
      for (const request of [...this.pending.values()]) {
        if (request.roomId === roomId) this.finishRequest(request, 'withdrawn');
      }
    }
    room.phase = phase;
    this.emit('state');
    return good({ ...room });
  }

  deleteArchived(roomId: string, epoch: number): boolean {
    const room = this.rooms.get(roomId);
    if (!room || room.phase !== 'archived' || room.epoch !== epoch) return false;
    this.rooms.delete(roomId);
    for (const [key, member] of this.members) {
      if (member.roomId !== roomId) continue;
      this.members.delete(key);
      this.senderOffset.delete(key);
    }
    for (const id of this.roomOrder.get(roomId) ?? []) {
      this.inbox.delete(id);
      this.pending.delete(id);
    }
    this.roomOrder.delete(roomId);
    this.emit('state');
    return true;
  }

  alerts(roomId: string, mode: 'all' | 'tasks' | 'mute'): boolean {
    const room = this.rooms.get(roomId);
    if (!room || room.phase === 'archived') return false;
    room.muted = mode === 'mute';
    room.onlyTasks = mode === 'tasks';
    this.emit('state');
    return true;
  }

  bulk(roomIds: readonly string[], action: 'pauseJoins' | 'pin' | 'unpin' | 'mute' | 'unmute'): Record<string, boolean> {
    const results: Record<string, boolean> = Object.create(null);
    for (const id of new Set(roomIds)) {
      const room = this.rooms.get(id);
      if (!room || room.phase === 'archived') { results[id] = false; continue; }
      if (action === 'pauseJoins') {
        results[id] = (room.phase === 'open' || room.phase === 'paused') && this.phase(id, 'paused').ok;
        continue;
      }
      if (action === 'pin' || action === 'unpin') room.pinned = action === 'pin';
      else { room.muted = action === 'mute'; room.onlyTasks = false; }
      results[id] = true;
    }
    this.emit('state');
    return results;
  }

  request(roomId: string, actorId: string, name: string): DeskResult<DeskRequest> {
    this.expireRequests();
    const room = this.rooms.get(roomId);
    if (!room || room.phase === 'archived' || room.phase === 'closed') return bad('roomClosed');
    if (room.phase !== 'open') return bad('roomPaused');
    if (!actorId || !name.trim() || name.length > 128) return bad('invalid');
    const requests = [...this.pending.values()].filter((r) => r.roomId === roomId);
    const existing = requests.find((r) => r.actorId === actorId);
    if (existing) return good({ ...existing });
    if (requests.length >= CQZ_LIMITS.pendingPerRoom || !this.hasSeats(roomId)) return bad('capacity');
    const request: DeskRequest = {
      id: this.id(), roomId, actorId, name: name.trim(), roomEpoch: room.epoch,
      phase: 'pending', expires: this.now() + CQZ_LIMITS.requestMs,
    };
    this.pending.set(request.id, request);
    this.addEvent({ id: request.id, kind: 'join', roomId, actorId, request, time: this.now() });
    this.emit('state');
    return good({ ...request });
  }

  decide(roomId: string, roomEpoch: number, requestId: string, approve: boolean): DeskResult<DeskMember | null> {
    this.expireRequests();
    const request = this.pending.get(requestId);
    const room = this.rooms.get(roomId);
    if (!request || request.roomId !== roomId || request.roomEpoch !== roomEpoch || room?.epoch !== roomEpoch) return bad('stale');
    if (room.phase !== 'open') return bad('roomPaused');
    if (approve && !this.hasSeats(roomId)) return bad('capacity');
    this.finishRequest(request, approve ? 'approved' : 'rejected');
    if (!approve) { this.emit('state'); return good(null); }
    const old = [...this.members.values()].find((m) => m.roomId === roomId && m.id === request.actorId);
    if (old?.phase === 'online') { this.emit('state'); return good({ ...old }); }
    const member: DeskMember = {
      id: request.actorId, roomId, name: request.name, phase: 'online', session: this.id(),
    };
    this.members.set(this.memberKey(roomId, member.id), member);
    this.emit('state');
    return good({ ...member });
  }

  withdraw(roomId: string, actorId: string, requestId: string): boolean {
    this.expireRequests();
    const request = this.pending.get(requestId);
    if (!request || request.roomId !== roomId || request.actorId !== actorId) return false;
    this.finishRequest(request, 'withdrawn');
    this.emit('state');
    return true;
  }

  disconnect(roomId: string, actorId: string, session: string): boolean {
    const member = this.members.get(this.memberKey(roomId, actorId));
    if (!member || member.session !== session || member.phase === 'offline') return false;
    member.phase = 'offline';
    this.emit('state');
    return true;
  }

  resume(roomId: string, actorId: string): DeskResult<DeskMember> {
    const room = this.rooms.get(roomId);
    const member = this.members.get(this.memberKey(roomId, actorId));
    if (!room || !this.deliverable(room) || !member || member.phase === 'online') return bad('stale');
    if (!this.hasSeats(roomId)) return bad('capacity');
    member.phase = 'online';
    this.senderOffset.delete(this.memberKey(roomId, actorId));
    member.session = this.id();
    this.emit('state');
    return good({ ...member });
  }

  remove(roomId: string, actorId: string, session: string): boolean {
    const key = this.memberKey(roomId, actorId);
    if (this.members.get(key)?.session !== session) return false;
    this.senderOffset.delete(key);
    this.members.delete(key);
    this.emit('state');
    return true;
  }

  audience(roomId: string): DeskAudience | null {
    const room = this.rooms.get(roomId);
    if (!room || !this.deliverable(room)) return null;
    const options = [...this.members.values()].filter((m) => m.roomId === roomId && m.phase === 'online')
      .map(({ id, session }) => ({ id, session }));
    return { roomId, roomEpoch: room.epoch, options };
  }

  /** Fast path for opening a composer: never sorts or copies the chat history. */
  roomChoices(): DeskRoom[] { return [...this.rooms.values()].map((room) => ({ ...room })); }

  quickRoom(roomId: string): { name: string; audience: DeskAudience; people: DeskMember[] } | null {
    const room = this.rooms.get(roomId);
    if (!room || !this.deliverable(room)) return null;
    const people = [...this.members.values()].filter((m) => m.roomId === roomId && m.phase === 'online').map((m) => ({ ...m }));
    return { name: room.name, people, audience: { roomId, roomEpoch: room.epoch, options: people.map(({ id, session }) => ({ id, session })) } };
  }

  target(audience: DeskAudience, selection: DeskSelection): DeskResult<DeskMember[]> {
    const room = this.rooms.get(audience.roomId);
    if (!room || !this.deliverable(room) || audience.roomEpoch !== room.epoch) return bad('stale');
    const offered = new Map(audience.options.map((m) => [m.id, m.session]));
    const ids = selection === 'all' ? [...offered.keys()]
      : selection.length === 0 && offered.size === 1 ? [...offered.keys()] : [...new Set(selection)];
    if (!ids.length) return bad('empty');
    if (ids.some((id) => !offered.has(id))) return bad('invalidTarget');
    const live = ids.map((id) => this.members.get(this.memberKey(room.id, id)));
    if (live.some((m, i) => !m || m.phase !== 'online' || m.session !== offered.get(ids[i]))) return bad('stale');
    return good(live.flatMap((m) => m === undefined ? [] : [{ ...m }]));
  }

  receive(roomId: string, actorId: string, session: string, sequence: number, input: string): DeskResult<string> {
    const room = this.rooms.get(roomId);
    const key = this.memberKey(roomId, actorId);
    const member = this.members.get(key);
    if (!room || !this.deliverable(room) || member?.session !== session || member?.phase !== 'online') return bad('stale');
    const text = sanitizeText(input);
    if (!text || !Number.isSafeInteger(sequence) || sequence < 1) return bad('invalid');
    const last = this.senderOffset.get(key) ?? 0;
    if (sequence <= last) return bad('duplicate');
    this.senderOffset.set(key, sequence);
    const id = this.id();
    this.addEvent({ id, roomId, actorId, kind: 'message', text, unread: true, task: false, time: this.now() });
    this.emit('state');
    return good(id);
  }

  replyTo(eventId: string): DeskResult<DeskMember> {
    const e = this.inbox.get(eventId);
    if (e?.kind !== 'message') return bad('invalid');
    const room = this.rooms.get(e.roomId);
    const member = this.members.get(this.memberKey(e.roomId, e.actorId));
    if (!room || !this.deliverable(room) || member?.phase !== 'online') return bad('stale');
    return good({ ...member });
  }

  read(roomId: string, presentedIds: readonly string[]): number {
    let count = 0;
    for (const id of new Set(presentedIds)) {
      const e = this.inbox.get(id);
      if (e?.kind === 'message' && e.roomId === roomId && e.unread) { e.unread = false; count++; }
    }
    if (count) this.emit('state');
    return count;
  }

  setTask(eventId: string, task: boolean): boolean {
    const e = this.inbox.get(eventId);
    if (e?.kind !== 'message') return false;
    e.task = task;
    this.emit('state');
    return true;
  }

  private pruneHistory(): void {
    const cutoff = this.now() - 7 * 86_400_000;
    for (const [roomId, order] of this.roomOrder) {
      const keep = order.filter((id) => {
        const row = this.inbox.get(id);
        if (!row) return false;
        if (row.time < cutoff && !this.pending.has(id)) { this.inbox.delete(id); return false; }
        return true;
      });
      this.roomOrder.set(roomId, keep);
    }
  }

  private addEvent(event: DeskInbox): void {
    const order = this.roomOrder.get(event.roomId) ?? [];
    this.roomOrder.set(event.roomId, order);
    this.inbox.set(event.id, event);
    order.push(event.id);
    while (order.length > 1000) {
      const idx = order.findIndex((id) => !this.pending.has(id));
      if (idx === -1) break;
      const [id] = order.splice(idx, 1);
      this.inbox.delete(id);
    }
  }

  private finishRequest(request: DeskRequest, phase: Exclude<DeskRequest['phase'], 'pending'>): void {
    this.pending.delete(request.id);
    request.phase = phase;
  }

  private expireRequests(): void {
    for (const request of [...this.pending.values()]) if (request.expires <= this.now()) this.finishRequest(request, 'expired');
  }

  private checkName(raw: string, exceptId?: string): DeskResult<string> {
    const value = raw.trim();
    if (!value || /[\r\n\u0000-\u001f]/u.test(value) || [...new Intl.Segmenter().segment(value)].length > CQZ_LIMITS.roomName)
      return bad('invalid');
    if ([...this.rooms.values()].some((r) => r.id !== exceptId && normalized(r.name) === normalized(value))) return bad('duplicate');
    return good(value);
  }

  private memberKey(roomId: string, id: string): string { return JSON.stringify([roomId, id]); }
  private deliverable(room: DeskRoom): boolean { return room.phase === 'open' || room.phase === 'paused'; }
  private activeRoomCount(): number { return [...this.rooms.values()].filter((r) => this.deliverable(r)).length; }
  private hasSeats(roomId: string): boolean {
    const online = [...this.members.values()].filter((m) => m.phase === 'online');
    return online.length < CQZ_LIMITS.totalOnline && online.filter((m) => m.roomId === roomId).length < CQZ_LIMITS.onlinePerRoom;
  }
}
