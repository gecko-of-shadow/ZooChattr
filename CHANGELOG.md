# Changelog

All notable changes to ZooChattr are listed here, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Dates are the GitHub release date where a release exists, otherwise the date of the version tag (UTC).

## [0.8.1] - 2026-12-27

### Changed

- The new look is there at every window size: each chat's name and the message box are in one line under the chat. Small windows no longer switch to the old look with the names on top.
- Every open chat stays in view. When the window gets narrow, the chats go into fewer columns, the rows fill the window, and the last chat takes the rest of its row. Nothing scrolls, also not with 9 chats.
- While you write in a narrow window, the message box covers the whole line.
- The chat you're in stands out more: a thicker frame and a stronger color in its line.
- Where a chat is too narrow for its − button, its menu has "Clear this pane" (right-click the name). With text to speech on, "Read this chat aloud" is there too.

### Fixed

- The message box no longer jumps between two widths when animation effects are off in Windows. It changes its width once.

## [0.8.0] - 2026-12-27

### Changed

- Much more room for chat. The Windows title bar, the bar at the bottom and the gaps around the chats are gone. The chats get about 10 to 40 % more room: the larger your Windows text, the more.
- One line at the bottom holds everything else. Each chat's name is under its chat, the message box is beside the name of the chat you're in, the view switch is at the left end and the gear with the connection dot at the right end. In narrow chats the view switch shows only the current number: point at it for the others.
- While you write, the message box takes the whole line of its chat, and in narrow chats the line beside it too. The chats don't move when it opens or closes; only a reply adds a line, over its own chat. In narrow chats the emote button shows while you're in the box and Send once there's text. Send leaves the caret in the box.
- The window's title bar comes up when you point at the top edge: drag there to move the window, double-click to maximize it, or use its buttons.
- Small windows keep the names on top, now beside the window's buttons, and the bar at the bottom. There the free part of the top chats' names moves the window, and the top right chat's − and ⋯ come up when you point at its picture or the start of its name.
- Drag a chat's picture to swap two chats, and double-click it to open that chat alone.
- Emote-only, followers, subscribers and slow mode show inside the message box's line and no longer add a row. Narrow chats show short viewer counts, such as 40.3K.
- The Reply arrow is at the end of a message's last line.
- Settings has its way back (←) on the left.

### Fixed

- Clicking a name in another chat works at the first click. The chat used to move up under the pointer.
- The caret is in the message box after you click a name or Reply in a chat you haven't confirmed yet.
- No more scroll bar beside chats that already fit.
- When the page inside the window crashes, it comes back by itself. It used to leave Edge's error page there.
- Dragging a chat to another place no longer selects chat text.
- The emote menu fits in a small window: its search box no longer sticks out at the top.
- The chosen number of the view switch shows when the keyboard is on it.
- When you leave a chat and come back while the message box is hidden (Read only or Ctrl+Shift+H), the chat asks for "chat in #channel" again. It used to stay open for typing.
- Enter held down on "chat in #channel" no longer sends the text that was waiting there.
- The red line under a misspelled word no longer disappears with very large chat text.
- In a narrow window with fewer columns, the first chats no longer end below the window's edge.

## [0.7.15] - 2026-12-27

### Added

- Fixes for the misspelled word you just typed appear above the message box, up to three. Click one or press Alt+1, Alt+2 or Alt+3. Nothing changes until you pick, and Backspace right after a pick puts your word back.

### Changed

- Spell check uses Windows' own spell checker, offline. ZooChattr only asks it to check and suggest: it never adds words to the Windows dictionary and never corrects anything by itself.
- Spell check leaves more chat words alone: words that three or more chatters used in the last 48 hours, emotes and chatters of all your channels, channel names, stretched words (noooo) and names in lowercase (chinese). "dont" is still underlined, with "don't" first.
- Busy chats use less processor time, and scrolling up in one is smoother. A new line no longer makes the browser check every other line in the chat.
- Chat kept in memory takes much less room. Each line used to hold on to everything Twitch sent along with it.

### Fixed

- Chat no longer hangs on "Connecting…" when Twitch takes the connection and then never answers. ZooChattr tries again after 20 seconds.
- Quit in the tray menu works while the page is frozen. If ZooChattr can't ask whether you're sure, it quits by itself after a few seconds.
- When chat can't be saved, for example because the drive is full, a message says so, and another one says when it works again.
- Leaving a channel ends its text to speech. Before, lines that were waiting were still sent to Google and read out.
- A maximized window stays maximized at the next start, also after you minimized it.
- Two copies of ZooChattr on one PC that install an update in the same second no longer get in each other's way. One of them could end up with a damaged exe.

