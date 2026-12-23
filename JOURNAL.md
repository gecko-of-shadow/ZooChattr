# Development journal

What was done on ZooChattr, when, and why. Newest first. The [changelog](CHANGELOG.md) lists what changed for users in each version; this file keeps the reasons, the wrong turns and what is still open.

Dates are commit dates. A GitHub release can carry the next day's date, because GitHub shows UTC. Add a new entry at the top when a piece of work is finished.

## 2026-12-23: things that failed without a word

A full audit of the app found nothing critical. Five of its findings had something in common: something went wrong and the app said nothing. They are fixed in [#35](https://github.com/gecko-of-shadow/ZooChattr/pull/35), which isn't merged or released yet.

- **What changed.** A connection that Twitch never welcomes is tried again. Quit in the tray works while the page is frozen. Chat that can't be saved is reported once. Leaving a channel ends its speech. A maximized window stays maximized after it was minimized.
- **Decision: quit without asking when the page can't ask.** Quit was chosen on purpose, and a frozen page can't show the question. After 4 seconds without an answer the app quits.
- **The review found a worse bug than some of the fixes cured.** The first version held a lock while it asked the window something, and closing the window at that moment could have hung the whole app. Lesson: never ask the window anything while holding a lock that the window's own thread also takes.
- **Retry now could make things worse.** It left the silent socket open, and a browser opens one socket at a time to a server, so the next one waited for minutes.
- **Tried in the real app:** Quit with a working page and a frozen one, and maximize, minimize and restart. **Not tried:** a real hotel login page, a full drive, and real Google speech.

## 2026-12-23: Windows' own spell checker, and quieter tests

Merged but not released.

- **Spell check** uses the checker built into Windows, knows chat words, and shows its fixes above the message box ([#33](https://github.com/gecko-of-shadow/ZooChattr/pull/33)).
- **The updater** no longer names its temporary folder after the second, so two updates side by side can't share one ([#32](https://github.com/gecko-of-shadow/ZooChattr/pull/32)).
- **The updater's tests** opened terminal windows on the desktop of whoever ran them. They now use a stand-in program without a window ([#34](https://github.com/gecko-of-shadow/ZooChattr/pull/34)).

## 2026-12-22: the ranked bug list, released as 0.7.14

Everything the review had left on its list, and the faults found while checking 0.7.13, went out together ([#30](https://github.com/gecko-of-shadow/ZooChattr/pull/30), [#31](https://github.com/gecko-of-shadow/ZooChattr/pull/31)). Each group was fixed in its own copy, each fix with a test that failed first where a test was possible, and reviewed by someone who hadn't written it.

- **Mentions in the tray** are counted because the Rust side now tells the page when its window is out of sight.
- **Dropouts.** Chat missed while the connection was down is filled in after the reconnect. With real busy chat and the connection cut on purpose, 0.7.13 missed 163 of 422 lines. The fixed version missed none in three runs and one in a fourth, for a reason not found.
- **Decision: a monthly limit for text to speech,** 1,000,000 characters unless changed, which is Google's free amount. At the limit it turns itself off.
- **Checks.** The mock run in a real browser is now part of every pull request, and a release runs the Rust tests before it publishes.
- **Two update trials failed before the release.** They ran side by side and shared one temp folder, which the updater names after the second. One copy ended up with half an exe. Alone, both passed. One PC normally runs one copy, so the release went out, and the fix is in [#32](https://github.com/gecko-of-shadow/ZooChattr/pull/32).
- **Lesson:** several findings only appeared once the separate fixes were put together. Review the combination too, not only the parts.
- **Still open:** real Google speech and its bill, real Twitch moderation, a real outage of Twitch's login, and a monitor that is really unplugged.

## 2026-12-22: 0.7.13 published

The four long-run fixes are out ([#29](https://github.com/gecko-of-shadow/ZooChattr/pull/29)). The app that GitHub built was tried on a Windows 11 PC before and after the release, in copies kept apart from the installed one.

- **Updating works on real Windows.** A 0.7.12 test copy found the published release on GitHub, installed it byte for byte, and kept its settings and saved chat. From a folder with an accented letter, or one named like `ZooChattr(1)`, 0.7.12 closes and doesn't come back. The release page says how to get past that once.
- **The login held** for two simulated weeks with 84 renewals, against a stand-in for Twitch. 0.7.12 lost it in the same test.
- **Seen once, cause unknown.** Right after one update the page froze for about four minutes, then went on by itself. 42 more starts didn't show it. The part that hung was WebView2's own browser process.
- **The page can't tell when it's hidden.** With the window in the tray or minimized, WebView2 still reports the page as visible, so code that waits for `visibilitychange` never runs. The Rust side has to say it.
- **Known when it went out:** a second look at the changes found three rare bugs that are new in 0.7.13. A PC clock set more than two days ahead deletes saved chat, a Twitch name change can show your own messages twice, and an update fails when another program started the app by a path that begins with `\\?\`. None was worth holding back the login fix. They come first in the next version.
- **Still open:** a real login kept for weeks, and memory over several days.

## 2026-12-22: fresh review, 0.7.12 published, four long-run bugs fixed

A full review of `main` found that the most serious bugs share one cause: the app was tested for minutes, but a tray app runs for days. The review reproduced its main findings by running the project's own code, on Linux rather than Windows.

- **0.7.12 published.** The version had been merged on December 14, but nobody had pushed the tag, so users still got 0.7.11. A merged version is not a release until the tag is pushed.
- **Four fixes merged for 0.7.13** ([#27](https://github.com/gecko-of-shadow/ZooChattr/pull/27), released later that day):
  - Updating failed when the app sat in a folder with an accented letter, `&` or `^` in its path. The update script had the path written into it, and Windows reads such a script in an old character set. The script now holds no paths.
  - The update check ran on the window's own thread with no time limit, so a silent server could freeze the window. It now runs beside the window and gives up after 20 seconds.
  - Memory and saved chat logs grew until restart. The app now forgets lines that have left the list and trims the logs every 6 hours.
  - A Twitch refresh token works only once, and the hourly login check could throw the new one away. The renewed login is now saved the moment Twitch issues it.
- **Known limit:** the old version does the installing. Anyone in a folder with an accented letter, `&` or `^` has to download 0.7.13 by hand once.
- **Not checked yet on Windows:** a real update from one release to the next, a login kept for weeks, and memory over a long run.

## 2026-12-14: missed chat fills in without a token

Chat said while the app was closed stayed missing. The release had the history server's address built in, but with no read token saved the app skipped the request and said nothing.

- When the history server can't be asked, the app now uses the public recent-messages service (24 hours, up to 800 lines per channel). A history server of your own still comes first. There is a switch in Settings ([#25](https://github.com/gecko-of-shadow/ZooChattr/pull/25)).
- 0.7.11 went out, and 0.7.12 was prepared ([#26](https://github.com/gecko-of-shadow/ZooChattr/pull/26)).
- **Lesson:** a feature that skips its work should say so somewhere.

## 2026-12-09: a softer look, and an outside audit

- **Design.** The first passes on Settings, the chat view and the shared styles looked too much like the old version, so all three were redone more boldly ([#17](https://github.com/gecko-of-shadow/ZooChattr/pull/17), [#18](https://github.com/gecko-of-shadow/ZooChattr/pull/18), [#19](https://github.com/gecko-of-shadow/ZooChattr/pull/19)).
- **Decision: no drawn shadows and no blur.** They cost graphics and processor time in an app that is always open. Depth comes from borders, tints and rounded corners.
- **Audit.** An outside audit was checked claim by claim, and only the items that held up on `main` were fixed ([#24](https://github.com/gecko-of-shadow/ZooChattr/pull/24)). The connection now refuses a chat line that contains a line break, the privacy scan no longer fails a pull request for removing a private string, and the checks run the Rust tests on Windows and the logger tests.

## 2026-12-08: text to speech, and two quick repairs

- Text to speech with Google's Chirp 3 HD voices was ported from Curlytail, the Android sister app, and released as 0.7.8 ([#16](https://github.com/gecko-of-shadow/ZooChattr/pull/16)). The Google key stays in Windows Credential Manager and never reaches the web page.
- Saving a key failed at once, because the new commands were missing from Tauri's permission lists. 0.7.9 fixed only the separate Settings window; 0.7.10 fixed the main window, the one people use ([#20](https://github.com/gecko-of-shadow/ZooChattr/pull/20), [#22](https://github.com/gecko-of-shadow/ZooChattr/pull/22)).
- **Lesson:** unit tests and a browser mock can't see Tauri's permissions. A test now compares every command the app calls with the permission files. A new feature should still be tried once in the real app before tagging.

## 2026-11-18: slow emote servers

0.7.7 waits longer for a slow emote server, tries failed pictures and lists again, and makes room when the stored emote lists fill up.

## 2026-11-15 and 16: the cut-off last line

The newest chat line could be cut off at the bottom of a pane, after two earlier fixes for similar cases. The browser guesses the height of rows it hasn't drawn yet, and the guess was wrong for tall rows. 0.7.6 always lays out the newest 12 rows at their real height. The README and changelog were brought up to date the next day.

## 2026-11-09: steadier tests

0.7.5 has no new features. The mock Twitch server can pause its random chatter, which stopped the mention-sound test from failing at random. Unit tests run about twice as fast.

## 2026-11-04 and 05: never lose the user's data

A set of fixes with one theme, released as 0.7.4 ([#11](https://github.com/gecko-of-shadow/ZooChattr/pull/11), [#12](https://github.com/gecko-of-shadow/ZooChattr/pull/12)):

- A settings file that can't be read is moved aside, not overwritten.
- Restoring a backup no longer deletes saved chat.
- An update keeps the old program until the new one has run for 30 seconds, and puts it back if the new one fails at once.
- A message with an impossible time can't blank the window.
- A spelling fix can change only the draft it was opened on.

## 2026-10-28: one bar at the bottom

- The top bar was removed. Each pane picks its own channel from a picker inside the pane ([#9](https://github.com/gecko-of-shadow/ZooChattr/pull/9)). This leaves more room for chat, and you change channels where you are looking. Released as 0.7.0, with small layout fixes in 0.7.1 and 0.7.2.
- 0.7.3 made the picker open at once with 500 followed channels ([#10](https://github.com/gecko-of-shadow/ZooChattr/pull/10)).
- Pull requests now get automatic frontend and privacy checks ([#6](https://github.com/gecko-of-shadow/ZooChattr/pull/6), [#8](https://github.com/gecko-of-shadow/ZooChattr/pull/8)).

## 2026-10-26 and 27: the redesign (0.6.0)

- 13 themes, a view switch for 1 to 9 chats, one shared message box, a new emote panel, and Settings inside the main window.
- The updater installs only a release from this repository whose SHA-256 fingerprint matches.
- Speed was measured with nine busy chats before and after the redesign.

## 2026-10-21: a chat logger

The app can't record chat while it is closed. A small recorder on Cloudflare's free plan (`logger/`) keeps chat for chosen channels, and the app fills the gap from it at startup. The Windows spell checker was also started here ([#5](https://github.com/gecko-of-shadow/ZooChattr/pull/5)); it is still open.

## 2026-10-17: 0.5.0

Offline spell check, a quick channel switcher (Ctrl+K), dragging panes to swap them, and up to nine chats. Publishing a version no longer deletes older GitHub releases, which it had done for a few days.

## 2026-10-12 and 13: the 0.4 series

Many small releases in two days: the updater, Start with Windows, about 48 hours of saved chat, a confirm step after switching channels, a mention sound, replies, and a lot of speed work. Saved chat is now added to the log every 30 seconds; before, a busy channel rewrote its whole log about every 2 seconds.

## 2026-10-10 and 11: the start

The project began as "ChatDeck" and was renamed ZooChattr within a day. The first version had the Twitch chat connection, emotes, a mock Twitch server and end-to-end tests. The grid, animal themes and close-to-tray followed in 0.2.0, and the emote picker and Tab completion in 0.3.0.

## Still open

As of 2026-12-22:

- Release 0.7.13 with the four fixes above.
- Mentions are not counted for chats on the grid while the window is hidden in the tray.
- A "Not sent" error stays out of sight while you are scrolled up.
- Chat missed during a short connection drop is not filled in.
- Text to speech can still read a message a moderator has removed, and it has no spending limit.
- Decide whether to finish the Windows spell checker ([#5](https://github.com/gecko-of-shadow/ZooChattr/pull/5)).
- Decide whether to keep the separate chat logger, now that recent-messages covers the same 24 hours.
