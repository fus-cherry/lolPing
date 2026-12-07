export interface LanRecipient {
  /** Unique ID for one live pairing, not a device name or IP. Reconnecting creates a new ID. */
  id: string;
  name: string;
}

/** Planned when the composer opens. New pairs must not silently join an existing draft's audience. */
export type LanAudience =
  | { kind: 'offline' }
  | { kind: 'direct'; id: string }
  | { kind: 'choose'; options: readonly LanRecipient[] };

export function planLanAudience(online: readonly LanRecipient[]): LanAudience {
  const peers = [...new Map(online.map((peer) => [peer.id, { ...peer }])).values()];
  if (peers.length === 0) return { kind: 'offline' };
  if (peers.length === 1) return { kind: 'direct', id: peers[0].id };
  return { kind: 'choose', options: peers };
}

type LanSendTargets = { ok: true; ids: readonly string[] } | { ok: false; reason: 'empty' | 'changed' };

/** Resolve once, before sending anything. All is an explicit selection of the displayed snapshot. */
export function resolveLanAudience(
  audience: LanAudience, selected: readonly string[] | 'all', online: readonly LanRecipient[],
): LanSendTargets {
  if (audience.kind === 'offline') return { ok: false, reason: 'empty' };
  const candidates = audience.kind === 'direct' ? [audience.id] : audience.options.map((peer) => peer.id);
  const ids = audience.kind === 'direct' || selected === 'all' ? candidates : [...new Set(selected)];
  if (ids.length === 0) return { ok: false, reason: 'empty' };
  const live = new Set(online.map((peer) => peer.id));
  if (ids.some((id) => !live.has(id) || !candidates.includes(id))) return { ok: false, reason: 'changed' };
  return { ok: true, ids };
}

export type CqzRole = 'host' | 'guest';
// The signed package manifest sets this for dedicated macOS builds only.
export function parseCqzBuildRole(manifest: string): CqzRole | null {
  try {
    const role: unknown = JSON.parse(manifest)?.cqzBuildRole;
    return role === 'host' || role === 'guest' ? role : null;
  } catch {
    return null;
  }
}

export type CqzAction = 'get' | 'host' | 'guest' | 'invite' | 'join' | 'remove' | 'copy' | 'open-text' | 'signal' | 'exit';
export interface CqzState {
  role: CqzRole | null;
  fixedRole?: boolean;
  pairs: { id: string; name: string | null; invite: string | null; online: boolean; signals: boolean; signalEligible: boolean }[];
  error?: boolean;
}