## [0.7.14] - 2026-12-23

### Added

- When someone mentions you in a chat that isn't on screen, a small @ count appears in the bottom bar. Click it to open that chat.
- Text to speech has a monthly limit, 1,000,000 characters unless you change it (the amount Google gives for free). At the limit it turns itself off and says why. Settings shows what you used this month, counted from this update on.

### Fixed

- Chat you missed while the connection was down is filled in when ZooChattr reconnects. If that fails, the chat says so.
- Mentions in chats on the grid are counted while ZooChattr is in the tray or minimized, and "New since you left" shows where you stopped reading.
- Sending a message while you're scrolled up takes you back to live chat. If a message isn't sent while you can't see it, a notice says which chat and why.
- Saved chat: a PC clock set far ahead no longer deletes it, chat you cleared stays cleared, leaving a channel keeps its last 30 seconds, and your own messages no longer show twice after a restart.
- Login: chat stays readable when Twitch's login service is down. A slow answer from Twitch, or quitting while the login is being renewed, is much less likely to log you out. A click beside the login box no longer cancels a login that is under way.
- Your own messages no longer show twice after you rename your Twitch account.
- Text to speech no longer reads messages a moderator removed, and sends no chat to Google at volume 0.
- Restoring an older backup no longer resets settings the backup doesn't have, such as your text-to-speech voices.
- If the monitor ZooChattr was on is gone, the window opens on your main monitor. The window also no longer grows a little at every start.
- Settings works in narrow windows, and searching it for "recent-messages" shows that setting instead of an empty page.
- Your dictionary, highlight words and blocked emotes keep up to 5,000 words each. Before, everything past 200 vanished at the next start.
- When Windows blocks the installation of an update, ZooChattr stays open and says so. A power cut right after an update can no longer damage the new version. Both help from the first update after this one.

## [0.7.13] - 2026-12-23

### Fixed

- Installing an update works when ZooChattr sits in a folder whose path has an accented or non-Latin letter, `&` or `^`, or has no spaces but a `(`, `)`, `,`, `;` or `=` (such as `ZooChattr(1)`). Before, Install closed the app and it did not come back. The version you update from does the installing, so from such a folder this fix has to be downloaded by hand once.
- The update check no longer freezes the window when GitHub stops answering. It gives up after 20 seconds, and a download that stands still gives up after 30. The window also keeps working while an update downloads.
- Memory and saved chat no longer grow until you restart. ZooChattr stops remembering every line it ever saved, and lines older than 48 hours are removed from the saved logs every 6 hours instead of only at startup, including the logs of channels you left.
- One damaged line no longer keeps a channel's whole saved chat from loading, and clearing the saved chat tells you when it fails.
- You stay logged in. A Twitch login renewed at a bad moment (during the hourly login check, or just before the connection dropped) was thrown away, which logged you out about once a week.

## [0.7.12] - 2026-12-22

### Fixed

- Chat said while ZooChattr was closed now fills in at startup even with no history server read token saved, from the public recent-messages service. It can be switched off in Settings > Account & history.
- Sent messages can no longer carry line breaks into the IRC connection; line breaks become spaces.
- Any history server on workers.dev is allowed, not only one specific address.

## [0.7.11] - 2026-12-15

### Changed

- Settings: each page opens with an icon, a title and a one-line summary; settings sit in filled cards grouped by topic; the section list has icons.
- Settings: searching with no results shows what you typed and a Clear search button; "no match" no longer pushes a section's count off the edge.
- Settings: the Auto theme picks are labelled Light mode and Dark mode; Per channel shows a clear empty state; arrow keys move between choice buttons.
- Chat view: hanging indent for wrapped messages, a framed focused pane, channel avatars in pane headers and row polish.
- A softer, more modern look across the app with shared visual tokens.

## [0.7.10] - 2026-12-09

### Fixed

- Saving the text-to-speech key from Settings opened inside the main window (the gear) no longer fails with "Command tts_key_check not allowed by ACL". 0.7.9 only fixed the Settings popout window.

## [0.7.9] - 2026-12-08

### Fixed

- Text to speech works: saving the Google key no longer fails with "Command tts_key_check not allowed by ACL", and the main window may now speak. The four text-to-speech commands were missing from the app's command permissions. A test now checks that every command the app calls is permitted.

## [0.7.8] - 2026-12-08

### Added

