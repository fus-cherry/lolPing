// macOS-only QA: run test-owned offscreen BrowserWindows and actual TLS, without producing installers.
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import electron from 'electron';

if (process.platform !== 'darwin') throw new Error('Run this smoke check on a Mac with a WindowServer session.');
const source = fileURLToPath(new URL('.', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'cqz-v2-smoke-'));
try {
  await Promise.all([
    copyFile(join(source, 'index.html'), join(temp, 'index.html')),
    copyFile(join(source, 'preload.cjs'), join(temp, 'preload.cjs')),
    build({ entryPoints: [join(source, 'ui.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: join(temp, 'ui.js') }),
    build({ entryPoints: [join(source, 'main.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(temp, 'main.cjs') }),
  ]);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.CQZ_OFFSCREEN_PROFILE = join(temp, 'profile');
  const run = spawnSync(electron, [join(temp, 'main.cjs')], { timeout: 55_000, stdio: 'inherit', env });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('The actual Electron smoke check failed: ' + (run.status ?? run.signal));
} finally {
  await rm(temp, { recursive: true, force: true });
}
