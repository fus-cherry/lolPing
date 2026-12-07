import { assetList, assetPayload } from './assets';
import { CqzPrompts, promptKind } from './prompts';
import { readSignal, type CqzSignal, type CqzReceivedSignal } from '../../shared/cqz/signals';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Server, TLSSocket } from 'node:tls';
import { CqzDesk } from './desk';
import { isLanIPv4, makeInvite, newListener, openPeer, parseInvite, receiveFrames, sendFrame,
  type CqzCertificate, type CqzInvite, type WireObject, record } from './tls';
import { sanitizeText } from '../../shared/roomProtocol';
import { CQZ_LIMITS, type DeskAudience, type DeskMember, type DeskSelection, type RoomPhase, type CqzDispatch, type CqzGuestView, type CqzPromptKind } from '../../shared/cqz/desk';

type DeskConnection = { roomId: string; member: DeskMember; socket: TLSSocket };
type Entry = { roomId: string; actorId: string; requestId: string; roomEpoch: number; socket: TLSSocket };
export type Dispatch = CqzDispatch;
type GuestPhase = CqzGuestView['phase'];
const keyFor = (roomId: string, actorId: string) => JSON.stringify([roomId, actorId]);
const secret = () => randomBytes(32).toString('hex');
const matchSecret = (a: string, b: unknown): boolean =>
  typeof b === 'string' && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);

export class CqzHost extends EventEmitter {
  private server: Server | undefined;
  private endpoint: { host: string; port: number } | undefined;
  private socketSet = new Set<TLSSocket>();
  private retired = new WeakSet<TLSSocket>();
  private invites = new Map<string, string>();
  private pending = new Map<TLSSocket, Entry>();
  private online = new Map<TLSSocket, DeskConnection>();
  private signalLimits = new WeakMap<TLSSocket, { start: number; count: number }>();
  private resumes = new Map<string, { roomId: string; memberId: string; token: string }>();
  readonly dispatches = new Map<string, Dispatch>();
  private readonly sendAttempts = new Map<string, Map<string, string>>();
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly prompts = new CqzPrompts(() => this.emit('state'));

  constructor(readonly desk: CqzDesk, private readonly hostName: () => string, private readonly allowLoopback = false) {
    super();
    desk.on('state', () => this.emit('state'));
  }

  credentials(): { invites: [string, string][]; access: { roomId: string; memberId: string; token: string }[] } {
    return { invites: [...this.invites], access: [...this.resumes.values()] };
  }

