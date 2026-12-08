import jiaren from '../../config/jiaren.json';
import { githubUpdateRepo } from '../shared/cqz/jiarenUpdates';
import { app, type BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCqzBuildRole } from '../shared/lanRecipients';
import { platformOf, type Platform } from '../shared/platform';
import { APP_SCHEME } from './appProtocol';
import { portableDataDir } from './portable';

export type Page = 'overlay' | 'settings' | 'text' | 'panel' | 'teammate';

export const PLATFORM: Platform = platformOf(process.platform);
export const IS_MAC = PLATFORM === 'mac';
export const IS_LINUX = PLATFORM === 'linux';

const HELPER_FILE = PLATFORM === 'win' ? 'hook-helper.exe' : 'hook-helper';
const CONTEXT_HELPER_FILE = PLATFORM === 'win' ? 'context-helper.exe' : 'context-helper';

export const helperExePath = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, HELPER_FILE)
    : join(app.getAppPath(), 'native', 'hook-helper', 'build', HELPER_FILE);

/** The teammate's screen capture helper. Not built on Linux, where the teammate is hidden. */
export const contextHelperPath = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, CONTEXT_HELPER_FILE)
    : join(app.getAppPath(), 'native', 'hook-helper', 'build', CONTEXT_HELPER_FILE);

/** The Linux input setup script: an extraResource in a package, build/linux/ in a source checkout. */
export const linuxSetupScriptPath = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'linux-input-setup.sh')
    : join(app.getAppPath(), 'build', 'linux', 'linux-input-setup.sh');

/** Files from build/ that ship as extraResources (the macOS menu bar icon). */
export const buildResourcePath = (file: string): string =>
  app.isPackaged ? join(process.resourcesPath, file) : join(app.getAppPath(), 'build', file);

export const preloadPath = (name: Page): string => join(__dirname, '../preload', `${name}.js`);

/** Files from assets/ (in production they are copied into out/renderer by Vite's publicDir). */
export const assetPath = (...parts: string[]): string =>
  app.isPackaged ? join(__dirname, '../renderer', ...parts) : join(app.getAppPath(), 'assets', ...parts);

/**
 * The data folder of a portable build (a `data` folder next to the executable), or null in an installed build.
 * Decided once, before `app.ready`, from the launcher's environment or a `portable.txt` next to the executable.
 */
export const PORTABLE_DATA_DIR: string | null = portableDataDir({
  env: process.env, execPath: process.execPath, packaged: app.isPackaged, platform: PLATFORM,
});
export const IS_PORTABLE = PORTABLE_DATA_DIR !== null;

/** Settings, emotes and caches: Electron's appData/lolPing for an installed build, the `data` folder beside a portable one. */
const packagedManifest = IS_MAC && app.isPackaged ? readFileSync(join(app.getAppPath(), 'package.json'), 'utf8') : null;
export const CQZ_BUILD_ROLE = packagedManifest ? parseCqzBuildRole(packagedManifest) : null;
export const CQZ_BUILD_PROTOCOL: 1 | 2 = CQZ_BUILD_ROLE && packagedManifest && JSON.parse(packagedManifest)?.cqzBuildProtocol === 2 ? 2 : 1;
export const CQZ_BUILD_ID = CQZ_BUILD_ROLE
  ? CQZ_BUILD_PROTOCOL === 2 ? jiaren.roles[CQZ_BUILD_ROLE].bundleId : `com.fuscherry.cqz.${CQZ_BUILD_ROLE}`
  : null;
export const JIAREN_UPDATE_REPOSITORY = CQZ_BUILD_PROTOCOL === 2 ? githubUpdateRepo(jiaren.updateRepository) : null;
export const JIAREN_BUILD_NAME = CQZ_BUILD_ROLE && CQZ_BUILD_PROTOCOL === 2 ? jiaren.roles[CQZ_BUILD_ROLE].productName : null;
export const settingsDir = (): string =>
  PORTABLE_DATA_DIR ?? join(app.getPath('appData'), CQZ_BUILD_ROLE ? `CQZ-${CQZ_BUILD_PROTOCOL === 2 ? 'V2-' : ''}${CQZ_BUILD_ROLE}` : 'lolPing');

/** Where `page` is served from: the Vite dev server in development, lolping://app in production. `hash` is without the #. */
export function pageUrl(page: Page, hash = ''): string {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const suffix = hash ? `#${hash}` : '';
  return devUrl ? `${devUrl}/${page}/index.html${suffix}` : `${APP_SCHEME}://app/${page}/index.html${suffix}`;
}

/** `hash` (without #) is passed to the page, e.g. the settings section to open at. */
export function loadPage(win: BrowserWindow, page: Page, hash = ''): Promise<void> {
  return win.loadURL(pageUrl(page, hash));
}
