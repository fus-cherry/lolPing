import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { LanPairings } from '../../src/main/lanPairings';
import { LanRoomPool } from '../../src/main/lanRoomPool';
import { deriveRoomKeys } from '../../src/main/roomCrypto';
import type { PeerKey, Transport, TransportStatus } from '../../src/main/transport';
import type { RemotePing, RemoteText } from '../../src/main/roomManager';

class Wire extends EventEmitter implements Transport {
  readonly kind = 'lan';
  readonly shared = false;
  status: TransportStatus = 'off';
  constructor(private readonly peers: Map<string, Wire>, private readonly id: string) {
    super();
    peers.set(id, this);
  }
  start(): void { this.status = 'ok'; this.emit('status', this.status); }
  stop(): void { this.status = 'off'; this.emit('status', this.status); }
  whenClosed(): Promise<void> { return Promise.resolve(); }
  sendTo(peer: PeerKey, packet: Uint8Array): void {
    queueMicrotask(() => {
      const target = this.peers.get(peer);
      if (target?.status === 'ok') target.emit('packet', this.id, packet);
    });
  }
  broadcast(packet: Uint8Array): void {
    for (const id of this.peers.keys()) if (id !== this.id) this.sendTo(id, packet);
  }
}

const spot = { d: 1, x: 0.5, y: 0.5 };

function peer(peers: Map<string, Wire>, name: string, role: 'host' | 'guest') {
  const socket = new Wire(peers, name);
  const pairing = new LanPairings(role, new LanRoomPool(socket), {
    now: Date.now, randomBytes, deriveKeys: deriveRoomKeys, appVersion: '0.6.0',
    profile: () => ({ name, color: 1, rgb: null, limit: 0, nf: [] }),
    resolveTarget: () => ({ displayId: 1, width: 100, height: 100 }),
    announceEmotes: () => [],
  });
  const received: { id: string; text?: string }[] = [];
  pairing.on('remoteText', (id: string, line: RemoteText) => received.push({ id, text: line.text }));
  const pings: RemotePing[] = [];
  pairing.on('remotePing', (ping: RemotePing) => pings.push(ping));
  return { pairing, received, pings, socket };
}

describe('LanPairings', () => {
  it('keeps guests isolated, sends to one or all explicitly and closes just one pairing', async () => {
    const peers = new Map<string, Wire>();
    const host = peer(peers, 'host', 'host'), a = peer(peers, 'a', 'guest'), b = peer(peers, 'b', 'guest');
    const { pairing: h } = host;
    try {
      const [idA, idB] = await Promise.all([h.invite(), h.invite()]);
      const inviteA = h.state().find((pair) => pair.id === idA)?.invite;
      const inviteB = h.state().find((pair) => pair.id === idB)?.invite;
      if (!idA || !idB || !inviteA || !inviteB) throw new Error('invites not created');
      expect(inviteA).not.toEqual(inviteB);
      expect(h.selectSignalTarget(idA)).toBe(false);
      expect(h.settingsState().pairs.every((pair) => !pair.signalEligible)).toBe(true);
      expect(await Promise.all([a.pairing.join(inviteA), b.pairing.join(inviteB)])).toMatchObject([{ ok: true }, { ok: true }]);
      expect((await a.pairing.join(inviteB)).ok).toBe(false);
      const ready = () => h.audience().kind === 'choose' &&
        a.pairing.audience().kind === 'direct' && b.pairing.audience().kind === 'direct';
      await new Promise<void>((resolve, reject) => {
        const sources = [h, a.pairing, b.pairing];
        const stop = () => { clearTimeout(timer); for (const source of sources) source.off('state', check); };
        const check = () => { if (ready()) { stop(); resolve(); } };
        const timer = setTimeout(() => { stop(); reject(new Error('pairings not ready')); }, 4500);
        for (const source of sources) source.on('state', check);
        check();
      });
      const audience = h.audience();
      expect(h.sendText(audience, [], 'not sent', spot).ok).toBe(false);
      expect(h.sendText(audience, [idA], 'only a', spot).ok).toBe(true);
      expect(h.sendText(audience, 'all', 'both', spot).ok).toBe(true);
      expect(a.pairing.sendText(a.pairing.audience(), [], 'reply to host', spot).ok).toBe(true);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(a.received.map((line) => line.text)).toEqual(['only a', 'both']);
      expect(b.received.map((line) => line.text)).toEqual(['both']);
      expect(host.received).toEqual([{ id: idA, text: 'reply to host' }]);
      expect(h.state().every((pair) => pair.internet === 'off')).toBe(true);
      h.sendPing('push', spot);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(a.pings).toHaveLength(0);
      expect(b.pings).toHaveLength(0);
      expect(h.selectSignalTarget(idA)).toBe(true);
      h.sendPing('push', spot);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(a.pings).toHaveLength(1);
      expect(b.pings).toHaveLength(0);
      h.remove(idA);
      expect(h.signalTarget()).toBe(null);
      expect(h.activeRoom()).toBeUndefined();
      expect(h.settingsState().pairs).toMatchObject([{ id: idB, signals: false, signalEligible: true }]);
      expect(h.selectSignalTarget(idA)).toBe(false);
      h.sendPing('push', spot);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(a.pings).toHaveLength(1);
      expect(b.pings).toHaveLength(0);
      expect(h.selectSignalTarget(idB)).toBe(true);
      expect(h.activeRoom()?.state().members.filter((m) => !m.self).map((m) => m.name)).toEqual(['b']);
      expect(h.settingsState().pairs).toMatchObject([{ id: idB, signals: true, signalEligible: true }]);
      h.sendPing('push', spot);
      expect(h.sendText(audience, 'all', 'stale', spot).ok).toBe(false);
      expect(host.socket.status).toBe('ok');
      expect(h.audience()).toEqual({ kind: 'direct', id: idB });
      expect(h.sendText(h.audience(), [], 'direct to remaining b', spot).ok).toBe(true);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(a.pings).toHaveLength(1);
      expect(b.pings).toHaveLength(1);
      expect(a.received.map((line) => line.text)).toEqual(['only a', 'both']);
      expect(b.received.map((line) => line.text)).toEqual(['both', 'direct to remaining b']);
    } finally {
      h.close();
      a.pairing.close();
      b.pairing.close();
    }
    expect(host.socket.status).toBe('off');
  });
});
