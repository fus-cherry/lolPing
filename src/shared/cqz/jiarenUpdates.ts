export type JiarenRole = 'host' | 'guest';

export const jiarenArtifactName = (role: JiarenRole, version: string): string =>
  `Jiaren-${role === 'host' ? 'Host' : 'Guest'}-${version}-arm64.dmg`;

/** Accept an explicitly configured GitHub repository, never infer one from the source checkout. */
export function githubUpdateRepo(raw: unknown): string | null {
  return typeof raw === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9_.-]{1,100}$/i.test(raw)
    && !['.', '..'].includes(raw.split('/')[1]) ? raw : null;
}

export function jiarenReleaseUrl(raw: unknown, repository: string, version: string, asset?: string): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return null;
    const parts = url.pathname.split('/');
    if (parts.slice(1, 3).join('/').toLowerCase() !== repository.toLowerCase()) return null;
    const suffix = asset === undefined ? `/releases/tag/v${version}` : `/releases/download/v${version}/${asset}`;
    return '/' + parts.slice(3).join('/') === suffix ? url.href : null;
  } catch {
    return null;
  }
}
