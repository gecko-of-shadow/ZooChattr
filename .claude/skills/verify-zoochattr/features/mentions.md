# Mentions

Messages that say your name, reply to you, or contain a highlight word light up. While their chat is not on screen they also count: beside the view switch, on the channel's row in the picker, and in the tooltip of the tray icon. An optional chime plays, off until you turn it on, with a cooldown from 1 to 120 seconds and a Play button.

## Sub-features

- `mention-word` saves a highlight word.
- `mention-count` counts matching lines in a chat that is not on screen, and opens that chat.
- `mention-sound` turns the chime on and plays a preview.

## How to get to it (user POV)

- Gear → Chat & mentions → Highlight words.
- Type a word and save it (Ctrl+Enter, or leave the field).
- Gear → Chat & mentions → Mention sound. Choose Play to hear it before relying on chat.
- Read one chat alone. Choose the `@` count at the bottom to open the chat with the mention.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor and both channels joined ([add-channel.md](./add-channel.md)).
- A highlight only counts when a line containing the word arrives. The mock repeats six lines in random order; one contains `gecko` and one contains `close`. Do not inject a line through a mock test route.

- **Save a word.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Chat & mentions"`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --id pref-highlight --value "gecko, close"` then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --id pref-highlight --key Control+Enter`. `browser key` types into whatever is focused and will miss this box. `press` focuses the highlight-word field first. The list saves on Ctrl+Enter or when the field blurs. `side-effect` shows both words under `highlightWords`. Screenshot `--out mentions/word.png`.
- **Sound.** The switch is off by default: `side-effect` shows `"mentionSound": false`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role switch --name "Mention sound"`. The cooldown field and the button "Play mention sound" come up, and `side-effect` shows `"mentionSound": true`. Run the same command again to turn it off. The harness mutes the app, so do not report that a chime was heard.
- **Count.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Close settings"`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+g`: `#lizardlounge` is alone. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid mentions-elsewhere --timeout 90000`. The button's name is "1 mention in #geckotown" (or more). Screenshot `--out mentions/count.png`.
- **Open it.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid mentions-elsewhere` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --attr data-single-header=geckotown`. The line with the word is lit, and the count for `#geckotown` is gone. Now `#lizardlounge` is off the screen, so a count for that chat can come up within seconds.

## Gotchas

- Your login counts as a mention only after you are logged in. The mock also says `@geckotester`; those lines count only then. Anonymous mode still counts highlight words.
- A chat that is on screen lights its lines but does not count them, unless the window is minimized or closed to the tray.
- The title prefix `(n) ZooChattr` is the document title. The title of the window itself does not change. The tray tooltip mirrors it on the desktop shell. The stand-in has no tray.
- Cooldown hides later chimes. A single Play press does not prove the cooldown.
