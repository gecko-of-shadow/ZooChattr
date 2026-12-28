# Spell check

With the message box focused, misspelled words get a wavy underline, and fixes for the word show above the box. Emotes, names, commands, and links are left alone. On Windows the app asks Windows' own spell checker, or a built-in dictionary if Windows doesn't have the language. Click a fix, or press Alt+1 to Alt+3. Right-click a misspelling for suggestions, "Add to dictionary", or "Ignore".

## Sub-features

- `spell-underline` marks `recieve` in the box.
- `spell-fix` replaces the word with a click or with Alt+1.
- `spell-ignore-emote` does not mark `Kappa`.
- `spell-menu` offers suggestions from a right-click.
- `spell-off` removes underlines when the setting is off.

## How to get to it (user POV)

- Log in and focus the message box. Spell check is on by default.
- Type a misspelling. The wavy line is under that word, and the fixes are above the box.
- Right-click the word for the menu (`data-testid=spell-menu`).
- Settings → Chat & mentions → Spell check turns it off or changes the personal word list.

## Driving it with verify-zoochattr

Preconditions:

- Desktop, mock login, message box unlocked for `#geckotown` ([composer.md](./composer.md)).
- Do not send the misspelling. This recipe only looks at the box.

- **Type.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value recieve` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --label "Message #geckotown"`.
- **Underline.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid spell-miss --timeout 20000`. The group "Spelling fixes for recieve" above the box has a button for each fix. Screenshot `--out spell/recieve.png`. The log has no new line.
- **Click a fix.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --attr data-fix=receive`. The box contains `receive` without an underline. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Backspace` puts `recieve` back.
- **Fix by key.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid spell-bar` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Alt+1`. The box contains `receive`.
- **Emote.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value Kappa`. There is no `spell-miss` for that word.
- **Menu.** A right click has to land on the word, so fill the whole box with it: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve recieve"`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid spell-bar`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --label "Message #geckotown" --button right` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid spell-menu`. The items are the suggestions, "Add to dictionary" and "Ignore". Screenshot `--out spell/menu.png`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role menuitem --name "Add to dictionary"`: the underlines go, and `side-effect` shows `"spellDictionary": ["recieve"]`.
- **Off.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value langauge` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid spell-miss`. Then run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Chat & mentions"`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role switch --name "Spell check"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Close settings"`. `spell-miss` is absent, and `side-effect` shows `"spellCheck": false`. Empty the box: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value ""`.

## Gotchas

- The underline is not the browser's spellcheck. The input sets `spellCheck` false on purpose so Edge's checker stays off. Judge `data-testid=spell-miss`, not the browser's red line.
- The underline element takes no clicks. Right-click the message box itself.
- "Add to dictionary" appends to `spellDictionary` in `settings.json`. "Ignore" does not; it holds until the app closes.
- Spell check does not run while logged out, because the message box is not there.
- Linux and the browser stand-in use a dictionary that is bundled with the app. It is large and loads the first time the box is focused, so a wait under a second can be too short. Its fixes can differ from Windows'.
