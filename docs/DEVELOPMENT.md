# Development

Build, test and release ZooChattr, and how it works inside. For using the app, see the [front page](../README.md) and the [guide](GUIDE.md).

## Build from source

### Prerequisites

- [Node.js](https://nodejs.org/) 20+ (the release workflow uses 22).
- [Rust](https://rustup.rs/) (stable).
- On Windows: the "Desktop development with C++" workload from Visual Studio Build Tools. WebView2 is already part of Windows 11. See [Tauri's prerequisites](https://tauri.app/start/prerequisites/) for other platforms.

### Run in development

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm run tauri dev
```

The desktop window opens with hot reload. `npm run dev` runs only the UI in a browser at http://127.0.0.1:17420. That's handy for styling, but logins aren't saved between browser sessions.

### Set up Twitch login (Client ID)

Reading chat works with no setup (anonymous, read-only). Sending needs a Twitch Client ID:

1. Open the [Twitch Developer Console](https://dev.twitch.tv/console/apps/create) and register an application.
2. **Name:** anything unique, e.g. `ZooChattr (yourname)`.
3. **OAuth Redirect URLs:** `http://localhost`. ZooChattr uses Twitch's device-code login and never redirects, but the form requires a URL.
4. **Category:** Chat Bot (or Application Integration).
5. **Client Type:** **Public**. Public clients can use device login and refresh tokens without a client secret, which a desktop app can't keep secret anyway.
6. Copy the **Client ID** into `.env`:

   ```bash
   TWITCH_CLIENT_ID=your_client_id_here
   ```

   It's baked into the build, so people who get your `.exe` can log in without any setup. You can also paste a Client ID at runtime in **Settings → Account & history**, which overrides the built-in one.

### Build the portable .exe

On Windows, from the repo root:

```bash
npm install
npm run build:portable
```

That runs `tauri build --no-bundle` (a release build with the UI embedded in the binary, no installer) and then collects the result:

```
release/
  ZooChattr-portable/
    ZooChattr.exe      ← the whole app (about 5 MB)
    README.txt
  ZooChattr-portable-<version>.zip
```

### Cross-compiling from Linux or macOS (experimental)

Tauri can build the Windows exe without Windows using [cargo-xwin](https://github.com/rust-cross/cargo-xwin). It produces the same portable `ZooChattr.exe`, but test it on a Windows machine before sharing it.

```bash
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
# Debian/Ubuntu: sudo apt install clang lld llvm   (needs llvm-rc and lld-link)
npm run build:windows-cross
```

### Publishing a release

Pushing a `v*` tag runs the [Release workflow](../.github/workflows/release.yml): it builds the exe on Windows, runs `npm test`, and attaches the zip and its `.sha256` fingerprint to a new GitHub release with generated notes. Older releases are not deleted.

1. Bump the version in `package.json`, `package-lock.json` (two places), `src-tauri/Cargo.toml` and the `zoochattr` entry of `src-tauri/Cargo.lock`. `tauri.conf.json` reads it from `package.json`. The workflow fails if the tag and the zip name don't match.
2. In `CHANGELOG.md`, turn `[Unreleased]` into the new version with its date and add its compare link at the bottom.
3. Merge to `main`, wait for its checks, then tag what is on GitHub's `main` and push that one tag (`git push --tags` would also push any other tag you have locally):

   ```bash
   git fetch origin
   git tag -a vX.Y.Z -m "vX.Y.Z" origin/main
   git push origin refs/tags/vX.Y.Z
   ```

The commit and tag carry your git name and email. To keep your real email out of the public history, set `git config --global user.email` to your GitHub noreply address first (GitHub → Settings → Emails, and turn on **Keep my email addresses private**).

Repository variables (Settings → Secrets and variables → Actions → Variables):

- `TWITCH_CLIENT_ID` (required): the release stops if it is empty. It's public by design, so a variable is fine.
- `HISTORY_SERVER` (optional): the history server's https address, built into the exe. Never add its read token there: anyone could pull it out of the exe.

## Test without a Twitch account

`scripts/mock-twitch.mjs` is an offline stand-in for Twitch. It provides device login (auto-approved), token validate/refresh/revoke, the Helix calls ZooChattr makes, small 7TV / BTTV / FFZ emote sets (with pictures served locally, so the emote menu and Tab completion work offline), and an IRC server that behaves like Twitch where it matters: one command per frame, no echo to the sending connection, `USERSTATE` after sends, `NOTICE` on failures, `CLEARMSG` on demand.

```bash
npm run mock:twitch     # terminal 1
npm run dev:mock        # terminal 2: browser UI on http://127.0.0.1:17440, wired to the mock
npm run e2e:mock        # terminal 3: drives the whole flow in headless Chrome
npm run tauri:mock      # or: the desktop app wired to the mock
```

Other checks:

```bash
npm test                # unit tests (IRC parser, reconnects, emote parsing, tokenizer…)
npm run typecheck
cd src-tauri && cargo test
SOAK_URL=http://127.0.0.1:17420 SOAK_MINUTES=60 SOAK_CHANNELS=xqc,summit1g npm run soak   # live soak, logs to soak/
SOAK_MOCK=1 SOAK_HISTORY=1 SOAK_MINUTES=15 npm run soak      # memory with saved chat on, against the mock
node scripts/perf.mjs   # speed with 1, 4 and 9 chats, quiet, busy and scrolling, against the mock; results in perf/
```

The e2e, soak and perf scripts use `playwright-core` with an installed Chrome. Set `CHROME_PATH` if yours isn't at `/usr/local/bin/google-chrome`. `E2E_MOTION=reduce` runs the e2e test as on a Windows with animation effects off.

## Configuration reference

| Variable | Where | Purpose |
| --- | --- | --- |
| `TWITCH_CLIENT_ID` | `.env` | Public Client ID used for login. Empty means read-only mode until one is set in Settings. |
| `VITE_TWITCH_IRC_URL` | `.env` / `.env.mock` | Chat endpoint. Defaults to `wss://irc-ws.chat.twitch.tv:443`. |
| `VITE_TWITCH_AUTH_BASE` | `.env` / `.env.mock` | OAuth endpoint. Defaults to `https://id.twitch.tv`. |
| `VITE_TWITCH_HELIX_BASE` | `.env` / `.env.mock` | Helix API. Defaults to `https://api.twitch.tv/helix`. |
| `VITE_7TV_API`, `VITE_BTTV_API`, `VITE_FFZ_API` | `.env` | Emote API overrides (rarely needed). |
| `VITE_HISTORY_SERVER` | `.env` | Built-in history server address (https). Settings can override it or turn it off. Never put the read token here. |
| `ZOOCHATTR_DATA_DIR` | runtime env | Forces the data folder, e.g. for testing a clean profile. |

Only `.env.example` and `.env.mock` are committed. `.env` is git-ignored.

## How it works

- **Two IRC connections**, the same way Chatterino does it. The *read* connection joins every open channel; it's anonymous (`justinfan…`) when logged out and authenticated when logged in. The *write* connection only sends. Twitch echoes your message back on the read connection with full emote tags, and ZooChattr swaps that echo in for its local "sending…" copy. A `NOTICE` (rate limit, followers-only, etc.) marks the message as not sent and shows the reason.
- **Reconnects:** exponential backoff with jitter (1s → 30s), immediate retry when Windows reports the network is back, honoring Twitch's `RECONNECT`, and a keepalive ping that catches dead sockets after sleep or Wi-Fi changes. JOINs are paced under Twitch's rate limit.
- **Emotes:** `src/lib/emotes/` fetches 7TV (`7tv.io/v3`), BetterTTV (`api.betterttv.net/3/cached`) and FrankerFaceZ (`api.frankerfacez.com/v1`) global sets, and channel sets whenever a channel is joined. Lookup order is channel over global, then 7TV › BTTV › FFZ. The registry applies your switches (sources, block list, overlays) when it builds each channel's lookup, and with "remember emotes" on it serves cached lists from `localStorage` first and refreshes stale ones in the background (`cache.ts`). Still frames use each provider's static URL (`…/1x_static.webp`, `…/static/1x.webp`, FFZ's plain `urls`, Twitch's `/static/`). Twitch's own emotes come from the `emotes` IRC tag, indexed by Unicode code point so emoji don't shift them.
- **Badges:** with a login, Helix provides exact global and channel badges (custom sub badges included). Anonymous mode falls back to Twitch's public images for broadcaster, mod, VIP, sub, Prime and similar.
- **Storage:** the Rust side (`src-tauri/src`) is deliberately small. It provides the portable data folder, atomic `settings.json` writes (a corrupt file is renamed aside, never deleted), the OS credential store via the `keyring` crate, and the self-updater.
- **Rules followed:** official Twitch IRC and Helix plus the documented public emote APIs only. No scraping of twitch.tv.

### From Geckmotes

The emote features were ported from the Geckmotes browser extension and follow the same rules: each feature has its own switch, Tab completion ranks exact-case prefix matches first, then shorter names, then names that merely contain what you typed (50 at most), and favourites are stored as `provider:id` so a renamed emote stays a favourite. Where the code lives:

- `src/lib/emotes/providers.ts`: fetchers plus still-frame URLs. `registry.ts`: per-channel merge with the user's switches. `cache.ts`: the remember-emotes store. `search.ts`: the name index behind Tab and the picker's search.
- `src/components/chat/EmotePicker.tsx` (menu), `Composer.tsx` (Tab completion), `MessageRow.tsx` / `ChatLog.tsx` (sizes, animation, deleted rows, hover preview).
- `src/store/settings.ts`: the settings model, backup format and migration from older files.

## Project layout

```
src/
  lib/irc/          IRC parser + reconnecting WebSocket connection
  lib/twitch/       message mapping, device login, Helix (badges, users, follows, live streams)
  lib/emotes/       7TV / BTTV / FFZ providers and the per-channel registry
  lib/chat/         controller (connections, buffering, sending) + tokenizer
  lib/spell/        spell checker
  store/            Zustand stores: chat state, settings, UI
  components/       chat log, composer, view switch, panes and channel picker, the window's own title bar, dialogs, gecko art
src-tauri/          Rust shell: data folder, settings file, credential store, updater
logger/             chat logger (history server)
scripts/            mock Twitch, end-to-end run, soak and speed tests, portable packaging
```

## Troubleshooting

- **"Twitch doesn't recognise this Client ID":** check for extra spaces, and make sure the app's Client Type is **Public**.
- **Login works but expires right away:** confidential (non-public) Twitch apps can't refresh without a secret. Switch the app to Public, or log in again when asked.
- **Blank window on Linux VMs (development):** start with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
