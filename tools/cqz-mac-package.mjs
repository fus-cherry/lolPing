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
await build({
  targets: Platform.MAC.createTarget(['dmg'], Arch.arm64),
  publish: 'never',
  config: {
    appId: `com.fuscherry.cqz.${role}`,
    productName: `CQZ ${label}`,
    extraMetadata: { cqzBuildRole: role },
    forceCodeSigning: true,
    mac: {
      notarize: false,
      // Chromium data packs are covered by the signed framework resource seal.
      signIgnore: [
        ...(manifest.build.mac.signIgnore ?? []),
        "[/]Electron Framework[.]framework[/](?:Versions[/][^/]+[/])?Resources[/].*[.]pak$",
      ],
    },
    dmg: { sign: true, artifactName: `CQZ-${label}-${'${version}'}-arm64.dmg` },
  },
});
