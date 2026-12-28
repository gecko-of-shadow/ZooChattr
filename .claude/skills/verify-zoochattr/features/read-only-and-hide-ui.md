# Read only and hide the UI

Read only hides the message box so you cannot chat by accident. Ctrl+Shift+R toggles it, and so does Settings → Chat & mentions. Ctrl+Shift+H hides the message box, the view switch and the gear; the chats' names stay. A "Show UI" button brings them back. Beside it is a Read only button.

## Sub-features

- `read-only-on` hides the message box and saves `readOnly`.
- `read-only-off` brings the box back.
- `chrome-hide` hides the message box, views and gear and shows "Show UI".
- `chrome-show` brings them back.

## How to get to it (user POV)

- Press Ctrl+Shift+R, or use the Read only switch in Settings.
- While it is on, choose "Read only" beside the focused chat's name to turn it off.
- Press Ctrl+Shift+H. Choose "Show UI" or press Ctrl+Shift+H again.
- The shortcuts are listed in Settings → Window & startup.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor, `geckotown` joined, mock login so a message box exists to hide ([twitch-login.md](./twitch-login.md)). Logged out, there is only a login button; hiding it is a weaker check. Log in first.

- **Read only.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Shift+R` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Read only on: message box hidden"`. The textbox "Message #geckotown" is gone, and the focused chat's line has a "Read only" button. `side-effect` shows `"readOnly": true`. Screenshot `--out chrome/read-only.png`.
- **Off.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid line-read-only`. The message box or the "chat in #geckotown" confirm button is back. `readOnly` is false. Ctrl+Shift+R does the same.
- **Hide the UI.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Shift+H` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid show-chrome`. The gear, the view switch and the message box are gone; the names stay. Screenshot `--out chrome/hidden.png`. `side-effect` shows `"chromeHidden": true`.
- **Show.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid show-chrome` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid settings-gear`. The view switch and the message box are back too.

## Gotchas

- Ctrl+Shift+R is Chrome's hard reload. The app calls preventDefault. If the page reloads to the boot screen, the key never reached the app and the check failed.
- "Show UI" and the floating Read only button exist only while the UI is hidden (`data-testid=show-chrome` and `data-testid=read-only-toggle`).
- In a small window there is no "Read only" button beside the name. The bar at the bottom says "Read only: the message box is hidden. Ctrl+Shift+R shows it again." (`data-testid=bottom-bar-read-only`). It is only text; press the keys.
- Esc does not leave read only.
- Settings can stay open while the UI hides; the panel is not part of it.
