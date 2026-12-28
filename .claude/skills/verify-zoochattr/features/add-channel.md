# Add a channel

A pane without a chat has the button "Pick a channel". It opens the channel picker in that pane. A person types a Twitch name, a `#name`, or a twitch.tv link there and sees that chat. A bad name is rejected and is not joined.

## Sub-features

- `add-empty` joins from an empty pane.
- `add-forms` takes a name, a `#name` and a twitch.tv link for the same channel.
- `add-reject` rejects spaces and a VOD url.
- `add-persist` keeps the channel in `settings.json` after it is joined.

## How to get to it (user POV)

- Choose "Pick a channel" in an empty pane, or ⋯ beside a chat's name.
- Type the name in the box at the top of the picker and press Enter, or choose the row "Add #name". Enter takes the marked row: a channel in the list that contains your text comes before "Add #name".
- Press Esc, or choose the arrow beside the box, to close the picker without a change.

## Driving it with verify-zoochattr

Preconditions:

- Doctor reports the desktop window, an empty data dir, and only empty panes.
- The mock is the chat boundary. The welcome line below is not sent by real Twitch.

- **See the empty panes.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid pane-empty-0`. Each of the four panes says "Pick a channel". The current view's number is at the bottom left and the gear at the bottom right.
- **Open the picker.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-0` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid channel-picker`. It fills the first pane: a text box, "Following" with "Log in to see the channels you follow.", and "Added" with nothing in it.
- **Type a channel.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --testid channel-picker-search --value geckotown` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser screenshot --out add-channel/typed.png`. The shot shows `geckotown` in the box and the row "Add #geckotown".
- **Join.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --testid channel-picker-search --key Enter`. The picker is gone and a region named `#geckotown chat` is in the first pane. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "welcome to #geckotown, grab a warm rock" --timeout 20000`.
- **Result.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser screenshot --out add-channel/result.png` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser snapshot --out add-channel/result.aria.txt`. The window shows TokayTom's welcome line, `#geckotown` with a login button in the line under it, and "Pick a channel" in the other three panes.
- **Persist.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs side-effect`. The copied `settings.json` has `"channels": ["geckotown"]` and `"gridChannels": ["geckotown"]`.
- **Add a second one with a link.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-1`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --testid channel-picker-search --value "https://www.twitch.tv/LizardLounge"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role option --name "Add #lizardlounge"`. `#lizardlounge` gives the same row. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --testid channel-picker-search --key Enter` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid grid-header-lizardlounge`.
- **Reject a bad name.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-2`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --testid channel-picker-search --value "bad name!"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid picker-invalid`. The text is "That doesn't look like a Twitch channel. Use letters, numbers and underscores." There is no row to add, and Enter does nothing. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --testid channel-picker-search --value "https://www.twitch.tv/videos/1234567890"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid picker-invalid`. The same rejection appears. Close the picker with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs side-effect` lists only the two channels.

## Gotchas

- The welcome sentence is hardcoded in the mock. If it never shows, the window is not on the mock, or the join did not reach IRC. Do not post to the mock's test routes to invent the line.
- Enter takes the marked row. A second Enter is not required.
- `settings.json` does not exist until this join (or another preference change). A missing file before the join is expected.
- The browser stand-in stores the same JSON in `localStorage`, not in `settings.json`. Doctor must say `standIn` is false before this counts as the desktop app.
