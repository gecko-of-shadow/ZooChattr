# Per channel

Per-channel overrides turn features off for one channel without changing the global switches. The features are 7TV, BetterTTV, FrankerFaceZ, overlay emotes, Tab completion, the emote menu, hover preview, highlight words, and deleted-message display.

## Sub-features

- `override-add` picks a channel.
- `override-off` turns one feature off for that channel only.
- `override-global` leaves the global switch on.

## How to get to it (user POV)

- Gear → Per channel.
- Choose one of your channels, or type a name in "Channel for feature overrides" and choose "Add".
- Turn off the feature you do not want there.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor and both channels joined ([add-channel.md](./add-channel.md)). The last step needs the mock login ([twitch-login.md](./twitch-login.md)).

- **Open.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Per channel"`.
- **Add the channel.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "#geckotown" --exact` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid channel-override-geckotown`. The block has a switch for each feature and a button "Remove".
- **Turn off the emote menu there.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role switch --name "Emote menu"`. `side-effect` shows `channelOverrides.geckotown` containing `"emotePicker"`, and top-level `emotePicker` still true. Close Settings: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Close settings"`.
- **See it.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --label "Message #geckotown"`. There is no smiley button (`emote-picker-button`). Screenshot `--out per-channel/no-picker.png`.
- **The other channel keeps it.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --label "Message #lizardlounge"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid emote-picker-button`.

## Gotchas

- With blocks for two channels, every switch name exists twice. Add `--nth`, or keep to one block.
- The box takes any channel name, also one that you have not added. The buttons are your channels that have no block yet.
- Feature ids in `settings.json` are the stored ids (`emotePicker`, and the other ids in the override checklist), not the on-screen sentences. Read the array and the missing button. Both must agree.
- A global off switch hides the feature everywhere. This recipe fails if `emotePicker` becomes false.
- Narrow chats show the smiley only while the caret is in the box. Click the box before you say that it is absent.