  restoreCredentials(data: unknown): void {
    if (!record(data) || this.server) return;
    const state = this.desk.snapshot();
    const openRooms = new Set(state.rooms.filter((r) => r.phase === 'open' || r.phase === 'paused').map((r) => r.id));
    if (Array.isArray(data.invites)) {
      for (const entry of data.invites.slice(0, 128)) {
        if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && openRooms.has(entry[0]) &&
          typeof entry[1] === 'string' && /^[a-f0-9]{64}$/.test(entry[1])) this.invites.set(entry[0], entry[1]);
      }
    }
    if (Array.isArray(data.access)) {
      for (const row of data.access.slice(0, 4096)) {
        if (!record(row) || typeof row.roomId !== 'string' || !openRooms.has(row.roomId) ||
          typeof row.memberId !== 'string' || typeof row.token !== 'string' || !/^[a-f0-9]{64}$/.test(row.token) ||
          !state.members.some((m) => m.roomId === row.roomId && m.id === row.memberId)) continue;
        this.resumes.set(keyFor(row.roomId, row.memberId), { roomId: row.roomId, memberId: row.memberId, token: row.token });
      }
    }
  }

  async listen(host: string, identity: CqzCertificate, port = 0): Promise<void> {
    if (this.server || !isLanIPv4(host, this.allowLoopback)) throw new Error('no valid LAN interface');
    const server = newListener(identity, (socket) => this.accept(socket));
    this.server = server;
    server.maxConnections = 96;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
    } catch (e) { this.server = undefined; throw e; }
    server.on('error', () => { this.emit('connectionError'); });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bad address');
    this.endpoint = { host, port: addr.port };
    this.cert = identity.trust;
  }

  private cert: string | undefined;
  private hashes: string[] = [];

  invite(roomId: string, renew = false): string | null {
    const validRoom = this.desk.snapshot().rooms.some((r) => r.id === roomId && r.phase === 'open');
    if (!validRoom || !this.endpoint || !this.cert) return null;
    let token = this.invites.get(roomId);
    if (!token || renew) {
      token = secret();
      this.invites.set(roomId, token);
      this.emit('state');
      if (renew) for (const [socket, pending] of this.pending) {
        if (pending.roomId !== roomId) continue;
        this.desk.withdraw(roomId, pending.actorId, pending.requestId);
        this.pending.delete(socket);
        this.retired.add(socket);
        socket.end(JSON.stringify({ type: 'rejected', reason: 'inviteChanged' }) + '\n');
      }
    }
    return makeInvite({ roomId, secret: token, cert: this.cert, ...this.endpoint });
  }

  phase(roomId: string, phase: RoomPhase): boolean {
    if (!this.desk.phase(roomId, phase).ok) return false;
    if (phase === 'closed' || phase === 'archived') {
      this.invites.delete(roomId);
      for (const [k, entry] of this.resumes) if (entry.roomId === roomId) this.resumes.delete(k);
      for (const [socket, conn] of this.online) {
        if (conn.roomId === roomId) this.finish(socket, 'roomClosed');
      }
    }
    if (phase !== 'open') {
      for (const [socket, ask] of this.pending) if (ask.roomId === roomId) this.finish(socket, 'roomClosed');
    }
    return true;
  }

  decide(roomId: string, epoch: number, requestId: string, approve: boolean): boolean {
    const p = [...this.pending.values()].find((e) => e.requestId === requestId && e.roomId === roomId && e.roomEpoch === epoch);
    if (!p || p.socket.destroyed) return false;
    const result = this.desk.decide(roomId, epoch, requestId, approve);
    if (!result.ok) return false;
    this.pending.delete(p.socket);
    if (!result.value) { this.finish(p.socket, 'rejected'); return true; }
    const member = result.value;
    const token = secret();
    this.resumes.set(keyFor(roomId, member.id), { roomId, memberId: member.id, token });
    return this.acceptMember(p.socket, member, token);
  }

  dispatch(audience: DeskAudience, selection: DeskSelection, value: string): Dispatch | null {
    const text = sanitizeText(value);
    const target = this.desk.target(audience, selection);
    if (!text || !target.ok) return null;
    const connections = target.value.map((m) => this.findConnection(m));
    if (connections.some((c) => !c)) return null;
    return this.deliver(text, connections.flatMap((c) => c ? [c] : []));
  }

  reply(eventId: string, value: string): Dispatch | null {
    const target = this.desk.replyTo(eventId);
    const text = sanitizeText(value);
    const conn = target.ok ? this.findConnection(target.value) : undefined;
    return text && conn ? this.deliver(text, [conn]) : null;
  }

  setAssets(hashes: string[]): void {
    this.hashes = assetList(hashes) ?? [];
    for (const socket of this.online.keys()) sendFrame(socket, { type: 'assets', hashes: this.hashes });
  }

  assetPeer(peer: string): TLSSocket | undefined {
    return [...this.online.values()].find((c) => !c.socket.destroyed && peer === keyFor(c.roomId, c.member.id))?.socket;
  }

  sendAsset(peer: string, body: WireObject): void {
    const socket = this.assetPeer(peer);
    if (socket) sendFrame(socket, { type: 'asset', body });
  }

  ask(member: DeskMember, kind: CqzPromptKind, text: string): boolean {
    const conn = this.findConnection(member);
    if (!conn) return false;
    const p = this.prompts.create(member.roomId, member.id, member.name, kind, text);
    if (!p) return false;
    if (sendFrame(conn.socket, { type: 'prompt', id: p.id, kind, text: p.text })) return true;
    this.prompts.cancel(p.id);
    return false;
  }

  answer(id: string, roomId: string, yes: boolean): boolean {
    const p = this.prompts.get(id);
    if (!p || p.roomId !== roomId || p.direction !== 'in' || p.phase !== 'pending' || p.expires <= Date.now()) return false;
    const conn = [...this.online.values()].find((c) => c.roomId === roomId && c.member.id === p.actorId && !c.socket.destroyed);
    if (!conn || !sendFrame(conn.socket, { type: 'answer', id, yes })) return false;
    return this.prompts.beginAnswer(id, roomId, p.actorId, yes);
  }

  sendSignal(member: DeskMember, signal: CqzSignal): boolean {
    const c = this.findConnection(member);
    return !!c && sendFrame(c.socket, { type: 'signal', signal });
  }

  retry(roomId: string, id: string): boolean {
    const item = this.dispatches.get(id);
    const attempts = this.sendAttempts.get(id);
    const audience = this.desk.audience(roomId);
    if (!item || item.roomId !== roomId || !attempts || !audience) return false;
    let enqueued = false;
    for (const member of audience.options) {
      if (item.recipients[member.id] !== 'unconfirmed') continue;
      const socket = [...this.online.values()].find((c) => c.roomId === roomId &&
        c.member.id === member.id && c.member.session === member.session)?.socket;
      if (!socket || !sendFrame(socket, { type: 'text', id, text: item.text })) continue;
      item.recipients[member.id] = 'waiting';
      attempts.set(member.id, member.session);
      enqueued = true;
    }
    if (enqueued) { this.setExpiry(item); this.emit('state'); }
    return enqueued;
  }

  deleteArchived(roomId: string, epoch: number): boolean {
    if (!this.desk.deleteArchived(roomId, epoch)) return false;
    for (const [id, dispatch] of this.dispatches) {
      if (dispatch.roomId !== roomId) continue;
      this.dispatches.delete(id);
      this.sendAttempts.delete(id);
      clearTimeout(this.expiryTimers.get(id));
      this.expiryTimers.delete(id);
    }
    this.prompts.forgetRoom(roomId);
    this.emit('state');
    return true;
  }

  snapshotDispatches(): Dispatch[] {
    return [...this.dispatches.values()].map((t) => ({ ...t, recipients: { ...t.recipients } }));
  }

  /** Update rooms immediately; native socket closure cannot keep an expired session active. */
  remove(roomId: string, actorId: string, session: string): boolean {
    if (!this.desk.remove(roomId, actorId, session)) return false;
    this.resumes.delete(keyFor(roomId, actorId));
    for (const [socket, c] of this.online) {
      if (c.roomId === roomId && c.member.id === actorId && c.member.session === session) this.finish(socket, 'removed');
    }
    return true;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.endpoint = undefined;
    if (!server) return;
    for (const socket of this.socketSet) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private findConnection(member: DeskMember): DeskConnection | undefined {
    return [...this.online.values()].find((c) => !c.socket.destroyed &&
      c.roomId === member.roomId && c.member.id === member.id && c.member.session === member.session);
  }

  private deliver(text: string, destinations: DeskConnection[]): Dispatch | null {
    if (!destinations.length) return null;
    const id = randomUUID();
    const recipients: Dispatch['recipients'] = Object.create(null);
    const result: Dispatch = { id, roomId: destinations[0].roomId, text, recipients };
    this.dispatches.set(id, result);
    const attempts = new Map<string, string>();
    this.sendAttempts.set(id, attempts);
    while (this.dispatches.size > 1000) {
      const first = this.dispatches.keys().next().value;
      if (!first) break;
      this.dispatches.delete(first);
      this.sendAttempts.delete(first);
      clearTimeout(this.expiryTimers.get(first));
      this.expiryTimers.delete(first);
    }
    for (const conn of destinations) {
      const sent = sendFrame(conn.socket, { type: 'text', id, text });
      recipients[conn.member.id] = sent ? 'waiting' : 'unconfirmed';
      if (sent) attempts.set(conn.member.id, conn.member.session);
    }
    this.setExpiry(result);
    this.emit('state');
    return { ...result, recipients: { ...recipients } };
  }

  private setExpiry(item: Dispatch): void {
    clearTimeout(this.expiryTimers.get(item.id));
    const timeout = setTimeout(() => {
      this.expiryTimers.delete(item.id);
      let changed = false;
      for (const actor of Object.keys(item.recipients)) {
        if (item.recipients[actor] === 'waiting') { item.recipients[actor] = 'unconfirmed'; changed = true; }
      }
      if (changed) this.emit('state');
    }, 8000);
    timeout.unref();
    this.expiryTimers.set(item.id, timeout);
  }

  private accept(socket: TLSSocket): void {
    if (!isLanIPv4(socket.remoteAddress ?? '', this.allowLoopback)) { socket.destroy(); return; }
    this.socketSet.add(socket);
    socket.setKeepAlive(true, 5000);
    socket.on('error', () => {});
    socket.once('close', () => {
      this.socketSet.delete(socket);
      const ask = this.pending.get(socket);
      const conn = this.online.get(socket);
      this.pending.delete(socket);
      this.online.delete(socket);
      if (ask) this.desk.withdraw(ask.roomId, ask.actorId, ask.requestId);
      if (conn) { this.emit('assetGone', keyFor(conn.roomId, conn.member.id)); this.prompts.cancelConnection(conn.roomId, conn.member.id); this.desk.disconnect(conn.roomId, conn.member.id, conn.member.session); }
    });
    socket.setTimeout(5000, () => this.finish(socket, 'expired'));
    receiveFrames(socket, (msg) => this.onFrame(socket, msg));
  }

  private finish(socket: TLSSocket, reason: string): void {
    this.retired.add(socket);
    const pending = this.pending.get(socket);
    if (pending) this.desk.withdraw(pending.roomId, pending.actorId, pending.requestId);
    this.pending.delete(socket);
    const conn = this.online.get(socket);
    this.online.delete(socket);
    if (conn) { this.emit('assetGone', keyFor(conn.roomId, conn.member.id)); this.prompts.cancelConnection(conn.roomId, conn.member.id); this.desk.disconnect(conn.roomId, conn.member.id, conn.member.session); }
    if (!socket.destroyed) socket.end(JSON.stringify({ type: 'rejected', reason }) + '\n');
  }

  private acceptMember(socket: TLSSocket, member: DeskMember, token: string): boolean {
    this.online.set(socket, { roomId: member.roomId, member, socket });
    socket.setTimeout(0);
    const room = this.desk.snapshot().rooms.find((r) => r.id === member.roomId);
    if (!room || !sendFrame(socket, {
      type: 'accepted', roomId: room.id, roomName: room.name, hostName: this.hostName(), actorId: member.id, token,
    })) { socket.destroy(); return false; }
    sendFrame(socket, { type: 'assets', hashes: this.hashes });
    this.emit('state');
    return true;
  }

  private onFrame(socket: TLSSocket, msg: WireObject): boolean {
    if (this.retired.has(socket)) return false;
    const conn = this.online.get(socket);
    if (conn) {
      if (msg.type === 'leave') {
        this.resumes.delete(keyFor(conn.roomId, conn.member.id));
        this.emit('state');
        this.finish(socket, 'left');
        return true;
      }
      if (msg.type === 'assets') {
        const hashes = assetList(msg.hashes);
        if (!hashes) return false;
        this.emit('assets', keyFor(conn.roomId, conn.member.id), hashes);
        return true;
      }
      if (msg.type === 'asset') {
        const asset = assetPayload(msg.body, keyFor(conn.roomId, conn.member.id));
        if (!asset) return false;
        this.emit(asset.t, asset);
        return true;
      }
      if (msg.type === 'signal') {
        const signal = readSignal(msg.signal);
        if (!signal) return false;
        let limit = this.signalLimits.get(socket);
        if (!limit || Date.now() - limit.start >= 1000) {
          limit = { start: Date.now(), count: 0 };
          this.signalLimits.set(socket, limit);
        }
        if (++limit.count <= 6) this.emit('signal', {
          roomId: conn.roomId, actorId: conn.member.id, name: conn.member.name, signal,
        } satisfies CqzReceivedSignal);
        return true;
      }
      if (msg.type === 'prompt' && uuid(msg.id) && promptKind(msg.kind) && typeof msg.text === 'string') {
        this.prompts.receive(msg.id, conn.roomId, conn.member.id, conn.member.name, msg.kind, msg.text);
        return true;
      }
      if (msg.type === 'answer' && uuid(msg.id) && typeof msg.yes === 'boolean') {
        if (this.prompts.answer(msg.id, conn.roomId, conn.member.id, 'out', msg.yes))
          sendFrame(socket, { type: 'answerAck', id: msg.id, yes: msg.yes });
        return true;
      }
      if (msg.type === 'answerAck' && uuid(msg.id) && typeof msg.yes === 'boolean') {
        this.prompts.confirmAnswer(msg.id, conn.roomId, conn.member.id, msg.yes);
        return true;
      }
      if (msg.type === 'ack' && uuid(msg.id)) {
        const item = this.dispatches.get(msg.id);
        if (item?.roomId === conn.roomId &&
          this.sendAttempts.get(msg.id)?.get(conn.member.id) === conn.member.session &&
          (item.recipients[conn.member.id] === 'waiting' || item.recipients[conn.member.id] === 'unconfirmed')) {
          item.recipients[conn.member.id] = 'delivered';
          this.emit('state');
        }
        return true;
      }
      if (msg.type !== 'text' || typeof msg.text !== 'string' || typeof msg.seq !== 'number') return false;
      const accepted = this.desk.receive(conn.roomId, conn.member.id, conn.member.session, msg.seq, msg.text);
      if (accepted.ok) this.emit('message', { roomId: conn.roomId, actorId: conn.member.id, name: conn.member.name, text: sanitizeText(msg.text) });
      if (accepted.ok || accepted.error === 'duplicate') sendFrame(socket, { type: 'ack', seq: msg.seq });
      return accepted.ok || accepted.error === 'duplicate';
    }
    if (this.pending.has(socket)) {
      if (msg.type !== 'leave') return false;
      const p = this.pending.get(socket)!;
      this.desk.withdraw(p.roomId, p.actorId, p.requestId);
      this.finish(socket, 'withdrawn');
      return true;
    }
    if (msg.type === 'resume' && typeof msg.roomId === 'string' && typeof msg.actorId === 'string') {
      const r = this.resumes.get(keyFor(msg.roomId, msg.actorId));
      if (!r || !matchSecret(r.token, msg.token)) { this.finish(socket, 'invalidInvite'); return true; }
      const member = this.desk.resume(msg.roomId, msg.actorId);
      if (!member.ok) { this.finish(socket, member.error); return true; }
      return this.acceptMember(socket, member.value, r.token);
    }
    if (msg.type !== 'join' || typeof msg.roomId !== 'string' || typeof msg.name !== 'string') return false;
    const token = this.invites.get(msg.roomId);
    if (!token || !matchSecret(token, msg.secret)) { this.finish(socket, 'invalidInvite'); return true; }
    const requested = this.desk.request(msg.roomId, randomUUID(), msg.name);
    if (!requested.ok) { this.finish(socket, requested.error); return true; }
    const r = requested.value;
    this.pending.set(socket, { roomId: r.roomId, actorId: r.actorId, roomEpoch: r.roomEpoch, requestId: r.id, socket });
    socket.setTimeout(CQZ_LIMITS.requestMs + 500);
    const room = this.desk.snapshot().rooms.find((x) => x.id === r.roomId);
    return sendFrame(socket, { type: 'waiting', roomName: room?.name ?? '', hostName: this.hostName() });
  }
}

