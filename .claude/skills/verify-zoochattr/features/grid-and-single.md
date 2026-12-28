# Grid and single chat

The 1·2·3·4·6·9 control sets how many chats are on screen. 1 is one chat. The others are grids: 2 side by side, 3 in a row, 2 by 2, 3 by 2, and 3 by 3. Ctrl+G flips between one chat and the grid. Esc returns to the grid. Drag a chat's picture onto another chat to swap them; double-click it to open that chat alone. Each row of chats has the names in one line under it, and the last line also has the switch and the gear. Every chat stays in view: a narrow window has fewer columns and more rows, and the grid itself does not scroll.

## Sub-features

- `view-switch` changes the layout from the bottom-left control. In narrow chats it shows only the current number until you point at it.
- `view-hotkey` uses Ctrl+G and Esc.
- `pane-focus` uses Ctrl+1 through Ctrl+9 to pick the pane the message box talks to.
- `pane-move` uses Alt+Shift and the left or right arrow key to move a chat to the next pane.
- `single-next` uses Ctrl+Tab and Ctrl+Shift+Tab to go through the chats in view 1.

## How to get to it (user POV)

- Choose a number at the bottom left. 4 is the default and starts selected. If only one number shows, point at it first.
- Press Ctrl+G, or double-click a chat's picture, to read one chat.
- Press Esc to come back to the grid.

## Driving it with verify-zoochattr

Preconditions:

- Both channels are joined ([add-channel.md](./add-channel.md)).
- Settings is closed. The Settings page has a second copy of the number switch without `view-*` test ids.

- **See the default.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid view-4`. The radio "4 chats" is checked.
- **Focus.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role region --name "#geckotown chat (focused)"` finds the first pane; it stands out with a thick colored frame and a colored line. Ctrl+2 does the same for the second one. On an empty pane the key opens the picker.
- **One chat.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` (it unfolds the switch in narrow chats) and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-1`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid single-header` finds the one name line; the other panes are gone. Screenshot `--out grid/single.png`.
- **Next chat.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Tab`, then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --attr data-single-header=lizardlounge`.
- **Esc.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`, then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid grid-header-geckotown`. The grid is back. Esc does nothing to the grid when Settings or a menu is open; those close first.
- **Hotkey.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+g`, then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid single-header`. The chat that you pointed at or chose last is alone. Press Ctrl+G again: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+g`, then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid grid-header-geckotown`.
- **Move.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Alt+Shift+ArrowRight`. `side-effect` shows `lizardlounge` first in `gridChannels`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Alt+Shift+ArrowLeft` puts it back.
- **More panes.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-6`. Six panes show, and `side-effect` shows `"gridSlots": 6`. Screenshot `--out grid/six.png`. Go back to 4 the same way: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-4`.
- **Narrow window.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 460 --height 760`. The four panes are in one column, all in view, and each chat still has its line under it. Screenshot `--out grid/narrow.png`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 1180 --height 760`: they are 2 by 2 again.

## Gotchas

- `view-4` is the switch at the bottom only. Settings → Window & startup has another "Grid slots" group. Close Settings before asserting a single `view-4`.
- While the switch is folded, a click on another number times out. Point at the switch first; it folds again when the pointer leaves.
- If no channel is on the grid, Ctrl+G opens the focused or the first one. The single view is empty (`data-testid=pane-empty-single`) only if there is no channel at all.
- Dragging a picture and double-clicking it are pointer motion. This harness can hover and click; it does not drag or double-click. Report them as not driven, and do not claim they passed because the keys work.
- Alt+Shift+arrow and Ctrl+G take the chat that the pointer went into last, even if the pointer has left it since. A click, Tab or Ctrl+number counts as well, which is why **Move** starts with `Control+1`. They take the focused chat only if no such chat is on the grid.