- Text to speech with Google Cloud Chirp 3 HD voices, ported from Curlytail. Settings → Text to speech takes a Google Cloud API key (kept in Windows Credential Manager, checked with a short test clip when saved), and a speaker button on each chat's header reads that chat aloud. Each chatter gets one of the 30 voices no one else has; you can give chosen chatters their own voice, one at a time or by pasting a list. Emotes, links, !commands, bots and your own messages are skipped by default. A key Google refuses pauses text to speech with plain advice.

## [0.7.7] - 2026-11-18

### Fixed

- Emotes cope better with slow or failing emote servers: a picture that fails to download is tried again, a failed 7TV / BTTV / FFZ list is asked for again after 2 minutes (the wait for a list is 25 seconds, not 12), and remembered emote lists make room when the storage is full.

## [0.7.6] - 2026-11-15

### Fixed

- The newest chat line is no longer cut off at the bottom of a pane (most visible with large text or emote-only lines). The newest 12 rows are now always laid out at their real height.

## [0.7.5] - 2026-11-09

### Changed

- Dependencies updated within their existing version ranges (Tauri API and CLI, Vite, Vitest, Zustand, lucide-react, React 19.3.1). No feature changes.
- The mock Twitch server can pause and resume its random background chatter (`POST /__quiet` and `/__quiet/off`); the end-to-end mention-sound step uses it, so it no longer fails at random.
- Unit tests run about twice as fast (Vitest `isolate: false`).

## [0.7.4] - 2026-11-06

### Fixed

- Settings: a `settings.json` that can't be read is moved aside and reported, instead of being overwritten with an empty channel list on the next click. A settings file without a channel list is also moved aside. A blocked start no longer removes the Startup shortcut.
- Restore and Reset say so when the change can't be saved, instead of showing a plain success message.
- Restoring a backup with Remember chat history off no longer deletes saved chat logs.
- Updates: a failed update can no longer delete `ZooChattr.exe`. The new exe replaces the old one in one step; the old exe is kept as `ZooChattr.exe.bak` and removed only after the new one has run for 30 seconds. If the new exe fails at once, the old one is put back and restarted. A read-only exe no longer blocks updates.
- A message with an out-of-range time can no longer blank the window, live or from saved history. If a pane, the chat view or the message box fails to draw, a short message shows and Settings stays reachable.
- Spell check: the suggestion menu closes on click-away, Esc, send, pane switch or window focus loss, returns focus to the message box, and a fix can only change the draft the menu was opened on.

## [0.7.3] - 2026-10-29

### Fixed

- The channel picker opens instantly with a long follow list (with 500 follows it used to stall, and again when you cleared the search).
- The newest chat line no longer stays half below a pane's bottom edge after an emote picture finishes loading or after the window comes back from behind other windows.

## [0.7.2] - 2026-10-29

### Changed

- The − and ⋯ buttons in a pane header sit together at the pane's edge, with no gap between them.

## [0.7.1] - 2026-10-29

### Changed

- The bottom bar is slimmer and even: the view switch, message box, emote button, Send, connection dot and Settings gear are all the same height, and the message box fills the space between the view switch and the gear.
- No line of text above "chat in #channel" any more. You still confirm before sending to a new channel; the reason is in the button's tooltip.

## [0.7.0] - 2026-10-29

### Changed

- No more top bar: nothing sits above the chats. One bar at the bottom holds the view switch (1 · 2 · 3 · 4 · 6 · 9) on the left, the message box in the middle and the connection dot and Settings gear on the right. On a narrow window the message box gets its own row.
- Each pane picks its own channel. A pane header has two buttons: − empties the pane (it keeps its place, also after a restart) and ⋯ opens a channel picker inside the pane: search, your Twitch follows under Following, channels you added under Added, live dots and unread counts. Arrow keys and Enter work; Esc or Back closes it.
- Channels are added only in the picker: type a name, `#name` or twitch.tv link and pick "Add". Ctrl+K still jumps between open channels.
- The channel menu (Open alone, Emote status, Reload emotes, Open on twitch.tv, Move up/down, Leave) is on right-click of a pane header or a picker row, or the Menu key in the picker.
- Ctrl+Shift+H hides the bottom bar.
- Remember chat history is on by default.

### Fixed

- After dragging a pane header onto another pane, the next click is no longer ignored.

## [0.6.0] - 2026-10-28

### Added

- Chat missed while ZooChattr was closed fills in from the history server. The address comes with the app; the read token is pasted once in Settings → Account & history.

### Changed

