# History server

A history server is your own chat logger. ZooChattr asks it for the lines it missed: at startup, when you add a channel, and after a lost connection. Settings stores the address. The read token is stored with the Twitch login, not in `settings.json` and not in a backup. The mock speaks the same read API on `http://127.0.0.1:17423` with read token `mock-read-token`.

## Sub-features

- `history-save` saves an address and a token from Account & history.
- `history-status` says connected, unauthorized, or that the channel is not recorded.
- `history-token-hidden` never prints the token back into the form or into `settings.json`.
- `history-off` clears the address to turn the built-in server off.

## How to get to it (user POV)

- Gear → Account & history → History server.
- Paste the address and the read token. Choose Save.
- After a new token, the line under the form says whether it connected.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor. Join `geckotown` first so the status can name a channel.
- Use the mock address. Do not point this at a real logger unless you intend to use a real read token, and do not copy that token into the evidence directory.

- **Open.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Account & history"`. The address field's label is "History server address". The token field's label is "History server read token".
- **Save the mock.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "History server address" --value "http://127.0.0.1:17423"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "History server read token" --value "mock-read-token"` then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid history-server-save`.
- **Status.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Connected, but the logger doesn't record #geckotown"` (test id `history-server-status`; the mock has not been given lines through a user action). Screenshot `--out history/status.png`. That sentence is the pass for "the server answered". It is not a pass for "missed chat was filled in".
- **Token not in settings.** `side-effect` shows `"historyServer": "http://127.0.0.1:17423"` and does not contain `mock-read-token`. The token field's placeholder becomes "Saved. Paste a new token to replace it".
- **Bad token.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "History server read token" --value nope`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid history-server-save` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "The history server turned down that token."`.
- **Remove the token.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Remove token"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Read token removed."`. Save `mock-read-token` again if later recipes need it.
- **Bad address.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "History server address" --value "http://logger.example"`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid history-server-save` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "That isn't an https:// address."`. `historyServer` in `side-effect` is still the mock's.

## Gotchas

- Filling missed chat needs lines the logger actually stored, then a start, a new channel or a new connection. It also needs "Remember chat history" on. The mock starts with nothing stored. Do not POST `/__history` to seed lines; that is a test hook. Stop at the "doesn't record" status.
- `http://` is accepted only for `127.0.0.1` and `localhost`. Any other host must be `https`. A bad address does not save.
- The README in `logger/` says the fields live under Settings → Window. The window puts them under Account & history. Follow the window.
- A built-in `VITE_HISTORY_SERVER` is not set in `.env.mock`. The address field starts empty. Releases may show a built-in address; clearing it and saving turns that off (`historyServerOff`).
