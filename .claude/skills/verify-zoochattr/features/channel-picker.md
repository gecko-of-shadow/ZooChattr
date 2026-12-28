# Channel picker

The channel picker is the one place to find, open and leave channels. It takes the place of a pane; when the panes are small it opens over all the chats. "Following" lists the channels you follow on Twitch. They are not joined until you pick them. "Added" lists the other channels in the app. A green dot means live. A number counts unread lines, and an `@` before it means mentions. A right-click opens the channel's menu.

## Sub-features

- `picker-open` opens it in a pane that already has a chat.
- `picker-swap` picks a channel that is already on screen: the two chats change places.
- `picker-clear` empties a pane and keeps the channel in the app.
- `picker-menu` right-click (or the Menu key) offers Open alone, Emote status, Reload emotes, Open on twitch.tv and Leave. A row under "Added" also has Move up and Move down. A followed channel that is not open has only Open alone and Open on twitch.tv. On a chat's name there is Clear this pane, which does what − does.
- `picker-follows` lists followed channels after login, labeled as chat not open.

## How to get to it (user POV)

- Choose ⋯ beside a chat's name, or "Pick a channel" in an empty pane.
- Choose a row, or move with the arrow keys and press Enter.
- Choose − beside a chat's name to empty its pane.
- Right-click a row or a chat's name. In the picker, the Menu key and Shift+F10 do the same.

## Driving it with verify-zoochattr

Preconditions:

- Both channels are joined ([add-channel.md](./add-channel.md)). Doctor still says desktop. Stay logged out until **Follows**: the mock login follows both channels, and then they are under "Following" and have no Move items.
- Live dots and follows need a logged-in session. Do not call the mock's `/__live` route; the mock already marks `geckotown` live, but ZooChattr only reads that after login.

- **Open it.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-pick-0`. Both channels are under "Added". Screenshot `--out picker/open.png`.
- **Swap.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid picker-row-lizardlounge`. The two chats change places. `side-effect` shows `gridChannels` with `lizardlounge` first.
- **Empty a pane.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-clear-0`. The pane says "Pick a channel" again. `side-effect` shows `gridChannels` as `["", "geckotown"]` and `channels` still containing `lizardlounge`.
- **Unread.** Wait some seconds, then run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-0` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role option --name "unread"`. The row's name is `#lizardlounge` with the number of unread lines.
- **Keyboard.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key ArrowDown` until `lizardlounge` is marked: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser snapshot --out picker/marked.aria.txt` shows that row as `[selected]`. Then run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Shift+F10` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role menuitem --name "Open on twitch.tv"`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape` closes the menu only.
- **Bring it back.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid picker-row-lizardlounge`. The chat returns to the first pane.
- **Order.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-pick-0`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid picker-row-geckotown --button right` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role menuitem --name "Move down"`. `side-effect` shows `geckotown` after `lizardlounge` in `channels`. Close the picker with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape`.
- **Menu on the name.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid grid-header-lizardlounge --button right` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid channel-menu`. `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --role menuitem --name "Clear this pane"` finds the item that a row in the picker doesn't have. Choosing "Open on twitch.tv" opens no browser during a run: the address is in `launch.txt`.
- **Leave.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role menuitem --name "Leave #lizardlounge"`. It does not ask. The pane is empty and `channels` has only `geckotown`.
- **Follows.** Complete [twitch-login.md](./twitch-login.md), then run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-0` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid picker-row-chameleoncafe`. The row's name says `chat not open`. The row `picker-row-geckotown` says `live` and how many are watching. `side-effect` must not list `chameleoncafe` in `channels`. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid picker-row-chameleoncafe`: the chat opens, and now `channels` lists it.

## Gotchas

- `pane-pick-…` and `pane-clear-…` count the panes from 0. In view 1 they are `single-pick` and `single-clear`.
- In a very narrow chat (under 240 px) − is not there. Its menu has "Clear this pane".
- "Leave" is final: the channel is gone from `channels`. − only empties the pane.
- "Following" says "Log in to see the channels you follow." while you are logged out. With a saved login from before ZooChattr asked for `user:read:follows` it says "Sign in again to see follows." (`data-testid=follows-login`). The mock's logins include that scope.
