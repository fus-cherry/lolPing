import { EventEmitter } from 'node:events';
import type { RoomKeys } from './roomCrypto';
import type { PeerKey, Transport, TransportStatus } from './transport';

/** Keep the existing packet format: each bounded pair only accepts packets it can authenticate with its own key. */
export class LanRoomPool {
  private readonly channels = new Set<LanRoomChannel>();

  constructor(private readonly socket: Transport, private readonly capacity = 16) {
    if (socket.kind !== 'lan' || socket.shared) throw new Error('LAN unicast transport required');
    socket.on('packet', (from: PeerKey, bytes: Uint8Array) => {
      for (const channel of [...this.channels]) if (this.channels.has(channel)) channel.emit('packet', from, bytes);
    });
    socket.on('peerGone', (peer: PeerKey) => {
      for (const channel of [...this.channels]) if (this.channels.has(channel)) channel.emit('peerGone', peer);
    });
    socket.on('status', (status: TransportStatus) => {
      for (const channel of [...this.channels]) if (this.channels.has(channel)) channel.setStatus(status);
    });
  }

  createChannel(): Transport {
    return new LanRoomChannel(
      (channel, keys) => {
        if (this.channels.size >= this.capacity) return false;
        this.channels.add(channel);
        if (this.channels.size === 1) this.socket.start(keys);
        channel.setStatus(this.socket.status);
        return true;
      },
      (channel) => {
        if (!this.channels.delete(channel) || this.channels.size > 0) return Promise.resolve();
        this.socket.stop();
        return this.socket.whenClosed();
      },
      (peer, bytes) => this.socket.sendTo(peer, bytes),
      (bytes) => this.socket.broadcast(bytes),
    );
  }
}

class LanRoomChannel extends EventEmitter implements Transport {
  readonly kind = 'lan';
  readonly shared = false;
  status: TransportStatus = 'off';
  private running = false;
  private closing: Promise<void> = Promise.resolve();

  constructor(
    private readonly attach: (channel: LanRoomChannel, keys: RoomKeys) => boolean,
    private readonly detach: (channel: LanRoomChannel) => Promise<void>,
    private readonly send: (peer: PeerKey, bytes: Uint8Array) => void,
    private readonly spread: (bytes: Uint8Array) => void,
  ) {
    super();
  }

  start(keys: RoomKeys): void {
    if (this.running) return;
    this.running = true;
    if (!this.attach(this, keys)) {
      this.running = false;
      this.setStatus('unavailable');
    }
  }

  stop(): void {
    if (this.running) this.closing = this.detach(this);
    this.running = false;
    this.setStatus('off');
  }

  sendTo(peer: PeerKey, bytes: Uint8Array): void {
    if (this.running && this.status === 'ok') this.send(peer, bytes);
  }

  broadcast(bytes: Uint8Array): void {
    if (this.running && this.status === 'ok') this.spread(bytes);
  }

  whenClosed(): Promise<void> {
    return this.closing;
  }

  setStatus(status: TransportStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit('status', status);
  }
}