export type GuestView = CqzGuestView;

export class CqzGuest extends EventEmitter {
  private socket: TLSSocket | undefined;
  private seq = 0;
  private hashes: string[] = [];
  readonly prompts = new CqzPrompts(() => this.emit('state'));
  private inRoom: { invite: CqzInvite; actorId: string; token: string } | undefined;
  private generation = 0;
  private attempts = 0;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private view: GuestView = { phase: 'idle', roomName: '', hostName: '', error: null, history: [] };

  constructor(private readonly displayName: () => string, private readonly allowLoopback = false,
    private readonly discover?: (invite: CqzInvite) => Promise<CqzInvite | null>) { super(); }
  snapshot(): GuestView { return { ...this.view, prompts: this.prompts.values(), history: this.view.history.map((m) => ({ ...m })) }; }

  join(raw: string): boolean {
    if (this.socket || this.view.phase !== 'idle') return false;
    const invite = parseInvite(raw, this.allowLoopback);
    if (!invite) { this.changed('error', 'invalidInvite'); return false; }
    return this.connect(invite);
  }

  reconnect(): boolean {
    if (this.socket || !this.inRoom || (this.view.phase !== 'disconnected' && this.view.phase !== 'error')) return false;
    const invite = this.inRoom.invite;
    if (!this.discover) return this.connect(invite, true);
    const generation = ++this.generation;
    this.changed('connecting');
    void this.discover(invite).then((found) => {
      if (this.generation === generation && !this.socket) this.connect(found ?? invite, true);
    }).catch(() => { if (this.generation === generation && !this.socket) this.connect(invite, true); });
    return true;
  }

