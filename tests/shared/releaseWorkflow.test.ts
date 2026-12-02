import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The release workflow cannot run here, so these checks keep its ordering from regressing: installed apps read latest.yml from the
// newest *published* release, so the release has to stay a draft until both installers and the update files are uploaded.
const workflow = readFileSync(join(__dirname, '../../.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');

/** The text of one top-level job. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThanOrEqual(0);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z]+:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

function expectOrder(text: string, ...commands: string[]): void {
  let previous = -1;
  for (const command of commands) {
    const position = text.indexOf(command);
    expect(position, command).toBeGreaterThan(previous);
    previous = position;
  }
}

function shellStep(jobName: string, stepName: string): string {
  const step = job(jobName).split('\n      - ').find(section => section.startsWith(`name: ${stepName}\n`));
  const script = step?.split('\n        run: |\n')[1];
  if (!script) throw new Error(`Missing script for ${stepName}`);
  return script.replace(/^ {10}/gm, '');
}

// Exercise the workflow's Bash itself. gh reads a fixture for lookups and reports any write it was asked to perform.
function withReleaseState(script: string, reply: string, status: number) {
  const stub = `gh() {
    case "$1 $2" in
      "api --paginate"|"release view") printf '%s\\n' "$REPLY_STATE"; return "$REPLY_STATUS" ;;
      *) echo "WRITE $*" ;;
    esac
  }`;
  return spawnSync('/bin/bash', ['-eo', 'pipefail', '-c', `${stub}\n${script}`], {
    encoding: 'utf8', timeout: 5000,
    env: { GITHUB_REPOSITORY: 'fixture/lolPing', GITHUB_REF_NAME: 'v1.2.3', DMG: 'fixture.dmg',
      REPLY_STATE: reply, REPLY_STATUS: String(status) },
  });
}

describe('release workflow', () => {
  it('runs only for version tags and checks the package version before creating a release', () => {
    const triggers = workflow.match(/^on:\n([\s\S]*?)\n\n/m)?.[1];
    expect(triggers).toBe("  push:\n    tags: ['v*']");
    expect(workflow).toContain('concurrency:\n  group: release-${{ github.ref }}\n  cancel-in-progress: false');
    expectOrder(job('release'), `test "v$(node -p "require('./package.json').version")" = "$GITHUB_REF_NAME"`,
      'gh release create');
  });

  it.runIf(process.platform !== 'win32')('creates a missing draft and lets only a current draft receive uploads', () => {
    const prepare = shellStep('release', 'Prepare the draft release');
    const uploads = [shellStep('windows', 'Upload the Windows downloads'), shellStep('mac', 'Upload the disk image')];
    expect(prepare).toContain('select(.tag_name == env.GITHUB_REF_NAME) | .draft');
    for (const [scenario, reply, status] of [
      ['missing', '', 0],
      ['draft', 'true', 0],
      ['published', 'false', 0],
      ['API error', '', 1],
      ['later page failed', 'true', 1],
    ] as const) {
      const missing = scenario === 'missing';
      const draft = scenario === 'draft';
      const prepared = withReleaseState(prepare, reply, status);
      expect(prepared.status === 0, scenario).toBe(missing || draft);
      expect(prepared.stdout.includes('WRITE '), scenario).toBe(missing);
      if (missing) expect(prepared.stdout).toMatch(/WRITE release create v1\.2\.3 [^\n]*--draft/);
      if (scenario === 'published') expect(prepared.stdout).toContain('already published');
      for (const script of uploads) {
        const uploaded = withReleaseState(script, reply, status);
        expect(uploaded.status === 0, scenario).toBe(draft);
        expect(uploaded.stdout.includes('WRITE release upload'), scenario).toBe(draft);
      }
    }
  });

  it('attests and uploads the same four Windows files, including the portable build and the updater inputs', () => {
    const win = job('windows');
    const collect = win.split('\n      - ').find(step => step.includes('mkdir release/downloads'));
    expect(collect?.match(/"release\/[^"]+"/g)).toEqual([
      '"release/lolPing-Setup-${GITHUB_REF_NAME#v}.exe"',
      '"release/lolPing-${GITHUB_REF_NAME#v}-portable.exe"',
      '"release/latest.yml"',
      '"release/lolPing-Setup-${GITHUB_REF_NAME#v}.exe.blockmap"',
    ]);
    expectOrder(win, 'run: npm run dist', 'mkdir release/downloads', 'cp \\', 'release/downloads/\n',
      'uses: actions/attest@', 'subject-path: release/downloads/*',
      'gh release view "$GITHUB_REF_NAME" --json isDraft --jq .isDraft',
      'gh release upload "$GITHUB_REF_NAME" release/downloads/* --clobber');
  });

  it('verifies the Developer ID team on the disk image, bundled app and both native helpers before notarizing it', () => {
    const mac = job('mac');
    expect(mac).toContain('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists');
    expect(mac).toContain('certificate leaf[field.1.2.840.113635.100.6.1.13] exists');
    expect(mac).toContain('certificate leaf[subject.OU] = \\"$APPLE_TEAM_ID\\"');
    expectOrder(mac, 'npm run test:helper', 'run: npm run build\n', 'CSC_LINK: ${{ secrets.APPLE_CERTIFICATE_P12_BASE64 }}',
      'npm run package:mac:release', 'dmg="release/lolPing-${GITHUB_REF_NAME#v}-arm64.dmg"',
      'codesign --verify --strict -R="$signer" "$dmg"', 'hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"',
      'app="$mount/lolPing.app"', 'codesign --verify --deep --strict -R="$signer" "$app"',
      'codesign -d --entitlements - --xml "$app"', 'entitlements.get("com.apple.security.automation.apple-events") is not True',
      'for helper in hook-helper context-helper', 'codesign --verify --strict -R="$signer" "$app/Contents/Resources/$helper"',
      'echo "DMG=$dmg" >> "$GITHUB_ENV"', 'xcrun notarytool submit "$DMG"');
  });

  it('requires Apple to accept the image and attests the final stapled bytes before uploading them', () => {
    expectOrder(job('mac'), 'notarytool submit "$DMG"', '--wait --output-format json',
      'test "$(jq -r \'.status\' <<< "$result")" = Accepted', 'xcrun stapler staple "$DMG"', 'xcrun stapler validate "$DMG"',
      'uses: actions/attest@', 'subject-path: ${{ env.DMG }}',
      'gh release view "$GITHUB_REF_NAME" --json isDraft --jq .isDraft', 'gh release upload "$GITHUB_REF_NAME" "$DMG" --clobber');
  });

  it('uses Apple credentials only for the Mac release steps that need them', () => {
    const mac = job('mac');
    expect(mac).toContain('environment: macos-signing');
    expect(workflow.replace(mac, '')).not.toContain('secrets.');
    const sections = mac.split('\n      - ').filter(step => step.includes('secrets.'));
    expect(sections.map(step => Array.from(step.matchAll(/secrets\.(\w+)/g), match => match[1]))).toEqual([
      ['APPLE_CERTIFICATE_P12_BASE64', 'APPLE_CERTIFICATE_PASSWORD'],
      ['APPLE_TEAM_ID'],
      ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'],
    ]);
    const [sign, verify, notarize] = sections;
    expect(sign).toContain('CSC_LINK: ${{ secrets.APPLE_CERTIFICATE_P12_BASE64 }}');
    expect(sign).toContain('CSC_KEY_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}');
    expectOrder(sign, '${CSC_LINK:?', '${CSC_KEY_PASSWORD:?', 'npm run package:mac:release');
    expect(sign).not.toMatch(/npm run (build|dist)/);
    expectOrder(verify, '${APPLE_TEAM_ID:?', 'codesign --verify');
    expectOrder(notarize, '${APPLE_ID:?', '${APPLE_APP_SPECIFIC_PASSWORD:?', 'notarytool submit');
    expect(notarize).toContain('--apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID"');
    expect(notarize).toContain('--password "$APPLE_APP_SPECIFIC_PASSWORD"');
    const ci = readFileSync(join(__dirname, '../../.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    expect(ci).toContain('run: npm run dist:mac\n');
    expect(ci).not.toMatch(/secrets\.APPLE_|(?:dist|package):mac:release/);
  });

  it('grants signing permissions only to the jobs that attest and pins their attestation action', () => {
    expect(workflow).toContain('\npermissions: {}\n');
    for (const name of ['release', 'windows', 'mac', 'publish']) {
      const text = job(name);
      expect(text, name).toContain(name === 'mac' ? 'runs-on: macos-latest' : 'runs-on: windows-latest');
      const permissions = text.split('    steps:')[0].match(/^      [a-z-]+: write$/gm)?.map(line => line.trim());
      if (name === 'windows' || name === 'mac') {
        expect(permissions?.sort(), name).toEqual(['attestations: write', 'contents: write', 'id-token: write']);
        expect(text, name).toMatch(/uses: actions\/attest@[a-f0-9]{40} # v4\./);
        expect(text, name).toContain('needs: release');
      } else {
        expect(permissions, name).toEqual(['contents: write']);
      }
    }
  });

  it('publishes the draft in a last job that waits for both platform jobs', () => {
    const publish = job('publish');
    expect(publish).toMatch(/needs: \[windows, mac\]/);
    expect(publish).toContain('gh release edit "$GITHUB_REF_NAME" --draft=false');
    expect(publish).toMatch(/GH_REPO: \$\{\{ github\.repository \}\}/); // no checkout in this job, so gh needs to be told the repository
  });

  it('leaves no git credentials behind in the platform jobs (gh uses GH_TOKEN, and nothing there pushes)', () => {
    for (const name of ['windows', 'mac']) {
      const text = job(name);
      expect(text, name).toMatch(/actions\/checkout@v7\n\s+with:\n\s+persist-credentials: false/);
      expect(text, name).not.toMatch(/git (push|commit|tag)/);
      expect(text, name).toContain('GH_TOKEN: ${{ github.token }}');
    }
  });

  it('never publishes from the platform jobs', () => {
    expect(job('windows')).not.toContain('--draft=false');
    expect(job('mac')).not.toContain('--draft=false');
  });
});
