# Read only and hide the UI

Read only hides the message box so you cannot chat by accident. Ctrl+Shift+R toggles it, and so does Settings → Chat & mentions. Ctrl+Shift+H hides the message box, the view switch and the gear; the chats' names stay. A "Show UI" button brings them back. Beside it is a Read only button.

## Sub-features

- `read-only-on` hides the message box and saves `readOnly`.
- `read-only-off` brings the box back.
- `chrome-hide` hides the message box, views and gear and shows "Show UI".
- `chrome-show` brings them back.

## How to get to it (user POV)

- Press Ctrl+Shift+R, or use the Read only switch in Settings.
- Press Ctrl+Shift+H. Choose "Show UI" or press Ctrl+Shift+H again.
- The shortcuts are listed in Settings → Window & startup.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor, `geckotown` joined, mock login so a message box exists to hide. Logged out, there is only a login button; hiding it is a weaker check. Log in first.

- **Read only.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Shift+R`. The live region text includes "Read only on: message box hidden". The textbox "Message #geckotown" is gone, and the focused chat's line has a "Read only" button that turns it off again. `side-effect` shows `"readOnly": true`. Screenshot `--out chrome/read-only.png`.
- **Off.** Press Ctrl+Shift+R again. The message box or the "chat in #geckotown" confirm button is back. `readOnly` is false.
- **Hide the UI.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Shift+H`. Wait for `--testid show-chrome`. The gear, the view switch and the message box are gone. Screenshot `--out chrome/hidden.png`. `side-effect` shows `"chromeHidden": true`.
- **Show.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid show-chrome`. Test ids `bottom-bar-left` and `settings-gear` are back.

## Gotchas

- Ctrl+Shift+R is Chrome's hard reload. The app calls preventDefault. If the page reloads to the boot screen, the key never reached the app and the check failed.
- "Show UI" and the floating Read only button exist only while the UI is hidden (`data-testid=show-chrome` and `data-testid=read-only-toggle`).
- Esc does not leave read only.
- Settings can stay open while the UI hides; the panel is not part of it.
