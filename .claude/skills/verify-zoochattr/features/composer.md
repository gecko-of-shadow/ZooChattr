# Message box

The message box is in the line under the focused chat, beside its name, and sends there. While you write it takes the whole line, and in narrow chats the line beside it too. Until you log in there is a "Log in to chat" button instead ("Log in" in narrow chats). With "Confirm channel before typing" on (the default), switching chats replaces the box with "chat in #channel" until you press it. Enter sends. In an empty box, Up recalls what you sent and Down goes back. `/me` sends an action.

## Sub-features

- `composer-locked-out` shows the login prompt while anonymous.
- `composer-confirm` requires "chat in #channel" after a channel change.
- `composer-send` sends a line and shows it in the log.
- `composer-recall` puts the previous sent line back with the up arrow.
- `composer-slash-me` sends a line that starts with `/me`.
- `composer-wide` covers the line of the chat beside it while you write in a narrow chat.

## How to get to it (user POV)

- Join a channel. If you are logged out, the focused chat's line has a "Log in to chat" button.
- Log in ([twitch-login.md](./twitch-login.md)), and press "chat in #channel" if it is there. The box says "Send a message" (Squawk / Bloop / Trumpet on an animal theme), or the chat's name when that is not beside it.
- Click another chat. Press the "chat in #channel" button in its line before typing.
- Type and press Enter, or choose Send.

## Driving it with verify-zoochattr

Preconditions:

- Desktop window, both channels joined ([add-channel.md](./add-channel.md)).
- Sending requires the mock login. If login is not completed, stop at the login prompt and follow [twitch-login.md](./twitch-login.md). Do not skip the confirm-channel step to make send easier; the default setting is on.

- **Logged out.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid login-prompt`. There is no textbox "Message #geckotown". Now log in.
- **Confirm the channel.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+1`. The first chat's line has the button "chat in #geckotown". Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock`. The message box takes its place.
- **Type.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "hello from the zoo"` and screenshot `--out composer/typed.png`. The box has the whole line beside the name, with the smiley and Send at its end.
- **Send.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. The log has your line at once: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "hello from the zoo"`. It is grey and has a spinner until the mock confirms it, in less than a second. Screenshot `--out composer/sent.png`: the spinner is gone, and that proves the send.
- **Recall.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key ArrowUp`. The box contains `hello from the zoo` again and has not sent a second copy. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key ArrowDown` empties it.
- **Action.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value "/me waves"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --label "Message #geckotown" --key Enter`. The log shows `GeckoTester waves` without a colon.
- **Narrow chats.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-6`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Control+2`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid channel-switch-unlock` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #lizardlounge" --value "a gecko on a warm rock says hello to everyone here"`. The box also covers the line of the chat beside it. Screenshot `--out composer/narrow.png`. Then empty the box and go back: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #lizardlounge" --value ""`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-4`.

## Gotchas

- Confirm-channel hides the textbox. Filling "Message #geckotown" before the unlock click fails with zero matches. That failure is the feature working.
- Send is disabled while the box is empty or the write connection is down. An empty box then says "Connecting your account to Twitch chat…". The dot on the gear stands for the read connection only. In narrow chats Send shows only once there is text, and the smiley only while the caret is in the box.
- Git Bash turns `/me` into a Windows path. Put `MSYS_NO_PATHCONV=1` in front of that command, or use PowerShell.
- `/me` is still a send. Watch the log for the line, not only an empty box.
- The line that comes up first is the app's own copy, so its text alone proves no send. A line that nobody confirms says "Not sent" after about ten seconds. The mock turns down a message that contains `fail-me`. That is a test hook; do not type it to prove send.
- A channel's rules (emote-only, followers-only, subs-only, slow) show beside the text in the box, and as icons beside the names of the other chats. The mock's ROOMSTATE is all off, so none of them shows. That is not a bug on this mock.
