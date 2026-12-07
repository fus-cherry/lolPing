import { chooseRoomShortcut, type RoomShortcut } from '../../shared/cqz/roomKeys';
import { parseTextInput } from '../../shared/textCommands';
import { advertiseCqz, discoverCqz } from './discovery';
import QRCode from 'qrcode';
import { promptKind } from './prompts';
import type { CqzSignal, CqzReceivedSignal } from '../../shared/cqz/signals';
import { clipboard, safeStorage } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CqzDeskReply, CqzDeskState, DeskAudience, DeskSelection, RoomPhase } from '../../shared/cqz/desk';
import type { CqzRole, LanRecipient } from '../../shared/lanRecipients';
import { CqzDesk } from './desk';
import { CqzGuest, CqzHost } from './service';
import { createIdentity, isLanIPv4, record, type CqzCertificate } from './tls';

const port = 47482;
const one = (arg: unknown, max = 128): string => typeof arg === 'string' && arg.length <= max ? arg : '';
const list = (arg: unknown, max = 1000): string[] | null =>
  Array.isArray(arg) && arg.length <= max && arg.every((x) => typeof x === 'string' && x.length <= 128) ? arg : null;
const eventIdFrom = (a: Record<string, unknown>): string => one(a.eventId);
const response = (ok: unknown, code = 'couldNotApply'): CqzDeskReply => ok ? { ok: true } : { ok: false, error: code };

export function lanInterfaces(): string[] {
  return [...new Set(Object.values(networkInterfaces()).flatMap((rows) =>
    (rows ?? []).filter((it) => !it.internal && isLanIPv4(it.address)).map((it) => it.address)))];
}

export type CqzQuickText = {
  key: string;
  roomName: string;
  options: readonly LanRecipient[];
  submit(text: string, selection: DeskSelection): 'sent' | 'unknown' | 'recipientChanged' | 'choosePrompt';
};
const quickTextResult = (r: CqzDeskReply): ReturnType<CqzQuickText['submit']> => r.ok ? 'sent' :
  r.error === 'unknownCommand' ? 'unknown' : r.error === 'choosePrompt' ? 'choosePrompt' : 'recipientChanged';
type QuickPeer = { id: string; session: string };

export class CqzRuntime extends EventEmitter {
  private readonly desk = new CqzDesk();
  private readonly guest: CqzGuest | undefined;
  private readonly host: CqzHost | undefined;
  private roomFocus = '';
  private focusing = false;
  private navigation: Extract<CqzDeskState, { role: 'host' }>['navigation'];
  private readonly selectedSignals = new Map<string, { id: string; session: string }>();
  private readonly unseenSignals = new Map<string, number>();
  private signalUpdate: ReturnType<typeof setTimeout> | undefined;
  private readonly drafts = new Map<string, { audience: DeskAudience; expires: number }>();
  private network: 'starting' | 'online' | 'unavailable' | 'disabled' = 'starting';
  private identity: CqzCertificate | undefined;
  private boundHost = '';
  private advertiseStop: (() => void) | undefined;
  private watchTimer: ReturnType<typeof setInterval> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastRooms = '';
  private keepHistory = true;
  private storageUsable = true;
  private loaded = false;
  private stopping = false;
  private networkEnabled = true;
  private listenerWork: Promise<void> = Promise.resolve();
  private saveWork: Promise<void> = Promise.resolve();

  constructor(readonly role: CqzRole, private readonly dir: string, name: () => string) {
    super();
    if (role === 'host') {
      this.host = new CqzHost(this.desk, name);
      this.host.on('connectionError', () => { this.network = 'unavailable'; this.emit('state'); });
      this.host.on('signal', (p: CqzReceivedSignal) => {
        const room = this.desk.snapshot().rooms.find((r) => r.id === p.roomId);
        if (!room || room.muted || room.onlyTasks) return;
        if (!this.focusing && p.roomId === this.roomFocus) this.emit('signal', p);
        else {
          this.unseenSignals.set(p.roomId, Math.min(99, (this.unseenSignals.get(p.roomId) ?? 0) + 1));
          if (!this.signalUpdate) this.signalUpdate = setTimeout(() => {
            this.signalUpdate = undefined;
            this.emit('state');
          }, 250);
        }
      });
      this.host.on('message', (m: { roomId: string }) => {
        const room = this.desk.snapshot().rooms.find((r) => r.id === m.roomId);
        if (m.roomId === this.roomFocus && !this.focusing && room && !room.muted && !room.onlyTasks) this.emit('message', m);
      });
      this.host.on('state', () => { this.deferSave(); this.emit('state'); });
    } else {
      this.guest = new CqzGuest(name, false, discoverCqz);
      this.guest.on('message', (p) => this.emit('message', p));
      this.guest.on('signal', (p: CqzReceivedSignal) => this.emit('signal', p));
      this.guest.on('state', () => this.emit('state'));
    }
    const endpoint = this.host ?? this.guest;
    for (const event of ['assets', 'want', 'chunk', 'assetGone']) endpoint?.on(event, (...args: unknown[]) => this.emit(event, ...args));
  }

