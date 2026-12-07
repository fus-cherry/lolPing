import { HASH_RE } from '../../shared/emotes';
import { validateMessage, type WantMsg, type ChunkMsg } from '../../shared/roomProtocol';
import { record } from './tls';
const wirePeer = '0000000000000000';
export function assetList(value: unknown): string[] | null {
  return Array.isArray(value) && value.length <= 9 && value.every((h) => typeof h === 'string' && HASH_RE.test(h))
    ? [...new Set(value)] : null;
}

/** Validate old still-transfer frames, but identify the sender from the TLS connection only. */
export function assetPayload(input: unknown, peer: string): WantMsg | ChunkMsg | null {
  if (!record(input) || (input.t !== 'chunk' && input.t !== 'want')) return null;
  const message = validateMessage({ ...input, peer: wirePeer, seq: 1, ts: 0, ...(input.t === 'want' ? { to: wirePeer } : {}) });
  return message?.t === 'want' || message?.t === 'chunk' ? { ...message, peer } : null;
}
