# Backup and reset

About & data can save a JSON backup of preferences, favourites, and the channel list, restore that file, or reset settings to the defaults. The backup never includes the Twitch login or the history-server token.

## Sub-features

- `backup-save` writes a JSON file the user can keep.
- `backup-contents` includes channels and theme and excludes tokens.
- `backup-restore` applies a file the user picks.
- `reset-settings` returns switches and the theme to defaults after a confirm, and keeps the channel list and the login.

## How to get to it (user POV)

- Gear → About & data.
- Choose "Back up". It saves `zoochattr-settings-<date>.json` in the Downloads folder without a dialog.
- Choose "Restore…" and pick a file.
- Choose "Reset…", then "Really reset?" to confirm.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor and `geckotown` joined, so the backup has a channel to prove.
- A theme other than the default, so that the reset shows: run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Appearance"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Dark: Neutral grey"`.

- **See the actions.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "About & data"`. The buttons "Back up", "Restore…", and "Reset…" are visible. Screenshot `--out backup/panel.png`.
- **Back up.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Back up"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Backup saved"`. The harness sends the file to `downloads/` in the evidence directory. It contains `"skin": "dark"` and `geckotown`, and no `accessToken`.
- **Reset confirm.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-reset`. The button label becomes "Really reset?". Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-reset` again and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Settings reset"`. The toast says that channels and login stay. `side-effect` still lists `geckotown` in `channels`, and `"skin": "crested"`. Screenshot `--out backup/reset.png`.
- **Restore.** Do not click "Restore…". It opens a native file picker, which this harness can neither drive nor close. Report restore as not driven. Do not call a test-only function instead.

## Gotchas

- Reset asks twice. One click only arms "Really reset?" for four seconds and does not change settings.
- Reset keeps `channels` and the login, and it does not empty the window. The view goes back to 4: from 6 or 9, the chats after the fourth leave the grid but stay in the app. The hint on the row says "Keeps your channels and login."
- Do this after you have copied any `settings.json` you still need. Cleanup deletes the data directory anyway.
- The on-disk `settings.json` is the live file. The backup is a separate download. They are not the same path. Do not copy `settings.json` and call it the backup.
- On Linux the harness cannot say where the download goes. It lands where the webview puts it.
- Login survives reset. `side-effect` still must not contain a token. The status can stay "Connected · geckotester".