  snapshot(): CqzDeskState {
    if (this.guest) return { role: 'guest', guest: this.guest.snapshot(), navigation: this.navigation };
    return { role: 'host', network: this.network, ...this.desk.snapshot(), lastRoomId: this.roomFocus, keepHistory: this.keepHistory, sends: this.host?.snapshotDispatches() ?? [], prompts: this.host?.prompts.values(), navigation: this.navigation, focusMode: this.focusing,
      signalTargets: Object.fromEntries([...this.selectedSignals].map(([id, peer]) => [id, peer.id])),
      signalSummary: Object.fromEntries(this.unseenSignals) };
  }

  async start(enabled = true): Promise<void> {
    this.networkEnabled = enabled;
    if (!this.host) { this.loaded = true; this.emit('state'); return; }
    const file = join(this.dir, 'cqz-desk-v2.sec');
    try {
      const saved = await readFile(file);
      const data: unknown = JSON.parse(safeStorage.decryptString(saved));
      if (!record(data) || !record(data.state)) throw new Error('CQZ storage schema');
      this.keepHistory = data.keepHistory !== false;
      this.desk.restoreRooms(data.state.rooms);
      const lastRoom = one(data.lastRoomId);
      if (lastRoom && this.desk.snapshot().rooms.some((r) => r.id === lastRoom)) this.roomFocus = lastRoom;
      this.desk.restoreHistory(data.state.members, this.keepHistory ? data.state.inbox : []);
      this.host.restoreCredentials(data.credentials);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.network = 'unavailable';
        this.storageUsable = false;
        this.emit('storageError');
        this.emit('state');
        return;
      }
      try {
        const data: unknown = JSON.parse(await readFile(join(this.dir, 'cqz-rooms-v2.json'), 'utf8'));
        this.desk.restoreRooms(data);
      } catch { /* a new install has no preview database */ }
    }
    this.loaded = true;
    await this.updateListener();
    this.watchTimer = setInterval(() => {
      const address = lanInterfaces()[0] ?? '';
      if (!this.networkEnabled || this.network === 'starting' || this.stopping || address === this.boundHost) return;
      void this.updateListener();
    }, 5000);
    this.watchTimer.unref();
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.signalUpdate) clearTimeout(this.signalUpdate);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.advertiseStop?.();
    if (this.host) {
      await this.listenerWork;
      await this.flush();
      await this.host.close();
    } else this.guest?.leave();
  }

  setNetworkEnabled(on: boolean): Promise<void> {
    if (on === this.networkEnabled) return this.listenerWork;
    this.networkEnabled = on;
    if (!this.host) {
      if (!on) this.guest?.leave();
      return Promise.resolve();
    }
    return this.updateListener();
  }

  navigate(view: 'rooms' | 'inbox', roomId?: string, compose = false, detail?: { create?: boolean; eventId?: string }): void {
    this.navigation = { id: randomUUID(), view, roomId, compose, ...detail };
    this.emit('state');
  }

  focusMode(on: boolean): void {
    if (this.focusing === on) return;
    this.focusing = on;
    this.emit('state');
  }

  setAssets(hashes: string[]): void { (this.host ?? this.guest)?.setAssets(hashes); }
  hasAssetPeer(peer: string): boolean { return !!(this.host ?? this.guest)?.assetPeer(peer); }
  sendAsset(peer: string, body: Record<string, unknown>): void { (this.host ?? this.guest)?.sendAsset(peer, body); }

  switchRoom(shortcut: RoomShortcut, from?: string): { roomId: string; name: string; hasRecipients: boolean } | null {
    if (!this.host || !this.readyForQuickAction()) return null;
    const room = chooseRoomShortcut(this.desk.roomChoices(), from ?? this.roomFocus, shortcut);
    if (!room) return null;
    this.setRoomFocus(room.id);
    this.navigate('rooms', room.id);
    return { roomId: room.id, name: room.name, hasRecipients: (this.desk.audience(room.id)?.options.length ?? 0) > 0 };
  }

  private setRoomFocus(roomId: string): boolean {
    if (roomId === this.roomFocus) return false;
    this.roomFocus = roomId;
    this.unseenSignals.delete(roomId);
    this.deferSave();
    return true;
  }

  quickComposeAvailable(): boolean {
    if (this.guest) return this.guest.snapshot().phase === 'online';
    return (this.desk.audience(this.roomFocus)?.options.length ?? 0) > 0;
  }

  private sendGuestText(raw: string): CqzDeskReply {
    const guest = this.guest;
    if (!guest) return response(false, 'notConnected');
    const input = parseTextInput(raw);
    if (input.kind === 'text') return response(guest.send(input.text), 'notConnected');
    if (input.kind === 'empty' || input.kind === 'unknown') return response(false, 'unknownCommand');
    const kind = input.kind === 'ready' ? 'ready' : 'vote';
    const requests = guest.prompts.values().filter((p) => p.direction === 'in' && p.phase === 'pending' && p.kind === kind);
    if (requests.length > 1) return response(false, 'choosePrompt');
    if (requests.length === 1) return response(guest.answer(requests[0].id, input.kind !== 'noff'), 'requestChanged');
    return input.kind === 'noff' ? response(false, 'choosePrompt') : response(guest.ask(kind, input.topic ?? ''), 'couldNotApply');
  }

  private sendHostText(audience: DeskAudience, selection: DeskSelection, raw: string): CqzDeskReply {
    const host = this.host;
    if (!host) return response(false, 'recipientChanged');
    const input = parseTextInput(raw);
    if (input.kind === 'empty' || input.kind === 'unknown') return response(false, 'unknownCommand');
    if (input.kind === 'text') return response(host.dispatch(audience, selection, input.text), 'recipientChanged');
    const allowed = this.desk.target(audience, selection);
    if (!allowed.ok) return response(false, 'recipientChanged');
    if (allowed.value.length !== 1) return response(false, 'choosePrompt');
    const member = allowed.value[0];
    const kind = input.kind === 'ready' ? 'ready' : 'vote';
    const room = audience.roomId;
    const prompts = host.prompts.values().filter((p) => p.roomId === room && p.actorId === member.id &&
      p.direction === 'in' && p.phase === 'pending' && p.kind === kind);
    if (prompts.length > 1) return response(false, 'choosePrompt');
    const ok = prompts.length === 1 ? host.answer(prompts[0].id, room, input.kind !== 'noff')
      : input.kind !== 'noff' && host.ask(member, kind, input.topic ?? '');
    return response(ok, 'choosePrompt');
  }

  private readyForQuickAction(): boolean {
    return this.loaded && this.storageUsable && this.networkEnabled && !this.stopping;
  }

  /** Opens a self-contained composer without changing the visible desk room or its drafts. */
  quickText(roomId?: string): CqzQuickText | null {
    if (!this.readyForQuickAction()) return null;
    if (this.guest) {
      const guest = this.guest;
      const socket = guest.assetPeer('cqz2:host');
      const key = guest.connectedRoomId();
      if (!socket || !key) return null;
      const view = guest.snapshot();
      return { key, roomName: view.roomName, options: [{ id: 'host', name: view.hostName }], submit: (raw) => {
        if (!this.readyForQuickAction() || guest.assetPeer('cqz2:host') !== socket) return 'recipientChanged';
        return quickTextResult(this.sendGuestText(raw));
      } };
    }
    const host = this.host;
    const id = roomId ?? this.roomFocus;
    const room = this.desk.quickRoom(id);
    if (!host || !room?.audience.options.length) return null;
    const { audience, people: peers } = room;
    const options = audience.options.map(({ id }) => {
      const name = peers.find((p) => p.id === id)?.name ?? id.slice(0, 8);
      return { id, name: peers.filter((p) => p.name === name).length > 1 ? name + ' · ' + id.slice(0, 8) : name };
    });
    return { key: id, roomName: room.name, options, submit: (raw, selection) => {
      if (!this.readyForQuickAction()) return 'recipientChanged';
      return quickTextResult(this.sendHostText(audience, selection, raw));
    } };
  }

  /** Pins a guest's menu action to the session present when its native menu was built. */
  quickGuestSignal(): ((signal: CqzSignal) => boolean) | null {
    const guest = this.guest;
    const socket = guest?.assetPeer('cqz2:host');
    if (!this.readyForQuickAction() || !guest || !socket) return null;
    return (signal) => this.readyForQuickAction() && guest.assetPeer('cqz2:host') === socket && guest.sendSignal(signal);
  }

  /** Handles one explicit menu selection; does not modify the global signal or room selection. */
  quickSignal(roomId: string, peer: QuickPeer, signal: CqzSignal, roomEpoch: number): boolean {
    if (!this.readyForQuickAction() || !this.host) return false;
    const audience = this.desk.audience(roomId);
    if (!audience || audience.roomEpoch !== roomEpoch ||
      !audience.options.some((p) => p.id === peer.id && p.session === peer.session)) return false;
    const result = this.desk.target(audience, [peer.id]);
    return result.ok && result.value.length === 1 && this.host.sendSignal(result.value[0], signal);
  }

  sendSignal(signal: CqzSignal): boolean {
    if (this.guest) return this.guest.sendSignal(signal);
    if (!this.host) return false;
    const snapshot = this.desk.audience(this.roomFocus);
    if (!snapshot) return false;
    const selected = this.selectedSignals.get(this.roomFocus);
    const expected = selected ? snapshot.options.find((p) => p.id === selected.id && p.session === selected.session)
      : snapshot.options.length === 1 ? snapshot.options[0] : undefined;
    if (!expected) return false;
    const target = this.desk.target(snapshot, [expected.id]);
    return target.ok && target.value.length === 1 && this.host.sendSignal(target.value[0], signal);
  }

  async command(action: unknown, input: unknown): Promise<CqzDeskReply> {
    if (typeof action !== 'string') return response(false);
    if (!this.networkEnabled || this.stopping) return response(false, 'roomsDisabled');
    if (!this.loaded || !this.storageUsable) return response(false, 'roomsStarting');
    const a = record(input) ? input : {};
    if (this.guest) {
      switch (action) {
        case 'join': return response(this.guest.join(one(a.invite, 6000)), 'invalidInvite');
        case 'reconnect': return response(this.guest.reconnect(), 'notConnected');
        case 'leave': this.guest.leave(); return { ok: true };
        case 'ask': return response(promptKind(a.kind) && this.guest.ask(a.kind, one(a.text, 250)));
        case 'answer': return response(typeof a.yes === 'boolean' && this.guest.answer(eventIdFrom(a), a.yes), 'requestChanged');
        case 'send': return this.sendGuestText(one(a.text, 2048));
        default: return response(false, 'role');
      }
    }
    const h = this.host;
    if (!h) return response(false);
    const room = one(a.roomId);
    const eventId = one(a.eventId);
    switch (action) {
      case 'focusRoom': {
        if (room && !this.desk.snapshot().rooms.some((r) => r.id === room)) return response(false);
        if (room && this.setRoomFocus(room)) this.emit('state');
        return { ok: true };
      }
      case 'selectSignal': {
        const chosen = this.desk.audience(room)?.options.find((p) => p.id === a.memberId && p.session === a.session);
        if (!chosen) return response(false, 'recipientChanged');
        this.selectedSignals.set(room, chosen);
        this.emit('state');
        return { ok: true };
      }
      case 'retryNetwork': if (this.network === 'unavailable') await this.updateListener(); return response(this.network === 'online');
      case 'create': {
        const result = this.desk.create(one(a.name));
        const template = this.desk.snapshot().rooms.find((r) => r.id === one(a.template) && r.phase !== 'archived');
        if (result.ok && template) this.desk.alerts(result.value.id, template.muted ? 'mute' : template.onlyTasks ? 'tasks' : 'all');
        return result.ok ? { ok: true, roomId: result.value.id } : { ok: false, error: result.error };
      }
      case 'roomAlerts': {
        const mode = a.mode;
        return response((mode === 'all' || mode === 'tasks' || mode === 'mute') && this.desk.alerts(room, mode));
      }
      case 'moveRoom': {
        const direction = a.direction;
        return response((direction === -1 || direction === 1) &&
          this.desk.move(room, one(a.neighborId), direction), 'roomOrderChanged');
      }
      case 'rename': {
        const result = this.desk.rename(room, one(a.name));
        return result.ok ? { ok: true } : { ok: false, error: result.error };
      }
      case 'phase': {
        const phase = a.phase;
        if (phase !== 'open' && phase !== 'paused' && phase !== 'closed' && phase !== 'archived') return response(false);
        // Closing and archiving are only available from an explicit confirmation in the host UI.
        return response(h.phase(room, phase as RoomPhase));
      }
      case 'deleteArchived': {
        if (typeof a.epoch !== 'number' || !h.deleteArchived(room, a.epoch)) return response(false, 'requestChanged');
        for (const [id, ticket] of this.drafts) if (ticket.audience.roomId === room) this.drafts.delete(id);
        this.selectedSignals.delete(room);
        this.unseenSignals.delete(room);
        if (this.roomFocus === room) this.roomFocus = '';
        this.deferSave();
        this.emit('state');
        return { ok: true };
      }
      case 'focusMode': if (typeof a.on !== 'boolean') return response(false); this.focusMode(a.on); return { ok: true };
      case 'viewInvite':
      case 'invite':
      case 'rotate': {
        const invite = h.invite(room, action === 'rotate');
        if (!invite) return response(false, 'inviteUnavailable');
        if (action === 'viewInvite') {
          let qr: string | undefined;
          try { qr = await QRCode.toDataURL(invite, { errorCorrectionLevel: 'L', width: 420, margin: 4 }); } catch { /* clipboard still works */ }
          return { ok: true, roomId: room, invite, qr };
        }
        clipboard.writeText(invite);
        return { ok: true };
      }
      case 'decide':
        return response(typeof a.roomEpoch === 'number' && typeof a.approve === 'boolean' &&
          h.decide(room, a.roomEpoch, eventId, a.approve), 'requestChanged');
      case 'ask': {
        if (!promptKind(a.kind)) return response(false);
        const member = this.desk.snapshot().members.find((m) =>
          m.roomId === room && m.id === a.memberId && m.session === a.session && m.phase === 'online');
        return response(!!member && h.ask(member, a.kind, one(a.text, 250)));
      }
      case 'answer': return response(typeof a.yes === 'boolean' && h.answer(eventId, room, a.yes), 'requestChanged');
      case 'memberRemove':
        return response(h.remove(room, one(a.memberId), one(a.session)), 'requestChanged');
      case 'begin': {
        const audience = this.desk.audience(room);
        if (!audience || audience.options.length === 0) return response(false, 'noRecipients');
        const id = randomUUID();
        this.drafts.set(id, { audience, expires: Date.now() + 15 * 60_000 });
        while (this.drafts.size > 128) {
          const oldest = this.drafts.keys().next().value;
          if (!oldest) break;
          this.drafts.delete(oldest);
        }
        return { ok: true, draft: { id, audience } };
      }
      case 'forgetDraft': this.drafts.delete(one(a.draftId)); return { ok: true };
      case 'dispatch': {
        const token = one(a.draftId);
        const draft = this.drafts.get(token);
        const selection: DeskSelection | null = a.selection === 'all' ? 'all' : list(a.selection, 64);
        if (!draft || draft.audience.roomId !== room || draft.expires < Date.now() || !selection) return response(false, 'recipientChanged');
        const sent = this.sendHostText(draft.audience, selection, one(a.text, 2048));
        if (sent.ok) this.drafts.delete(token);
        return sent;
      }
      case 'retryMessage': return response(h.retry(room, one(a.messageId)), 'notConnected');
      case 'reply':
        return response(h.reply(eventId, one(a.text, 2048)), 'recipientChanged');
      case 'read': {
        const presented = list(a.eventIds);
        if (!presented) return response(false);
        this.desk.read(room, presented);
        return { ok: true };
      }
      case 'clearHistory': return response(this.desk.clearHistory(room));
      case 'keepHistory':
        if (typeof a.on !== 'boolean') return response(false);
        this.keepHistory = a.on;
        this.deferSave();
        this.emit('state');
        return { ok: true };
      case 'task': return response(typeof a.on === 'boolean' && this.desk.setTask(eventId, a.on));
      case 'bulkRead': {
        const rooms = list(a.roomIds, 128);
        const ids = list(a.eventIds, 16_000);
        if (!rooms || !rooms.length || !ids) return response(false);
        for (const id of new Set(rooms)) this.desk.read(id, ids);
        return { ok: true };
      }
      case 'bulk': {
        const rooms = list(a.roomIds, 128);
        if (!rooms || !rooms.length ||
          (a.mode !== 'pauseJoins' && a.mode !== 'mute' && a.mode !== 'unmute' && a.mode !== 'pin' && a.mode !== 'unpin')) return response(false);
        const results = a.mode === 'pauseJoins'
          ? Object.fromEntries([...new Set(rooms)].map((id) => {
            const current = this.desk.snapshot().rooms.find((r) => r.id === id);
            return [id, !!current && (current.phase === 'open' || current.phase === 'paused') && h.phase(id, 'paused')];
          }))
          : this.desk.bulk(rooms, a.mode);
        return { ok: true, results };
      }
      default: return response(false);
    }
  }

  private async connectHost(): Promise<void> {
    if (!this.host || !this.storageUsable || !this.networkEnabled) return;
    this.network = 'starting';
    this.emit('state');
    try {
      const host = lanInterfaces()[0];
      if (!host || !safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
        throw new Error('LAN or credentials unavailable');
      this.identity ??= await this.loadIdentity();
      if (this.stopping || !this.networkEnabled) return;
      await this.host.listen(host, this.identity, port);
      if (this.stopping || !this.networkEnabled) { await this.host.close(); return; }
      this.boundHost = host;
      try {
        this.advertiseStop = advertiseCqz(this.identity.trust, host, port, () => this.emit('discoveryError'));
      } catch { /* direct address in the invite remains usable */ }
      this.network = 'online';
    } catch { this.network = 'unavailable'; }
    this.emit('state');
  }

  private updateListener(): Promise<void> {
    this.listenerWork = this.listenerWork.catch(() => {}).then(async () => {
      if (this.stopping || !this.host) return;
      if (this.networkEnabled && this.network === 'online' && this.boundHost === lanInterfaces()[0]) return;
      this.network = this.networkEnabled ? 'starting' : 'disabled';
      this.emit('state');
      this.advertiseStop?.();
      this.advertiseStop = undefined;
      this.boundHost = '';
      await this.host.close();
      if (this.stopping) return;
      if (this.networkEnabled) await this.connectHost();
      else { this.network = 'disabled'; this.emit('state'); }
    });
    return this.listenerWork;
  }

  private async loadIdentity(): Promise<CqzCertificate> {
    const path = join(this.dir, 'cqz-identity-v2.sec');
    let encrypted: Buffer | undefined;
    try { encrypted = await readFile(path); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (encrypted) {
      const pair: unknown = JSON.parse(safeStorage.decryptString(encrypted));
      if (record(pair) && typeof pair.cert === 'string' && typeof pair.key === 'string' && typeof pair.trust === 'string')
        return { key: pair.key, cert: pair.cert, trust: pair.trust };
      throw new Error('Stored CQZ identity is invalid');
    }
    const pair = await createIdentity();
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Do not silently replace a host identity if one has already been saved.
    await writeFile(path, safeStorage.encryptString(JSON.stringify(pair)), { mode: 0o600, flag: 'wx' });
    return pair;
  }

  private deferSave(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.stopping) return;
    this.timer = setTimeout(() => { void this.flush(); }, 250);
  }

  private flush(): Promise<void> {
    this.saveWork = this.saveWork.then(() => this.persist()).catch(() => { this.emit('storageError'); });
    return this.saveWork;
  }

  private async persist(): Promise<void> {
    if (!this.host || !this.loaded || !this.storageUsable || !safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return;
    // Authenticated storage and application metadata share one atomic commit.
    const state = this.desk.history();
    if (!this.keepHistory) state.inbox = [];
    const json = JSON.stringify({ state, credentials: this.host.credentials(), keepHistory: this.keepHistory, lastRoomId: this.roomFocus });
    if (json === this.lastRooms) return;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, 'cqz-desk-v2.sec');
    const temporary = path + '.' + randomUUID();
    await writeFile(temporary, safeStorage.encryptString(json), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
    this.lastRooms = json;
  }
}
