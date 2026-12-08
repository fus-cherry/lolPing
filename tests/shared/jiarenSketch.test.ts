import { expect, it } from 'vitest';
import { ALL_PINGS } from '../../src/shared/pings';
import { DEFAULT_CLICK_EMOTE, DEFAULT_EMOTE_WHEEL } from '../../src/shared/emoteCatalog';
import { sketchReaction, sketchSignal } from '../../src/shared/cqz/sketchArt';
import { githubUpdateRepo, jiarenArtifactName, jiarenReleaseUrl } from '../../src/shared/cqz/jiarenUpdates';
import { centerIcons } from '../../src/renderer/overlay/wheelItems';
import { DEFAULT_SETTINGS, overlaySettings } from '../../src/shared/settings';

it('draws unique offline signals and supplies the default reaction wheel while preserving originals', () => {
  expect(new Set(ALL_PINGS.map(({ id }) => sketchSignal(id))).size).toBe(ALL_PINGS.length);
  for (const id of [DEFAULT_CLICK_EMOTE, ...DEFAULT_EMOTE_WHEEL]) {
    expect(sketchReaction(id)).toContain('data:image/svg+xml,');
  }
  expect(sketchReaction('c:0123456789abcdef0123456789abcdef')).toBeUndefined();
  expect(centerIcons(overlaySettings(DEFAULT_SETTINGS)).ping).toMatch(/\.png$/);
  const sketch = centerIcons(overlaySettings({ ...DEFAULT_SETTINGS, cqzTheme: 'sketch' }));
  for (const icon of [sketch.ping, sketch.emote]) {
    const xml = decodeURIComponent(icon.split(',')[1]);
    expect(xml).toContain('viewBox="0 0 48 48"');
    expect(xml).not.toMatch(/<script|<image|href=/);
  }
});

it('requires an explicit release repository and only accepts same-repository, role-specific HTTPS assets', () => {
  for (const raw of [null, [], '', 'https://github.com/owner/repo', 'owner/..', 'owner/repo/extra']) {
    expect(githubUpdateRepo(raw)).toBeNull();
  }
  const repo = githubUpdateRepo('owner/jiaren')!;
  expect(jiarenArtifactName('host', '1.2.3')).toBe('Jiaren-Host-1.2.3-arm64.dmg');
  expect(jiarenArtifactName('guest', '1.2.3')).toBe('Jiaren-Guest-1.2.3-arm64.dmg');
  const correct = 'https://github.com/owner/jiaren/releases/download/v1.2.3/Jiaren-Host-1.2.3-arm64.dmg';
  expect(jiarenReleaseUrl(correct, repo, '1.2.3', jiarenArtifactName('host', '1.2.3'))).toBe(correct);
  for (const other of [
    correct.replace('https:', 'http:'), correct.replace('github.com/', 'github.com.example/'),
    correct.replace('/jiaren/', '/old/'), correct.replace('-Host-', '-Guest-'), correct + '?bad=1',
  ]) {
    expect(jiarenReleaseUrl(other, repo, '1.2.3', jiarenArtifactName('host', '1.2.3'))).toBeNull();
  }
});
