// macOS-only QA: run test-owned offscreen BrowserWindows and actual TLS, without producing installers.
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import electron from 'electron';

if (process.platform !== 'darwin') throw new Error('Run this smoke check on a Mac with a WindowServer session.');
const source = fileURLToPath(new URL('.', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'cqz-v2-smoke-'));
try {
  const project = join(source, '../..');
  const textHtml = (await readFile(join(project, 'src/renderer/text/index.html'), 'utf8'))
    .replace('src="./main.ts"', 'src="./text.js"')
    .replace('<link rel="stylesheet" href="./text.css" />', '');
  await Promise.all([
    writeFile(join(temp, 'text.html'), textHtml),
    build({ entryPoints: [join(project, 'src/renderer/text/main.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: join(temp, 'text.js') }),
    build({ entryPoints: [join(project, 'src/preload/text.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(temp, 'textPreload.cjs') }),
    build({ entryPoints: [join(project, 'src/preload/settings.ts')], bundle: true, platform: 'node', format: 'cjs',
      external: ['electron'], outfile: join(temp, 'settingsPreload.cjs') }),
    copyFile(join(source, 'index.html'), join(temp, 'index.html')),
    copyFile(join(source, 'preload.cjs'), join(temp, 'preload.cjs')),
    build({ entryPoints: [join(source, 'ui.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: join(temp, 'ui.js') }),
    build({ entryPoints: [join(source, 'main.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(temp, 'main.cjs') }),
  ]);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.CQZ_OFFSCREEN_PROFILE = join(temp, 'profile');
  env.CQZ_QA_RENDERER_DIR = join(project, 'out/renderer');
  const run = spawnSync(electron, [join(temp, 'main.cjs')], { timeout: 55_000, stdio: 'inherit', env });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('The actual Electron smoke check failed: ' + (run.status ?? run.signal));
} finally {
  await rm(temp, { recursive: true, force: true });
}
