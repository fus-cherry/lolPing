# CQZ 0.7.0 / V2.1 test build

The Host creates named rooms that stay open at the same time. Each room has one reusable invite and explicit host approval. A guest can be in only one room and can only communicate with the pinned host. Groups never span rooms.

- Host launch: CQZ Host V2 → Rooms → New room → Copy invite or Show room invite. Paste the invitation into CQZ Guest V2 and approve the displayed request on the host. The host can separately operate other rooms through Inbox without changing the original draft.
- Settings, rooms and the local join policy are separate from the alternate classic lobby. Room history, identity and credentials are local. No internet relay or external discovery serves CQZ2 messages.
- Use two distinct devices for a pair and four for the two-room check. Same-host TCP tests use independent virtual endpoints and are not a physical local-network acceptance.
- Existing CQZ- invites are legacy invites, not CQZ2 invitations. Updating the candidate is explicit; do not mix package versions.

## Developer smoke

Use `CQZ_V2_ROLE=host npm run dev` or `CQZ_V2_ROLE=guest npm run dev` to select the preview entry point. CQZ2 host identity is encrypted using Electron's platform storage; deliberately unsupported stores with cleartext fallback are not accepted. On Mac, packages are built with `CQZ_PACKAGE_V2=1 node tools/cqz-mac-package.mjs host` (or `guest`) after building the source and native helpers. The signed workflow performs notarization separately.

Run `npm run typecheck`, `npm test`, and `npm run build`. The focused suite is `npx vitest run tests/main/cqz tests/renderer/cqzDesk.test.ts`. It covers four-node room isolation over TLS, targeted sends and receipt, room lifecycle, signal isolation, wrong-certificate rejection, reconnection, parallel votes, UI role distinction and a withdrawn approval that must not act on the next row.

On physical Macs, also verify permission refused/restored (launch from Finder), Bonjour and the IP fallback, reconnect after network changes, shortcut/IME focus, cold starts, non-current-room OS notification and no-WAN operation. Compile success alone does not satisfy these gates.

For the native Electron offscreen UI/TLS gate on macOS, run `node tools/cqz-electron-qa/run.mjs` before creating installers. It uses private temporary profiles and leaves the desktop windows hidden; it is separate from Finder and physical multi-device acceptance.

## Host organization
Rooms can be pinned and reordered within pinned or unpinned groups. The last room is restored from local host storage. Archived rooms keep their local data until explicitly deleted, and deletion is restricted to the selected archive. Rooms support normal alerts, action requests only, or mute; alert preferences do not alter permissions or message delivery. The Inbox can filter by room and event type; unconfirmed deliveries remain visible there and retry only the original eligible recipients. Guest status and name/short-ID filters are scoped to the selected room.
