# Chat history on this PC

"Remember chat history" keeps about 48 hours of messages per channel in the data directory so logs come back after a restart. The files are `chat/<login>.jsonl` under `ZOOCHATTR_DATA_DIR`. Turning the switch off stops saving and wipes what is stored. "Clear history…" deletes the files and the lines on screen after a second click.

## Sub-features

- `history-file` writes a jsonl file for a joined channel.
- `history-restore` shows those lines again after a fresh launch with the same data directory.
- `history-clear` removes the files from Settings.
- `history-off` removes them when the switch is turned off.

## How to get to it (user POV)

- Gear → Account & history → Remember chat history. It is on by default.
- "Clear history…", then "Really clear?", is on the same page.
- Quit and open ZooChattr again. The channel's recent lines are already there.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor (not the browser stand-in). The stand-in does not write `chat/*.jsonl`.
- `geckotown` joined so the welcome line exists.
- The data directory: `launch` prints it as `dataDir`. Cleanup deletes it.

- **Wait for the file.** The app appends about every 30 seconds, and also on page hide. After the welcome line has been on screen, wait 35 seconds, then look in the data directory for `chat/geckotown.jsonl`. The line text `grab a warm rock` is inside it. Copy that file into the evidence directory yourself if you want it kept; cleanup deletes the data directory.
- **Clear.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Account & history"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid clear-chat-history`. The button now says "Really clear?". Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid clear-chat-history` again and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Chat history cleared"`. `chat/geckotown.jsonl` is gone. The lines from before are gone from the chat too.
- **Switch off.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role switch --name "Remember chat history"`. `side-effect` shows `"rememberChatHistory": false`, and no file comes back in the `chat` directory.
- **Restore.** Not possible here: `launch` always starts with a new, empty data directory. Report restore as not driven. Do not start the app yourself with a copy of the data. Without `ZOOCHATTR_VERIFY=1` it opens a normal window on the owner's screen, takes the production single-instance key, and can delete the owner's Startup shortcut.

## Gotchas

- Checking the file one second after the line appears fails even when history works. The flush interval is 30 seconds.
- One click on "Clear history…" deletes nothing. The second one counts only within four seconds.
- The mock keeps sending lines, so with the switch on the file comes back after a clear. Look right after the toast.
- `settings.json` does not contain the messages. The jsonl file does.
- Clear and the off switch both delete history. Do not run both and then wonder which one deleted it. Run one, confirm, then the other on a new line if you need both.
- A release build's folder is `ZooChattr-data` next to the exe, or in the user's app data if that place can't be written, unless `ZOOCHATTR_DATA_DIR` is set. This harness always sets that variable.
