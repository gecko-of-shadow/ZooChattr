# Emote menu

The smiley button next to Send opens a grid of emotes. Tabs are Favourites, Recent, Channel, Global, BTTV, and 7TV. A search box filters them. Right-click an emote to favourite it. The footer names the emote under the pointer.

## Sub-features

- `picker-open` opens from the smiley button.
- `picker-search` filters by the emote name.
- `picker-tabs` switches group.
- `picker-favourite` stores the emote as a favourite in settings.

## How to get to it (user POV)

- Log in, focus a joined channel, and unlock the message box if it asks you to confirm the channel.
- Choose the smiley button ("Emote menu") beside Send.
- Type in "Search emotes", or choose a tab.
- Right-click an emote to favourite it. Click an emote to insert it in the box.

## Driving it with verify-zoochattr

Preconditions:

- Desktop window, `geckotown` joined, mock login done ([twitch-login.md](./twitch-login.md)), message box visible for `#geckotown` ([composer.md](./composer.md)).
- The mock serves small 7TV, BTTV, and FFZ sets, including `Kappa` and `geckoWave`. Their pictures come from the mock too, except BTTV's: the app always asks `cdn.betterttv.net` for those, which doesn't know the mock's emotes.

- **Open.** Put the caret in the box first, because narrow chats show the smiley only then: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --label "Message #geckotown"`. Then run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid emote-picker-button` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid emote-picker`. Screenshot `--out emotes/menu.png`.
- **Search.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Search emotes" --value Kappa` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --attr data-emote-tile=Kappa`.
- **Insert.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --attr data-emote-tile=Kappa`. The menu closes. The message box contains `Kappa` and the line has not been sent (the log does not gain a new `Kappa` line from you). Screenshot `--out emotes/inserted.png`.
- **Favourite.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid emote-picker-button`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Search emotes" --value Kappa` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --attr data-emote-tile=Kappa --button right`. The menu stays open, and `side-effect` shows `favoriteEmotes` with one `provider:id` entry. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Search emotes" --value ""`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role tab --name "Favourites"` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --attr data-emote-tile=Kappa`: the tab lists it. Close with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape` and empty the box with `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --label "Message #geckotown" --value ""`.

## Gotchas

- The smiley button is absent while logged out, in read only, or when the emote menu is switched off. In narrow chats it is hidden while the caret isn't in the message box.
- "Emote menu" is also a settings row. If two matches are reported, Settings is open. Close it and use `--testid emote-picker-button`.
- Right-click favourites. A left click inserts the name instead.
- The menu opens on the tab that you used last. The first time that is Recent, which is empty until you use an emote: choose another tab. The sets load in the background; do not call the emote APIs yourself. If a provider failed, a warning shows beside the chat's name and [emote-settings.md](./emote-settings.md) lists it under Emote problems.