  private connect(invite: CqzInvite, resume = false, allowDiscovery = true): boolean {
    let socket: TLSSocket;
    try { socket = openPeer(invite); } catch { this.changed('error', 'connection'); return false; }
    this.socket = socket;
    const generation = ++this.generation;
    let reachedHost = false;
    this.changed('connecting');
    socket.setKeepAlive(true, 5000);
    socket.setTimeout(6000, () => socket.destroy(new Error('timeout')));
    socket.on('error', () => {
      if (this.socket !== socket) return;
      this.changed('error', 'connection');
    });
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.emit('assetGone', 'cqz2:host');
      if (this.inRoom) this.prompts.cancelConnection(this.inRoom.invite.roomId, 'host');
      if (!reachedHost && !resume && allowDiscovery && this.discover && this.view.phase !== 'rejected') {
        this.changed('connecting');
        void this.discover(invite).then((found) => {
          if (this.generation !== generation || this.socket) return;
          if (found && (found.host !== invite.host || found.port !== invite.port)) this.connect(found, false, false);
          else this.changed('error', 'connection');
        }).catch(() => { if (this.generation === generation && !this.socket) this.changed('error', 'connection'); });
        return;
      }
      if (this.view.phase !== 'rejected' && this.view.phase !== 'error') this.changed('disconnected', 'connection');
      if (this.discover && this.inRoom && this.view.phase !== 'rejected' && this.attempts < 3) {
        const delay = 1000 * 2 ** this.attempts++;
        clearTimeout(this.resumeTimer);
        this.resumeTimer = setTimeout(() => { if (this.generation === generation) this.reconnect(); }, delay);
        this.resumeTimer.unref();
      }
    });
    socket.once('secureConnect', () => {
      if (!socket.authorized) return;
      reachedHost = true;
      if (resume && this.inRoom) sendFrame(socket, {
        type: 'resume', roomId: invite.roomId, actorId: this.inRoom.actorId, token: this.inRoom.token,
      });
      else sendFrame(socket, { type: 'join', roomId: invite.roomId, secret: invite.secret, name: this.displayName() });
    });
    receiveFrames(socket, (msg) => this.onFrame(socket, msg, invite, resume));
    return true;
  }

  leave(): void {
    this.generation++;
    clearTimeout(this.resumeTimer);
    this.attempts = 0;
    const socket = this.socket;
    this.socket = undefined;
    this.emit('assetGone', 'cqz2:host');
    if (socket && sendFrame(socket, { type: 'leave' })) socket.end();
    else socket?.destroy();
    this.seq = 0;
    this.inRoom = undefined;
    this.prompts.clear();
    this.view = { phase: 'idle', roomName: '', hostName: '', error: null, history: [] };
    this.emit('state');
  }

  setAssets(hashes: string[]): void {
    this.hashes = assetList(hashes) ?? [];
    if (this.socket && this.view.phase === 'online') sendFrame(this.socket, { type: 'assets', hashes: this.hashes });
  }

  connectedRoomId(): string | null { return this.view.phase === 'online' ? this.inRoom?.invite.roomId ?? null : null; }

  assetPeer(peer: string): TLSSocket | undefined {
    return peer === 'cqz2:host' && this.view.phase === 'online' && !this.socket?.destroyed ? this.socket : undefined;
  }

  sendAsset(peer: string, body: WireObject): void {
    const socket = this.assetPeer(peer);
    if (socket) sendFrame(socket, { type: 'asset', body });
  }

  ask(kind: CqzPromptKind, text: string): boolean {
    if (!this.socket || !this.inRoom || this.view.phase !== 'online') return false;
    const p = this.prompts.create(this.inRoom.invite.roomId, 'host', this.view.hostName, kind, text);
    if (!p) return false;
    if (sendFrame(this.socket, { type: 'prompt', id: p.id, kind, text: p.text })) return true;
    this.prompts.cancel(p.id);
    return false;
  }

  answer(id: string, yes: boolean): boolean {
    const p = this.prompts.get(id);
    if (!p || p.roomId !== this.inRoom?.invite.roomId || !this.socket || p.direction !== 'in' ||
      p.phase !== 'pending' || p.expires <= Date.now()) return false;
    if (!sendFrame(this.socket, { type: 'answer', id, yes })) return false;
    return this.prompts.beginAnswer(id, p.roomId, 'host', yes);
  }

  sendSignal(signal: CqzSignal): boolean {
    return this.view.phase === 'online' && !!this.socket && sendFrame(this.socket, { type: 'signal', signal });
  }

  send(raw: string): boolean {
    const text = sanitizeText(raw);
    if (this.view.phase !== 'online' || !this.socket || !text) return false;
    const seq = ++this.seq;
    if (!sendFrame(this.socket, { type: 'text', seq, text })) return false;
    const id = String(seq);
    this.record({ id, text, direction: 'out', state: 'waiting' });
    const timer = setTimeout(() => {
      const item = this.view.history.find((m) => m.direction === 'out' && m.id === id);
      if (item?.state === 'waiting') { item.state = 'unconfirmed'; this.emit('state'); }
    }, 8000);
    timer.unref();
    return true;
  }

  private onFrame(socket: TLSSocket, message: WireObject, invite: CqzInvite, resume: boolean): boolean {
    if (this.socket !== socket) return false;
    if (message.type === 'rejected' && typeof message.reason === 'string') {
      this.changed('rejected', message.reason);
      return true;
    }
    if ((message.type === 'waiting' || message.type === 'accepted') &&
      typeof message.roomName === 'string' && typeof message.hostName === 'string') {
      if (message.type === 'waiting' && this.view.phase !== 'connecting') return false;
      if (message.type === 'accepted') {
        if (this.view.phase !== (resume ? 'connecting' : 'waiting') || message.roomId !== invite.roomId ||
          !uuid(message.actorId) || typeof message.token !== 'string' || !/^[a-f0-9]{64}$/.test(message.token)) return false;
        if (resume && message.actorId !== this.inRoom?.actorId) return false;
        this.inRoom = { invite, actorId: message.actorId, token: message.token };
        this.attempts = 0;
      }
      socket.setTimeout(message.type === 'accepted' ? 0 : CQZ_LIMITS.requestMs + 1000);
      this.view.roomName = message.roomName;
      this.view.hostName = message.hostName;
      this.changed(message.type === 'accepted' ? 'online' : 'waiting');
      if (message.type === 'accepted') sendFrame(socket, { type: 'assets', hashes: this.hashes });
      return true;
    }
    if (this.view.phase !== 'online') return false;
    if (message.type === 'assets') {
      const hashes = assetList(message.hashes);
      if (!hashes) return false;
      this.emit('assets', 'cqz2:host', hashes);
      return true;
    }
    if (message.type === 'asset') {
      const asset = assetPayload(message.body, 'cqz2:host');
      if (!asset) return false;
      this.emit(asset.t, asset);
      return true;
    }
    if (message.type === 'signal') {
      const signal = readSignal(message.signal);
      if (!signal) return false;
      this.emit('signal', {
        roomId: invite.roomId, actorId: 'host', name: this.view.hostName, signal,
      } satisfies CqzReceivedSignal);
      return true;
    }
    if (message.type === 'prompt' && uuid(message.id) && promptKind(message.kind) && typeof message.text === 'string') {
      this.prompts.receive(message.id, invite.roomId, 'host', this.view.hostName, message.kind, message.text);
      return true;
    }
    if (message.type === 'answer' && uuid(message.id) && typeof message.yes === 'boolean') {
      if (this.prompts.answer(message.id, invite.roomId, 'host', 'out', message.yes))
        sendFrame(socket, { type: 'answerAck', id: message.id, yes: message.yes });
      return true;
    }
    if (message.type === 'answerAck' && uuid(message.id) && typeof message.yes === 'boolean') {
      this.prompts.confirmAnswer(message.id, invite.roomId, 'host', message.yes);
      return true;
    }
    if (message.type === 'ack' && typeof message.seq === 'number') {
      const item = this.view.history.find((row) => row.direction === 'out' && row.id === String(message.seq));
      if (item) { item.state = 'delivered'; this.emit('state'); }
      return true;
    }
    if (message.type !== 'text' || !uuid(message.id) || typeof message.text !== 'string') return false;
    const text = sanitizeText(message.text);
    if (!text) return false;
    if (!this.view.history.some((row) => row.direction === 'in' && row.id === message.id)) {
      this.record({ id: message.id, text, direction: 'in', state: 'delivered' });
      this.emit('message', { roomId: invite.roomId, actorId: 'host', name: this.view.hostName, text });
    }
    return sendFrame(socket, { type: 'ack', id: message.id });
  }

  private changed(phase: GuestPhase, error: string | null = null): void {
    this.view.phase = phase;
    this.view.error = error;
    this.emit('state');
  }
  private record(row: GuestView['history'][number]): void {
    this.view.history.push(row);
    while (this.view.history.length > 1000) this.view.history.shift();
    this.emit('state');
  }
}
