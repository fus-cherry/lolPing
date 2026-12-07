import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { planLanAudience, resolveLanAudience, type CqzState, type LanAudience, type LanRecipient } from '../shared/lanRecipients';
import type { EmoteRef } from '../shared/emotes';
import type { PingId } from '../shared/pings';
import type { JoinResult, RoomStateCore } from '../shared/room';
import { formatRoomCode, makeRoomCode, parseRoomCode } from '../shared/roomCode';
import { sanitizeText, type ChunkMsg, type WantMsg } from '../shared/roomProtocol';
import { LanRoomPool } from './lanRoomPool';
import { RoomManager, type RemoteEmote, type RemotePing, type RemoteText, type RoomDeps } from './roomManager';

type Role = 'host' | 'guest';
type Pairing = { code: string; room: RoomManager };
type Spot = { d: number; x: number; y: number };
const HOST_LIMIT = 16;
const canRouteSignals = (pair: RoomStateCore): boolean => pair.phase === 'active' && pair.lan === 'ok' &&
  pair.members.some((m) => !m.self && m.path === 'lan' && !m.needsUpdate);

/** One independent LAN room per invite. The guest never joins a shared host-wide room. */
export class LanPairings extends EventEmitter {
  private readonly pairs = new Map<string, Pairing>();
  private signalId: string | null = null;

  constructor(readonly role: Role, private readonly pool: LanRoomPool, private readonly deps: Omit<RoomDeps, 'transports' | 'pairOnly'>) {
    super();
  }

  async invite(): Promise<string | null> {
    if (this.role !== 'host' || this.pairs.size >= HOST_LIMIT) return null;
    const code = makeRoomCode(this.deps.randomBytes(9));
    if ([...this.pairs.values()].some((pair) => pair.code === code)) return null;
    const result = await this.add(code);
    return result.ok ? result.id : null;
  }

  async join(raw: string): Promise<JoinResult> {
    if (this.role !== 'guest' || this.pairs.size > 0) return { ok: false, error: 'failed' };
    const formatted = /^CQZ[- ]([0-9A-Z]{5})[- ]([0-9A-Z]{5})$/i.exec(raw.trim());
    if (!formatted) return { ok: false, error: 'invalid' };
    const parsed = parseRoomCode(`PING-${formatted[1]}-${formatted[2]}`);
    return parsed.ok ? this.add(parsed.code) : parsed;
  }

  state(): (RoomStateCore & { id: string; invite: string | null })[] {
    return [...this.pairs].map(([id, { code, room }]) => ({
      ...room.state(), id, invite: this.role === 'host' ? formatRoomCode(code).replace(/^PING-/, 'CQZ-') : null,
    }));
  }

  remove(id: string): void {
    const pair = this.pairs.get(id);
    if (!pair) return;
    this.pairs.delete(id);
    pair.room.quit();
    pair.room.removeAllListeners();
    this.emit('state');
  }

  close(): void {
    for (const id of [...this.pairs.keys()]) this.remove(id);
  }

  audience(): LanAudience {
    return planLanAudience(this.online());
  }

  sendText(audience: LanAudience, selected: readonly string[] | 'all', raw: string, spot: Spot) {
    const message = sanitizeText(raw);
    const targets = resolveLanAudience(audience, selected, this.online());
    if (!targets.ok) return targets;
    if (!message) return { ok: false, reason: 'empty' } as const;
    for (const id of targets.ids) this.pairs.get(id)?.room.sendText(message, spot);
    return targets; // Enqueued locally, not proof of remote receipt.
  }

  selectSignalTarget(id: string): boolean {
    if (this.role !== 'host' || !this.state().some((p) => p.id === id && canRouteSignals(p))) return false;
    this.signalId = id;
    this.emit('state');
    return true;
  }

  settingsState(): CqzState {
    const pairs = this.state();
    const signals = this.signalTarget(pairs);
    return {
      role: this.role,
      pairs: pairs.map((pair) => {
        const { id, invite, members } = pair;
        const remote = members.find((m) => !m.self);
        return { id, invite, name: remote?.name ?? null, online: remote?.path === 'lan',
          signals: signals === id, signalEligible: canRouteSignals(pair) };
      }),
    };
  }

  signalTarget(pairs = this.state()): string | null {
    const ready = pairs.filter(canRouteSignals);
    if (this.signalId !== null) return ready.some((p) => p.id === this.signalId) ? this.signalId : null;
    return ready.length === 1 ? ready[0].id : null;
  }

  activeRoom(): RoomManager | undefined {
    const selected = this.signalTarget();
    return selected ? this.pairs.get(selected)?.room : undefined;
  }

  roomForId(id: string): RoomManager | undefined {
    return this.pairs.get(id)?.room;
  }

  removeRoom(room: RoomManager): void {
    for (const [id, pair] of this.pairs) {
      if (pair.room === room) { this.remove(id); return; }
    }
  }

  sendPing(ping: PingId, spot: Spot): void {
    const selected = this.signalTarget();
    if (selected) this.pairs.get(selected)?.room.sendPing(ping, spot);
  }

  sendEmote(ref: EmoteRef, spot: Spot, fx?: number, sound?: string): void {
    const selected = this.signalTarget();
    if (selected) this.pairs.get(selected)?.room.sendEmote(ref, spot, fx, sound);
  }

  roomForPeer(peer: string): RoomManager | undefined {
    return [...this.pairs.values()].find(({ room }) => room.routeKind(peer) === 'lan')?.room;
  }

  updateProfile(): void {
    for (const { room } of this.pairs.values()) room.profileChanged();
  }

  setStatusFlags(flags: { paused: boolean; roomMuted: boolean }): void {
    for (const { room } of this.pairs.values()) room.setStatusFlags(flags);
  }

  private online(): LanRecipient[] {
    return this.state().flatMap(({ id, phase, lan, members }) => {
      if (phase !== 'active' || lan !== 'ok' || members.find((m) => m.self)?.status !== 'on') return [];
      const peer = members.find((m) => !m.self && m.path === 'lan' && !m.noChat && !m.textOff && !m.needsUpdate);
      return peer ? [{ id, name: peer.name }] : [];
    });
  }

  private async add(code: string): Promise<{ ok: true; id: string } | { ok: false; error: 'failed' }> {
    const id = randomUUID();
    const room = new RoomManager({
      ...this.deps, transports: [this.pool.createChannel()], pairOnly: true,
      deriveKeys: (canonical) => this.deps.deriveKeys(`cqz/pair/${canonical}`),
    });
    this.pairs.set(id, { code, room });
    room.on('state', () => { if (this.pairs.has(id)) this.emit('state'); });
    room.on('remoteText', (line: RemoteText) => this.emit('remoteText', id, line));
    room.on('remotePing', (ping: RemotePing) => this.emit('remotePing', ping));
    room.on('remoteEmote', (emote: RemoteEmote) => this.emit('remoteEmote', emote));
    room.on('emotes', (peer: string, hashes: string[]) => this.emit('emotes', peer, hashes));
    room.on('want', (msg: WantMsg) => this.emit('want', msg));
    room.on('chunk', (msg: ChunkMsg) => this.emit('chunk', msg));
    room.on('memberGone', (peer: string) => this.emit('memberGone', peer));
    try {
      const joined = await room.join(code);
      if (joined.ok && this.pairs.has(id)) return { ok: true, id };
    } catch (err) {
      console.warn('[cqz-lan]', err);
    }
    this.remove(id);
    return { ok: false, error: 'failed' };
  }
}
