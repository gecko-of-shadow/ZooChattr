---
name: verify-zoochattr
description: "Drive ZooChattr, the Tauri 2 desktop Twitch chat window, the way a user does: launch it, check one feature, and save screenshots and logs. Use when proving a ZooChattr UI change, checking a feature after a patch, or when asked to verify the desktop app."
---

# Verify ZooChattr

ZooChattr is a Windows desktop app (Tauri 2 webview + React). The user touches one main window without a Windows title bar. The chats go up to the window's edges. The line under them holds the chats' names, the message box, the view switch and the gear. That look is the same at every window size; a narrow window only puts the chats into fewer columns. Settings opens inside that same window. There is no router. A second surface, `npm run dev`, is the same React UI in a browser and does not write `settings.json`. The Cloudflare worker in `logger/` is a separate app; this skill only drives the History server fields inside ZooChattr.

The harness is `verify.mjs` in this folder. It is executable. From the repo root:

```bash
node .claude/skills/verify-zoochattr/scripts/verify.mjs launch
node .claude/skills/verify-zoochattr/scripts/verify.mjs doctor
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid pane-empty-0
node .claude/skills/verify-zoochattr/scripts/verify.mjs cleanup
```

On PowerShell the same `node` lines work. Git Bash turns a value that starts with `/` into a Windows path: put `MSYS_NO_PATHCONV=1` in front of such a command. Do not start a second instance while one is running.

Read [FEATURE-MAP.md](FEATURE-MAP.md) before picking a feature, then follow that feature's file under [features/](features/README.md).

## Launch

Default surface is the real desktop window (`VERIFY_SURFACE=desktop`). It starts from an empty data directory.

On Windows the window opens on a desktop of its own that is never shown. Nothing comes up on the owner's screen, and their mouse and keyboard stay theirs. It is still the real window, and screenshots work as usual. `launch --visible` opens it on their screen: use that only when the owner asks to see it. Do not start the app another way, such as `npm run tauri:mock`, because that opens a window on their screen too.

Preconditions on either OS:

- Repo root, dependencies installed (`npm ci`), and the Rust toolchain that Tauri needs.
- A debug shell in `src-tauri/target/debug/zoochattr` (`.exe` on Windows), compiled by `tauri dev` with the dev URL `http://127.0.0.1:17420`. Do not make it with `cargo build` or `npm run build:portable`: a release binary loads embedded files and will not attach to the mock dev server. `launch` compiles it. On Windows that covers changed Rust code too. On Linux it happens only when the binary is missing. The first time takes minutes: run `launch` in the background, or allow it 10 minutes. If it was cut off, run `cleanup` and then `launch` again.
- On Windows the compile stops when the path to the repo is longer than about 100 characters (`LNK1104: cannot open file`). Then set `CARGO_TARGET_DIR` to a short folder, such as `%TEMP%\zoochattr-target`, in every shell that runs `launch`. The debug shell lands there instead.
- Ports `17420`, `17422`, `17423` free. Linux also needs `4444` and `4445`. Windows also needs `9222`. If one is taken, launch fails and does not kill the occupant.
- Leave any ZooChattr the owner already has running. Do not quit it. `launch` sets `ZOOCHATTR_VERIFY=1`, which does not take the production single-instance key (`com.geckoofshadow.zoochattr` / the Windows mutex `{bundle-id}-sim`). On Linux a verify copy uses D-Bus name `com.geckoofshadow.zoochattr.verify`. On Windows this plugin cannot rename that mutex, so verify mode does not load the plugin and never focuses the owner's window. The verify window title is `ZooChattr verify`. Doctor lists any other `zoochattr` / `ZooChattr.exe` and does not signal it.

What launch starts, in order:

1. `node scripts/mock-twitch.mjs` — IRC `ws://127.0.0.1:17422`, HTTP `http://127.0.0.1:17423`. This is the production boundary stand-in from `docs/DEVELOPMENT.md` (`.env.mock`): Twitch IRC, device login, Helix, 7TV, BTTV, FFZ, and the history-server read API. GitHub update checks are not mocked. `ZOOCHATTR_VERIFY=1` skips them, so this launch does not call `api.github.com`.
2. Vite in mock mode.
3. The Tauri window, with `ZOOCHATTR_VERIFY=1` and `ZOOCHATTR_DATA_DIR` set to a new empty directory under the OS temp dir (`%TEMP%\zoochattr-verify\<runId>\data` on Windows, `/tmp/zoochattr-verify/<runId>/data` on Linux). Inherited `TWITCH_CLIENT_ID`, `VITE_TWITCH_*`, `VITE_7TV*`, `VITE_BTTV*`, `VITE_FFZ*`, and `VITE_HISTORY*` are removed and replaced with the mock values from `.env.mock`. `VITE_HISTORY_SERVER` is not set.

