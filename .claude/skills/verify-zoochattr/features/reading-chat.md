# Reading chat

Each chat is a log of lines: time, badges, a colored name, and the message. A line that arrives while the chat is not on screen is unread. Coming back in view 1 shows "New since you left". A deleted line stays, faded and crossed out. If Settings hides its words, it says "message deleted".

## Sub-features

- `log-line` shows the mock welcome line with a timestamp and the name TokayTom.
- `log-unread` counts lines that arrive while that chat is not on screen.
- `log-marker` shows "New since you left" when you return.
- `log-deleted` keeps removed lines readable when "Show deleted messages" is on (the default).

## How to get to it (user POV)

- Join a channel. The lines appear in its pane, or in the single chat after you open it.
- Open one chat alone, go to the next with Ctrl+Tab, then come back to see the "New since you left" marker.
- Settings → Chat & mentions → "Show deleted messages" changes whether a removed line keeps its words.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor is healthy and both channels are joined ([add-channel.md](./add-channel.md)).
- Do not post `/__burst` or `/__say` on the mock. Those are test hooks. The mock sends lines by itself: TokayTom's welcome on join, then one every few seconds in each open channel.

- **See the line.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "welcome to #geckotown, grab a warm rock" --timeout 20000`. The snapshot lists a button "TokayTom" and "Reply to TokayTom". The time is at the start of the row (24-hour clock is the default).
- **Connection.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "Connected · anonymous"`. On screen it is only the green dot on the gear. The words are in the gear's tooltip and for screen readers. A dot that never becomes "Connected" means the mock IRC port was not the one Vite was built to use (`ws://127.0.0.1:17422` from `.env.mock`).
- **Leave.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+g`: `#geckotown` is alone. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Tab`: `#lizardlounge` is alone. Wait about 15 seconds. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid single-pick` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role option --name "unread"`: the row of `geckotown` counts what arrived. Close the picker with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`.
- **Return.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+Tab` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "NEW SINCE YOU LEFT"`. The marker is between the lines you saw and the new ones. Screenshot `--out reading/marker.png`.
- **Deleted lines.** The default keeps them. Confirm the switch "Show deleted messages" is on in Settings → Chat & mentions. A real deletion is a moderator action the mock does not perform by itself. Report the display toggle's saved value via `side-effect` (`showDeleted: true`) and do not claim a crossed-out row was shown unless a deletion was actually on screen.

## Gotchas

- The marker's text is in capitals on the page and "New since you left" in the snapshot.
- The grid shows the marker too, in a chat that you left with Ctrl+Tab or took off with − and put back, and after the window was away. A chat that only waited in the grid while another one was open alone counts unread lines but gets no marker.
- Names are buttons that insert an `@mention` after you are logged in and the message box is open. Clicking TokayTom while logged out does not send.
- The log's accessible name in the grid is `#geckotown messages` on the scroll area (`data-testid=chat-log-scroll` is shared by every pane; do not use it when more than one pane is mounted).
- The mock picks its lines at random. If the marker does not come, wait longer before you return. Do not use a test route.
