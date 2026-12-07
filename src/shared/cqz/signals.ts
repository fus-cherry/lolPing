import { isEmoteFx, isEmoteRefShape, type EmoteRef } from '../emotes';
import { isPingId, type PingId } from '../pings';
import { isLeagueSound } from '../leagueSounds';

export type CqzSpot = { d: number; x: number; y: number };
export type CqzSignal = CqzSpot & (
  { kind: 'ping'; id: PingId } | { kind: 'emote'; ref: EmoteRef; fx?: number; sound?: string }
);
export type CqzReceivedSignal = { roomId: string; actorId: string; name: string; signal: CqzSignal };
export function readSignal(input: unknown): CqzSignal | null {
  if (!input || typeof input !== 'object') return null;
  const v = input as Record<string, unknown>;
  if (typeof v.d !== 'number' || !Number.isInteger(v.d) || v.d < 1 || v.d > 32 ||
    typeof v.x !== 'number' || !Number.isFinite(v.x) || v.x < 0 || v.x > 1 ||
    typeof v.y !== 'number' || !Number.isFinite(v.y) || v.y < 0 || v.y > 1) return null;
  const spot = { d: v.d, x: v.x, y: v.y };
  if (v.kind === 'ping' && isPingId(v.id)) return { kind: 'ping', id: v.id, ...spot };
  if (v.kind === 'emote' && isEmoteRefShape(v.ref)) return {
    kind: 'emote', ref: v.ref, fx: isEmoteFx(v.fx) ? v.fx : undefined,
    sound: typeof v.sound === 'string' && isLeagueSound(v.sound) ? v.sound : undefined, ...spot,
  };
  return null;
}
