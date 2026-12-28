# Quick switch

Ctrl+K opens a small dialog to jump to a channel. Type to filter the channels you have added. Enter opens the highlighted channel alone. Alt+Enter puts it in a grid pane. It does not add new channels; the channel picker does.

## Sub-features

- `switch-open` opens and closes the dialog.
- `switch-filter` narrows the list to channels you already joined.
- `switch-grid` uses Alt+Enter to put a channel in a grid pane.
- `switch-miss` says where to add a channel when nothing matches.

## How to get to it (user POV)

- Press Ctrl+K anywhere the view hotkeys are active (including while Settings is open; a real dialog or menu blocks other hotkeys, but Ctrl+K still toggles this one).
- Type in "Channel search".
- Press Enter, or Alt+Enter, or click a row. Press Esc to close without changing anything.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor and both channels joined ([add-channel.md](./add-channel.md)).
- The dialog's test id is `quick-switch-dialog`. The input's test id is `quick-switch` and its label is "Channel search".

- **Open.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+k`. Wait for `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role dialog --name "Switch channel"`. Screenshot `--out switch/open.png`.
- **Filter.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Channel search" --value gecko`. The list "Open channels" shows only `geckotown`.
- **Open alone.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Channel search" --key Enter`. The dialog closes and view 1 shows `#geckotown`: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --attr data-single-header=geckotown`. Return to the grid with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`.
- **Put it in a pane.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --testid grid-header-lizardlounge`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+k`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Channel search" --value gecko` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Channel search" --key Alt+Enter`. The chat goes to the pane under the pointer, and the two chats change places. `side-effect` shows `lizardlounge` first in `gridChannels`.
- **No match.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+k`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Channel search" --value skinkstation` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "No open channel matches."`. The text names the ⋯ button as the way to add one. Enter does nothing.
- **Close without a change.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`. The dialog is gone and `channels` is unchanged.

## Gotchas

- Ctrl+K in a normal browser is the location bar. In the Tauri webview the page handler runs. On the browser stand-in, confirm the dialog opened; if Chrome stole the key, the stand-in did not exercise the shortcut and the click path is not a substitute you should silently call a pass. Report it.
- Alt+Enter is the grid drop. Plain Enter opens single view.
- Alt+Enter takes the pane that the pointer went into last (a click, Tab or Ctrl+number counts as well), or else the focused one. Do it from the grid: in view 1 it changes the grid that you don't see.
