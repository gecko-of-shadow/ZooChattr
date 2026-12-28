# Message box

The message box is in the bottom line, beside the name of the focused chat, and sends there. While you write it takes the whole line, and in narrow chats the line beside it too. Until you log in there is a "Log in to chat" button instead. With "Confirm channel before typing" on (the default), switching chats replaces the box with "chat in #channel" until you press it. Enter sends. Up and down recall what you sent. `/me` sends an action.

## Sub-features

- `composer-locked-out` shows the login prompt while anonymous.
- `composer-confirm` requires "chat in #channel" after a channel change.
- `composer-send` sends a line and shows it in the log.
- `composer-recall` puts the previous sent line back with the up arrow.
- `composer-slash-me` sends a line that starts with `/me`.
- `composer-wide` covers the line of the chat beside it while you write in a narrow chat.

## How to get to it (user POV)

- Join a channel. If you are logged out, the focused chat's line has a "Log in to chat" button.
- Log in ([twitch-login.md](./twitch-login.md)). The box says "Send a message" (Squawk / Bloop / Trumpet on an animal theme). In view 1 it says the channel's name.
- Click another chat. Press the "chat in #channel" button in its line before typing.
- Type and press Enter, or choose Send.

## Driving it with verify-zoochattr

Preconditions:

- Desktop window, both channels joined ([add-channel.md](./add-channel.md)).
- Sending requires the mock login. If login is not completed, stop at the login prompt and follow [twitch-login.md](./twitch-login.md). Do not skip the confirm-channel step to make send easier; the default setting is on.

- **Logged out.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid login-prompt`. There is no textbox "Message #geckotown". Now log in.
- **Confirm the channel.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1`. The first chat's line has the button "chat in #geckotown". Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock`. The message box takes its place.
- **Type.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "hello from the zoo"` and screenshot `--out composer/typed.png`. The box has the whole line beside the name, with the smiley and Send at its end.
- **Send.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. Wait for the text `hello from the zoo` in the log (`--timeout 20000`). Screenshot `--out composer/sent.png`. The status is "Connected · geckotester". The mock echoes the line on the read connection; a "sending…" spinner that never becomes the line means the write connection was rejected.
- **Recall.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key ArrowUp`. The box contains `hello from the zoo` again and has not sent a second copy. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key ArrowDown` empties it.
- **Action.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "/me waves"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. The log shows `GeckoTester waves` without a colon.
- **Narrow chats.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 900 --height 760`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-3`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #lizardlounge" --value "a gecko on a warm rock says hello to everyone here"`. The box also covers the line of the chat beside it. Screenshot `--out composer/narrow.png`. Then empty the box and go back: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #lizardlounge" --value ""`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 1180 --height 760`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-4`.

## Gotchas

- Confirm-channel hides the textbox. Filling "Message #geckotown" before the unlock click fails with zero matches. That failure is the feature working.
- Send is disabled while the read connection is down or the box is empty. In narrow chats it shows only once there is text, and the smiley only while the caret is in the box.
- Git Bash turns `/me` into a Windows path. Put `MSYS_NO_PATHCONV=1` in front of that command, or use PowerShell.
- `/me` is still a send. Watch the log for the line, not only an empty box.
- The mock does not echo to the connection that sent. The line you see is the read connection's copy. A NOTICE containing `fail-me` is the mock's rate-limit test hook; do not type `fail-me` to prove send.
- In a small window the box is in the bar at the bottom, and the bar's message has the button "Log in with Twitch" while you are logged out.
- Room-mode chips (emote-only, followers-only, subs-only, slow) show at the right end of the box when the room sets them. The mock's ROOMSTATE is all off, so those chips stay hidden. Do not treat a missing chip as a bug on this mock.
