# Twitch login

Login uses Twitch's device code. ZooChattr shows a code, the person approves it at twitch.tv/activate, and the password never goes in the app. Log out revokes the token. A Client ID is required. The mock build has `mock-client-id`. A real build uses `TWITCH_CLIENT_ID` from `.env` or a value pasted in Settings.

## Sub-features

- `login-code` shows a device code and the approve instructions.
- `login-session` becomes `GeckoTester` on the mock, or the real Twitch user when the mock is not used.
- `login-logout` returns to anonymous reading.
- `login-client-id` pastes an override in Settings → Account & history.

## How to get to it (user POV)

- Choose "Log in to chat" beside the focused chat's name, or "Log in with Twitch" in Settings → Account & history.
- Choose "Get a login code". ZooChattr opens twitch.tv/activate in the browser.
- On the mock, the code approves itself. On real Twitch, enter the code on that page.
- Log out from Settings → Account & history.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor is healthy and `geckotown` is joined ([add-channel.md](./add-channel.md)): the login button is beside a chat's name.
- This recipe is written for the mock boundary that `launch` starts. If doctor says `standIn`, the session is in `sessionStorage` and is dropped when that Chrome closes. Say so.

- **Start.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid login-prompt` then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Get a login code"`.
- **See the code.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "GECKO123" --timeout 10000` and screenshot `--out login/code.png`. The dialog says the password never touches the app. The harness holds back the login page: `launch.txt` has a line `link not opened` with its address.
- **Approved.** The dialog closes by itself. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Connected · geckotester" --timeout 20000`. Screenshot `--out login/in.png`. The focused chat's line has the message box or "chat in #geckotown", not the login button.
- **Where the token lives.** `side-effect` must not contain `accessToken` or `oauth:`. The keyring crate stores account `twitch-session` on service `ZooChattr`. Windows Credential Manager shows that as target `twitch-session.ZooChattr`. The history read token is account `history-token` on the same service (`history-token.ZooChattr`). A verify launch sets `ZOOCHATTR_VERIFY=1` and uses service `ZooChattr-verify` instead (`twitch-session.ZooChattr-verify` and `history-token.ZooChattr-verify`). It must not read or delete the `ZooChattr` service. `verify-guard.txt` in the evidence directory says `credential_service=ZooChattr-verify`. Do not dump either credential into evidence.
- **Log out.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Account & history"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Log out"`. It does not ask. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Connected · anonymous" --timeout 20000` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Close settings"`. The login button is back: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid login-prompt`.

## Gotchas

- If the code is not `GECKO123`, you are on real Twitch. The journey then waits for a person at twitch.tv/activate. Leave it failed. Do not paste a token into the webview.
- No Client ID: the dialog asks for one instead of "Get a login code". Mock mode always has `mock-client-id` from `.env.mock`. An empty `TWITCH_CLIENT_ID` on a non-mock build stops here.
- The mock approves after two polls. That is the mock, not a Twitch approval. Write that in the result.
- In a small window `login-prompt` is the whole message in the bottom bar, and a click in its middle does nothing. Use `--role button --name "Log in with Twitch"` there.
- "Sign in again to see follows." in the channel picker is a second login when the saved token lacks `user:read:follows`. The mock's new logins include it.
