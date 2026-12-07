// Package the already-built arm64 app with a dedicated CQZ role and identity.
import { readFileSync } from "node:fs";
import { build, Platform, Arch } from 'electron-builder';

const role = process.argv[2];
if (process.platform !== 'darwin' || (role !== 'host' && role !== 'guest')) {
  console.error('Usage on macOS: node tools/cqz-mac-package.mjs host|guest');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const label = role === 'host' ? 'Host' : 'Guest';
const v2 = process.env.CQZ_PACKAGE_V2 === '1';
await build({
  targets: Platform.MAC.createTarget(['dmg'], Arch.arm64),
  publish: 'never',
  config: {
    appId: `com.fuscherry.cqz.${role}${v2 ? '.v2' : ''}`,
    productName: `CQZ ${label}${v2 ? ' V2' : ''}`,
    extraMetadata: { cqzBuildRole: role, ...(v2 ? { cqzBuildProtocol: 2, productName: `CQZ ${label} V2` } : {}) },
    forceCodeSigning: true,
    mac: {
      notarize: false,
      // Chromium data packs are covered by the signed framework resource seal.
      signIgnore: [
        ...(manifest.build.mac.signIgnore ?? []),
        "[/]Electron Framework[.]framework[/](?:Versions[/][^/]+[/])?Resources[/].*[.]pak$",
      ],
    },
    dmg: { sign: true, artifactName: `CQZ-${label}${v2 ? '-V2' : ''}-${'${version}'}-arm64.dmg` },
  },
});