- New look. Channel avatars across the top replace the sidebar, with Twitch follows, live dots and viewer counts. A view switch (1 · 2 · 3 · 4 · 6 · 9) sits next to the gear. Panes are flush with a slim header and an underline on the focused pane.
- One shared message box at the bottom for the focused pane, centered with a max width. A new emote panel sits next to Send.
- Settings open in the window, with search and seven sections.
- 13 theme choices: 12 themes plus Auto, which follows Windows live. The saved theme loads before the first paint.
- New teal gecko icon for the taskbar, window, tray and exe. A small connection dot replaces the Wi-Fi icon.
- The pane menu keeps Open alone, Open on twitch.tv and Hide from grid. Emote status is on the channel's right-click menu in the top strip.
- Emotes (7TV, BTTV, FFZ) refresh about once an hour, so new or renamed emotes show without a restart.
- First-run defaults: Start with Windows off, Close to tray on.
- A release build stops if no Twitch Client ID is built in.

### Fixed

- The newest chat message is no longer cut off when a pane gets shorter.
- The same chat line can no longer show up twice.
- The login tab no longer steals focus.
- Updates install only releases from this repository whose SHA-256 fingerprint matches.

## [0.5.0] - 2026-10-17

### Added

- ZooChattr's own spell checker in the message box (Edge's checker stays off). It underlines after you stop typing, skips emotes, names, commands, URLs, digits and short ALL-CAPS words, and offers suggestions, Add to dictionary and Ignore for this session. The dictionary is English (US), stored for offline use. Spell check, the word list and the language are in Settings and in backups.
- Grid and Single switch from the header or Ctrl+G. Single opens the chat that was hovered or last focused, and the grid order is kept. Double-click a box header to focus it. Esc returns to the grid when no menu or completion is open.
- Ctrl+K finds a followed channel. Enter opens it in Single. Alt+Enter, or Put in grid slot, drops it into the active grid box. Ctrl+1 through Ctrl+9 jump to a slot. Ctrl+Tab and Ctrl+Shift+Tab move between chats in Single. Alt+Shift+Left and Alt+Shift+Right move a box. Shortcuts are in the header tooltips and in Settings.
- Drag a box header onto another box to swap them. Drag a sidebar channel onto a box to replace it, or onto empty grid space to add it. In Single, dragging a sidebar channel switches to that chat. The box menu has Swap with. Changes are announced for screen readers.
- The grid picks columns from the window size, with boxes at least 300 by 260 CSS pixels. Narrow windows stack, very narrow windows suggest Single, portrait windows prefer rows, and ultrawide windows keep a box from stretching past about 900 pixels. The grid can hold up to 9 chats; the setting defaults to 4, so older settings files stay valid.
- Mock Twitch can send about 50 messages a second per channel (`POST /__heavy?rate=50` or `MOCK_HEAVY`). `SOAK_MOCK=1` runs the soak against that mock, and Chrome is found automatically on Windows.

### Changed

- The sidebar collapses below about 900 pixels wide.
- Tailwind, the Tailwind Vite plugin, `tw-animate-css` and the shadcn package are devDependencies. They are used while building the CSS, not inside the running app.
- The `Cargo.toml` version matches `package.json`.
- Publishing a version tag no longer deletes older GitHub releases.

### Fixed

- Enter while a Tab completion is open accepts the match and leaves the trailing space; the message is not sent until the next Enter. This covers emote names and @mentions. Clicking a suggestion accepts it the same way.

### Removed

- Move earlier and Move later in a grid box's menu, replaced by drag, Swap with and Alt+Shift+Arrow.
- Unused interface files `badge.tsx`, `select.tsx`, `separator.tsx`, `toggle.tsx`, `toggle-group.tsx` and `tooltip.tsx`.
- The unused `next-themes` dependency.
- `export` on helpers that were only used in their own file (spell ranking data, grid-slot sanitizers, color hashing, history boundary prefix, fuzzy score and similar).

[0.8.1]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.15...v0.8.0
[0.7.15]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.14...v0.7.15
[0.7.14]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.13...v0.7.14
[0.7.13]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.12...v0.7.13
[0.7.12]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.11...v0.7.12
[0.7.11]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.10...v0.7.11
[0.7.10]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.9...v0.7.10
[0.7.9]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.8...v0.7.9
[0.7.8]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.7...v0.7.8
[0.7.7]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.6...v0.7.7
[0.7.6]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/gecko-of-shadow/ZooChattr/compare/v0.4.22...v0.5.0
