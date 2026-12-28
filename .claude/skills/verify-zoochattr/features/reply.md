# Reply

Point at a chat line and choose the arrow at its end to answer that message. A line above the message box shows "Replying to @name" and the start of their text. Esc or the X clears it. Clicking the name still only inserts an `@mention`; it does not start a reply. Replying needs the login.

## Sub-features

- `reply-start` shows the reply line for a message.
- `reply-cancel` clears it with the X or Esc.
- `reply-send` sends the reply after login.
- `reply-name` inserts an `@mention` and does not open the reply line.

## How to get to it (user POV)

- Log in and join a channel so a line is visible.
- Hover the line. Choose "Reply to <name>".
- Type a reply and send, or press Esc, or choose "Cancel reply".

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor, `geckotown` joined, mock login done ([twitch-login.md](./twitch-login.md)).
- One chat on screen, with its box unlocked. Every chat line has its own Reply button, and `--nth -1` takes the last one on the page. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-1`. If the line says "chat in #geckotown", click `--testid channel-switch-unlock`.

- **Start.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Reply to TokayTom" --nth -1`. The button is invisible and takes no clicks until the pointer is on its line; the harness points there first.
- **Reply line.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid reply-banner`. The text includes `Replying to` and `@TokayTom`. Screenshot `--out reply/banner.png`.
- **Cancel.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Cancel reply"`. The reply line is gone. Start again with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Reply to TokayTom" --nth -1` and press `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`: it is gone too, and view 1 stays.
- **Name.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "TokayTom" --exact --nth -1`. The box contains `@tokaytom`, and there is no reply line.
- **Send.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Reply to TokayTom" --nth -1`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "waving back"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. The log shows your line with "Replying to @TokayTom" above it: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "waving back"`. Screenshot `--out reply/sent.png`.

## Gotchas

- The mock never confirms a reply. It does not read a line that starts with tags, as a reply does, so it sends no copy back. After about ten seconds your line says "Not sent: Twitch never confirmed this message, so it probably wasn't sent." Report the reply as shown but not confirmed. A normal message is confirmed ([composer.md](./composer.md)).
- Logged out, the arrow shows but nothing comes up when you choose it: there is no box to reply in. The reply waits, and its line is there after the login.
- In the grid, the last "Reply to TokayTom" on the page can belong to another chat. Choosing it moves the focus there.
- Clicking the name button "TokayTom" is a different control. The reply line stays down.
- There is one reply at a time, and it belongs to its chat. In another chat its line is gone. Go back, and it is there again as soon as the box is unlocked.
- Do not mark reply sent because the reply line was visible. The line in the log is the send proof.
