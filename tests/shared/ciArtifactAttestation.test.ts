import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(join(__dirname, '../../.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const [builds, signing = ''] = workflow.split('\n  attest-packages:\n');
const steps = signing.split('\n      - ').slice(1);

describe('CI package attestation', () => {
  it('builds the Windows installer and portable app and the Mac disk image on their native runners', () => {
    const windows = builds.split('\n  test:\n')[1]?.split('\n  test-mac:\n')[0];
    const mac = builds.split('\n  test-mac:\n')[1];
    expect(windows).toContain('runs-on: windows-latest');
    expect(windows).toContain('run: npm run dist\n');
    expect(windows).toContain('name: lolPing-windows-x64');
    expect(windows).toContain('release/lolPing-Setup-*.exe');
    expect(windows).toContain('release/lolPing-*-portable.exe');
    expect(mac).toContain('runs-on: macos-latest');
    expect(mac).toContain('run: npm run dist:mac\n');
    expect(mac).toContain('path: release/*.dmg');
    expect(workflow).not.toMatch(/test-linux|dist:linux|build:site/);
    for (const runner of workflow.matchAll(/^    runs-on: (\S+)/gm)) {
      expect(runner[1]).toMatch(/^(windows|macos)-/);
    }
  });

  it('grants signing permissions only after all builds succeed on a trusted main push or manual run', () => {
    expect(builds).not.toMatch(/: write\b|write-all/);
    expect(signing).toContain('needs: [test, test-mac]');
    const gate = signing.split('    if: >-\n')[1]?.split('\n    runs-on:')[0].trim().replace(/\s+/g, ' ');
    expect(gate).toBe("github.repository == 'fus-cherry/lolPing' && github.ref == 'refs/heads/main' && " +
      "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')");
    const permissions = signing.split('    permissions:\n')[1]?.split('    steps:')[0].trim();
    expect(permissions).toBe('attestations: write\n      id-token: write');
  });

  it('downloads just the two named artifacts from this run and attests the collected files', () => {
    expect(steps).toHaveLength(4);
    const downloads = steps.slice(0, 2).map(step => step.match(
      /^uses: actions\/download-artifact@[0-9a-f]{40}[^\n]*\n        with:\n          name: (\S+)\n          path: (\S+)$/,
    )?.slice(1));
    expect(downloads).toEqual([['lolPing-windows-x64', 'windows'], ['lolPing-mac-arm64', 'mac']]);
    expect(steps[3]).toMatch(/uses: actions\/attest@[0-9a-f]{40}[^\n]*\n        with:\n          subject-path: packages\/\*\s*$/);
  });

  it.skipIf(process.platform === 'win32')('collects the original bytes and rejects a missing or empty file of any format', () => {
    const script = steps[2].split('        run: |\n')[1];
    function collect(inputs: Record<string, string>) {
      const dir = mkdtempSync(join(tmpdir(), 'lolping-ci-packages-'));
      try {
        mkdirSync(join(dir, 'mac'));
        mkdirSync(join(dir, 'windows'));
        for (const [file, bytes] of Object.entries(inputs)) writeFileSync(join(dir, file), bytes);
        const run = spawnSync('bash', ['-e', '-c', script], { cwd: dir });
        expect(run.error).toBeUndefined();
        if (run.status !== 0) return null;
        const collected = join(dir, 'packages');
        return Object.fromEntries(readdirSync(collected).map(file => [file, readFileSync(join(collected, file), 'utf8')]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    const inputs: Record<string, string> = {
      'mac/lolPing.dmg': 'disk image',
      'windows/lolPing-Setup-1.0.0.exe': 'installer',
      'windows/lolPing-1.0.0-portable.exe': 'portable',
    };
    const expected = Object.fromEntries(Object.entries(inputs).map(([file, bytes]) => [basename(file), bytes]));
    expect(collect(inputs)).toEqual(expected);
    for (const file of Object.keys(inputs)) {
      const partial = { ...inputs };
      delete partial[file];
      expect(collect(partial), `missing ${file}`).toBeNull();
      expect(collect({ ...partial, [file]: '' }), `empty ${file}`).toBeNull();
    }
  });
});
