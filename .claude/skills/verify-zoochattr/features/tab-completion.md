# Tab completion

Tab finishes an emote or a chatter name in the message box. The first Tab fills the best match. Tab again, or the arrow keys, cycles. Shift+Tab goes back. A word that starts with `@` completes people who have spoken. Matches also appear in a strip above the box.

## Sub-features

- `tab-emote` completes `Kap` to an emote name without sending.
- `tab-cycle` moves to the next match and back.
- `tab-user` completes `@to` to a person who has spoken in that chat.
- `tab-accept` takes the match with Enter, which does not send yet.

## How to get to it (user POV)

- Focus the message box of a joined channel you are logged into.
- Type at least two letters, or `@`, and press Tab.
- Press Tab again to cycle, or click a row in the strip ("Suggestions").

## Driving it with verify-zoochattr

Preconditions:

- Desktop, mock login, message box for `#geckotown` unlocked ([composer.md](./composer.md)).
- TokayTom has spoken the welcome line, so `@` completion has that name.
- The mock emote set includes `Kappa` and several names that start with `gecko`.

- **Emote.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value Kap` then `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Tab`. The box text becomes `Kappa` followed by a space. Screenshot `--out tab/emote.png`. The log does not contain a newly sent line.
- **Suggestions.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid tab-complete`. The strip above the box is visible while matches are open. Its accessible name is "Suggestions".
- **Accept.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. The strip closes, `Kappa` stays in the box, and nothing is sent. Only the next Enter would send.
- **Cycle.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value ge` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Tab`, then the same `press` again. The box goes to the next name in the strip. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Shift+Tab` goes back to the first.
- **Name.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "@to"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Tab`. The box contains `@tokaytom`. Screenshot `--out tab/name.png`. Empty the box: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value ""`.

## Gotchas

- Tab completion needs two characters (`MIN_TYPED`). One letter does not open the strip. After `@` it needs none: `@` alone offers the people who spoke last.
- Enter sends when the strip is closed. Look at the strip before you press it.
- The feature is off when Settings → Emotes turns off "Tab finishes emote and chatter names", or when the per-channel override turns it off for this channel. The strip then never appears.
- Names come from people who have spoken in that channel. On the mock that is TokayTom at first, then the others as their lines come in. Your own name never comes up.
