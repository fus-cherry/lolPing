# CQZ LAN host and guest

Select **Host** or **Guest** under **Settings → Room**. The same application
implements both roles; it remembers the role between launches. Pairing codes
and connected sessions are not restored on restart. Disconnect all pairings
before changing role or returning to classic rooms.

- The host creates a different `CQZ-…` invitation for each guest. Share each
  invitation only with the intended guest. It is not a group room code.
- A guest can join one invitation at a time. The host can keep up to 16
  invitations or pairings open. To pair after the guest restarts, remove the old
  pairing and create a fresh invitation.
- Press the configured text shortcut or choose **Write a message**. A single
  available recipient is used without a picker. With several, choose one, choose
  several, or use **Select all**. No recipient is selected initially. A new guest
  can't silently join a draft's audience. If a selected recipient drops off,
  the attempted send is rejected rather than silently changing the audience.
  Success means the message was sent to the local transport, not delivered or read.
- In a one-to-one pairing, ordinary pings, emotes and the roster use that
  peer. With several pairings, set a **Signal recipient** before sharing those
  gestures or using the roster and vote commands. This target is separate
  from the recipients selected for each text message. Votes and their keyboard
  commands are scoped to that one active pairing, not sent to the group. If the
  selected guest is removed or disconnects, signals are not redirected. Select
  an available guest under **Settings → Room**, even if only one remains.
- The pairing code is separate from classic rooms. A pair uses the existing
  authenticated packet format with a separate key for its code. The CQZ roles
  do not start or use public room relays. Other opt-in app functions such as AI
  and the separate update checker keep their original behavior.

## Dedicated macOS test builds

After running `npm run build:helper` and `npm run build`, package each arm64 role
with `node tools/cqz-mac-package.mjs host` or `node tools/cqz-mac-package.mjs guest`
using a Developer ID Application signing identity. Each build fixes its role
and has a distinct app ID and data folder. Neither test build checks for updates.
Test on separate Macs on the same LAN, with only one instance using the room
network on each Mac. Packaging does not submit to Apple for notarization.

## Verification

Test host + two guests on one LAN with no WAN access. Verify that A alone
receives a directed message, both receive an explicit group message, guest replies
reach the host only, dropping one guest doesn't break the other, and no selection
is silently redirected. On macOS, use a regular Finder launch of a signed app
and confirm shortcut pass-through, Chinese input composition and focus, mixed-DPI
monitors, permission denial/recovery, and wheel release/cancel. Compare input latency
and renderer frame times against the same build without the change.