Windows desktop:

- The Tauri CLI with `src-tauri/tauri.mock.conf.json`, as `npm run tauri:mock` runs it, but with `--no-watch`: changed Rust code needs a new launch. It starts Vite on port 17420 and opens the WebView2 window.
- `scripts/hidden-desktop.ps1` puts all of that on the hidden desktop (with `--visible`, on the owner's) and ends it together with the harness, even if the harness crashes. A hidden run that gets no command for two hours ends itself. That desktop has no taskbar, so there is no tray icon.
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 --mute-audio`.
- Playwright attaches with `connectOverCDP` to that WebView2 page. Do not also open Chrome.

Linux desktop:

- Vite mock mode on `http://127.0.0.1:17420` (the `devUrl` in `src-tauri/tauri.conf.json`).
- `tauri-driver` (`tauri-driver` 2.x on `PATH`, or `TAURI_DRIVER` pointing at it) proxying to `WebKitWebDriver`.
- The harness sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` (a blank window without it, per `docs/DEVELOPMENT.md`) and `GDK_BACKEND=x11` when that variable is unset.
- `DISPLAY` must already point at an X11 server.

Ready means the window is usable, not merely that a port answers. Launch returns JSON with `"ready": true` only after the page shows empty panes, each with the button **Pick a channel**, and no chat. An empty app has no heading. The panes are rendered only after settings have loaded (`BootScreen` shows "Loading your chats…" before that). Launch then saves `launch-page.png` in the evidence directory. On Linux it also requires an on-screen window titled `ZooChattr` wider than 400px and saves `launch-window.png`. `settings.json` is not created yet; the shell may write `window.json` and a `webview/` cache. That is normal.

`VERIFY_SURFACE=browser` is a labeled stand-in: headless Chrome on `http://127.0.0.1:17440` (`npm run dev:mock`'s port) against the same mock. Doctor reports `"drive": "browser-stand-in"`. It does not open the Tauri window, does not write `settings.json`, and stores preferences in that Chrome profile's `localStorage` key `zoochattr.settings`. Use it only when the desktop shell cannot start, and say so in the result. A stand-in pass does not prove tray, single-instance, the credential store, or `settings.json`.

Mock login is not a real Twitch login. The device code is always `GECKO123`, it auto-approves after two polls, and the user is `GeckoTester`. The line `welcome to #geckotown, grab a warm rock` exists only in `scripts/mock-twitch.mjs`. If that line never appears, you are not on the mock. After it, the mock keeps sending a line to each open channel every few seconds, so unread counts, "New since you left" and, after the login, mentions come up by themselves.

### What the harness keeps inside a run

On Windows and on the stand-in:

- **Sound.** The app starts muted.
- **Links.** A page that the app opens (the login page, "Open on twitch.tv") does not come up in the owner's browser. `launch.txt` gets a line `link not opened` with its address.
- **Missed chat.** "Fill in from recent-messages" is on by default and asks a public service. A made-up name can be a real channel there, so the harness answers "no lines" itself.
- **Downloads.** "Back up" saves its file in `downloads/` in the evidence directory, not in the owner's Downloads folder.
- **Login.** Windows keeps the mock login in Credential Manager, outside the data directory. `launch` and `cleanup` delete the entries that end in `ZooChattr-verify`, and no others.

WebDriver on Linux can hold back none of these. There, turn off the sound of the machine, do not choose links (logging in still opens the mock's own page in the browser), turn off "Fill in from recent-messages" (Settings → Account & history) before you add a channel, and log out before cleanup.

Pictures still come from the internet: Twitch's badges, and its emotes in a chat line, from `static-cdn.jtvnw.net`, and BTTV's emotes from `cdn.betterttv.net`. Their addresses name no channel.

## Doctor

Run this first whenever something looks wrong. It does not click, type, or save settings.

```bash
node .claude/skills/verify-zoochattr/scripts/verify.mjs doctor
```

Exit code 0 and `"worthDriving": true` means: the processes this launch started are alive, mock port 17423 accepts connections, the dev server returns a status below 500, the page can be read, and (Linux desktop) the ZooChattr window is on screen. It rewrites `doctor.json` in the evidence directory. `panes` says what the page shows: `empty` counts the panes with "Pick a channel", and `chats` names the open chats. `"onScreen": false` is normal on Windows: the window is on the hidden desktop. `"settingsJson": false` is expected before the first preference change. `"standIn": true` means do not claim the desktop shell was checked.

If `worthDriving` is false, stop: `problems` says what is wrong. Do not point the recipe at a different app to make it pass.

## Drive

Commands go to the webview that launch attached (WebKitWebDriver on Linux, WebView2 CDP on Windows, Playwright on the stand-in). Targets are ARIA names, labels, ids, and `data-*` attributes from this repo. One match is required; two matches is a failure, unless `--nth` says which one.

```bash
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 1180 --height 760
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid pane-empty-0
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser fill --testid channel-picker-search --value geckotown
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser press --testid channel-picker-search --key Enter
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --text "grab a warm rock" --timeout 20000
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role button --name "Reply to TokayTom" --nth 1
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid grid-header-geckotown --button right
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser key --key Escape
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --role radiogroup --name "View: how many chats"
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-1
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid settings-gear
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --role button --name "Close settings"
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser screenshot --out add-channel/result.png
node .claude/skills/verify-zoochattr/scripts/verify.mjs browser snapshot --out add-channel/result.aria.txt
node .claude/skills/verify-zoochattr/scripts/verify.mjs side-effect
```

- `--name` matches the accessible name as a substring so a switch labeled "Read only" still matches when its hint is part of the name. `--exact` asks for the whole name. `--label` is exact (`aria-label` or the `<label>`).
- `--nth 1` takes the first of several matches, `--nth -1` the last.
- `--timeout` is milliseconds.
- `click` and `hover` move the pointer to the target first, as a person does. There is no drag and no double-click.
- Switches in Settings: use `--role switch --name "<start of the label>"`. Their `pref-…` ids are on a hidden checkbox that takes no click. Text boxes in Settings can be found by id.
- There is no `eval` and no command that calls Zustand or Tauri `invoke` for you.
- When the window is on screen (`--visible`, or Linux), a person's mouse that moves over it takes the pointer away from the page. If something that shows only while you point at it is gone, run `hover` again.
- A toast lies over the top left of Settings for some seconds. If a click there times out, run it again.

`browser resize` gives the page another size; without numbers it gets the window's own size back. Use it before a recipe, because the page can be smaller than the window: Windows' text size enlarges the page, and a narrow page has fewer columns and folds some buttons away. The recipes are written for 1180 × 760. It works on Windows and on the stand-in. On Linux the window keeps its size.

Stable handles used across the map:

| What the user sees | Handle |
| --- | --- |
| Empty pane | test id `pane-empty-0`, `pane-empty-1`, …; in view 1 `pane-empty-single`. Button `Pick a channel` |
| Channel picker | test id `channel-picker`, its text box `channel-picker-search` |
| A row in the picker | test id `picker-row-<login>`. A new name gets the row `picker-add`; `picker-invalid` says that it can't be a channel |
| A chat's name in its line | test id `grid-header-<login>`; in view 1 `single-header` |
| ⋯ and − beside the name | test ids `pane-pick-0` and `pane-clear-0` (the panes count from 0); in view 1 `single-pick` and `single-clear` |
| A channel's menu | test id `channel-menu`, after a right click on its name or on its row in the picker. While the message box is open in that line, a click on the line's middle lands in the box and opens no menu: move to another chat first (`browser key --key Control+2`) |
| View 1 / 2 / 3 / 4 / 6 / 9 | test id `view-1` … `view-9`, or radio name `4 chats`. In narrow chats only the current number shows: `browser hover` the radiogroup `View: how many chats` first |
| Gear | test id `settings-gear`, button `Settings` |
| Settings panel | test id `settings-panel`, dialog name `Settings` |
| Settings section | button inside navigation `Settings sections` |
| Settings search | label `Search settings`, test id `settings-search` |
| Message box | label `Message #<channel>` |
| Confirm send target | test id `channel-switch-unlock`, button `chat in #<channel>` |
| Log in, beside the focused chat's name | test id `login-prompt`, button `Log in to chat` (`Log in` in narrow chats) |
| Send | button `Send` (or `Squawk` / `Bloop` / `Trumpet` on animal themes) |
| Connection, the dot on the gear | test id `connection-status` (`Connected · anonymous` or `Connected · <login>`) |
| Emote menu | button `Emote menu`, test id `emote-picker-button` |
| Quick switch | dialog `Switch channel`, test id `quick-switch-dialog`; the text box is test id `quick-switch` and label `Channel search` (Ctrl+K) |
| Show the message box, views and gear again | test id `show-chrome`, button `Show UI` |
| The window's own title bar and buttons, at the top edge | test ids `window-strip` and `window-buttons`: `browser hover --testid window-strip` brings them up |

`side-effect` copies `settings.json` from the data directory into the evidence directory. It prints the saved values under `settings` and the names of the chat history files. On the stand-in it copies `localStorage` instead and says so. It refuses to write the copy if the text looks like an access token.

## Evidence

Every run writes to `verification-evidence/<runId>/` in the repo. That directory is gitignored. Cleanup does not delete it.

| File | When |
| --- | --- |
| `launch.txt` | harness log, including pids and links that were not opened |
| `launch-window.png` | Linux only: the real X11 window at ready |
| `launch-page.png` | webview pixels at ready |
| `doctor.json` | last doctor |
| `run.json` | run id, data dir, drive backend |
| `launch-error.txt`, `logs/` | after a failed launch: the reason, and the whole logs of what it started |
| `settings.json` | copy taken by `side-effect` after a real preference change |
| `downloads/` | files that the app saved, such as a backup |
| paths passed to `--out` | screenshots and aria snapshots |

[proof/](proof/) holds one finished run of [features/add-channel.md](features/add-channel.md) on Windows to compare with. Its paths are shortened.

On Linux desktop, `browser screenshot` also writes a sibling `*-window.png` grabbed from the X11 window titled `ZooChattr verify`. The page screenshot and the window grab should show the same screen. A page image with no window grab does not prove the shell was on screen.

`doctor.json` field `network` comes from `githubTouch`. On Linux it lists `remotes` (sockets owned by this run, from `/proc/<pid>/fd` matched to `/proc/net/tcp`) and `remote_count`. `contacted: false` there means none of those sockets were to `api.github.com` or `github.com`. That check is not evidence on Windows: there is no `/proc`, so the harness cannot see which process owns a TCP connection. An empty `remotes` list on Windows would look like a pass even if the process had called GitHub. On Windows `network.evidence` is false and `contacted` is null. Use the verify-mode status text and `verify-guard.txt` (`updates=skipped`) there, not `githubTouch`.

Proof standard:

- Use the controls a user uses. Do not set Zustand, call `invoke`, or hit mock routes such as `POST /__burst`, `/__live`, or `/__history` to force a state the UI did not reach.
- Save a shot of the action (text in the box, dialog open) and a shot of the result.
- Check a side effect outside the webview. For the desktop app that is `settings.json` in `ZOOCHATTR_DATA_DIR` (`channels`, `skin`, `readOnly`, …). Chat lines land in `chat/<login>.jsonl` in the same directory about 30 seconds after they arrive (`HISTORY_FLUSH_MS`), or when the page hides, not on the same tick as the line.
- The mock is the boundary. Confirm it by the scripted welcome line and by `Connected · anonymous` or `Connected · geckotester`. Do not treat a mock login as Twitch having accepted a real token.
- There is no dry-run flag. `VERIFY_SURFACE=browser` still opens a dev server and talks to the mock; it only skips the Tauri shell.

## Cleanup

```bash
node .claude/skills/verify-zoochattr/scripts/verify.mjs cleanup
```

This asks the daemon started by `launch` to shut down, and the daemon ends everything it started (mock, Vite, the Tauri CLI or `tauri-driver` and WebKitWebDriver, the `zoochattr` binary). If the daemon does not react, cleanup ends it, but only when the command line of that process shows this run's id. The process id alone proves nothing: after a crash, Windows gives it to another program. Cleanup does not signal by process name, and it does not signal a ZooChattr it did not start. It deletes the temp runtime directory only when that path is inside `%TEMP%\zoochattr-verify` or `/tmp/zoochattr-verify` (a child of that directory, not the directory itself and not a sibling such as `zoochattr-verify-evil`). Otherwise it refuses and leaves the path in place. If another program still holds a file in it, cleanup prints a `deleteError` and exits with code 1. Run cleanup again later. Evidence under `verification-evidence/<runId>/` stays. A launch that fails, and a hidden run that ends itself, clean up on their own.

Confirm the evidence directory still exists after cleanup before calling the run done.

## Helpers

The only helper that you call is `.claude/skills/verify-zoochattr/scripts/verify.mjs` (shebang `node`, mode `+x`). Invoke it as shown above. `hidden-desktop.ps1` beside it is for `launch`. `launch` prints JSON with `evidenceDir`, `dataDir`, `drive`, and `daemonPid`. Exit code 1 means the step failed; the reason is on stderr and, for launch, in `verification-evidence/<runId>/launch-error.txt`. The running daemon keeps the code it started with: after a change to `verify.mjs` or to Rust code, run `cleanup` and `launch` again.

## Keeping the map honest

When a feature's controls move, update that feature file and [FEATURE-MAP.md](FEATURE-MAP.md) in the same change. `/maintain-verification-skill` is the loop for that. Do not mark a journey passed by switching to a shorter path.
