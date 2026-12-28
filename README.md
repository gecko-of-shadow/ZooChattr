<p align="center">
  <img src="docs/images/banner.webp" width="100%" alt="ZooChattr: all your Twitch chats in one calm window. A teal gecko sits on three chat windows.">
</p>

<p align="center">
  <a href="https://github.com/gecko-of-shadow/ZooChattr/releases/latest"><img src="https://img.shields.io/github/v/release/gecko-of-shadow/ZooChattr?label=release&color=7ed957&labelColor=16201a" alt="Latest release"></a>
  <a href="https://github.com/gecko-of-shadow/ZooChattr/actions/workflows/checks.yml"><img src="https://img.shields.io/github/actions/workflow/status/gecko-of-shadow/ZooChattr/checks.yml?branch=main&label=checks&labelColor=16201a" alt="Checks"></a>
  <img src="https://img.shields.io/badge/Windows-11-2ec4b6?labelColor=16201a" alt="Windows 11">
  <img src="https://img.shields.io/badge/portable-one%20.exe-2ec4b6?labelColor=16201a" alt="Portable, one .exe">
</p>

<p align="center">
  <b>Read up to nine Twitch chats side by side, and chat back in any of them.</b><br>
  A small portable app for Windows 11, with a gecko soul.
</p>

<p align="center">
  <a href="https://github.com/gecko-of-shadow/ZooChattr/releases/latest"><b>⬇ Download the latest release</b></a>
  &nbsp;·&nbsp; <a href="docs/GUIDE.md">Guide</a>
  &nbsp;·&nbsp; <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp; <a href="docs/DEVELOPMENT.md">Build it yourself</a>
</p>

<p align="center">
  <img src="docs/images/three-chats.webp" width="100%" alt="Three made-up chats side by side. Each name stands under its chat, and a brighter frame marks the selected one.">
</p>

## Why ZooChattr

- **The window is for chat.** Chats go up to the window's edges. One line at the bottom holds the names, the message box, the views and the settings, and the title bar comes when you point at the top.
- **1, 2, 3, 4, 6 or 9 chats.** Switch the view with a click, drag a chat onto another to swap them, and double-click its picture to read it alone.
- **All your emotes.** Twitch, 7TV, BetterTTV and FrankerFaceZ, animated and overlay ones too, with a searchable menu, favourites and Tab completion.
- **Nothing missed.** About two days of chat stay on your PC, and what was said while ZooChattr was closed is filled in.
- **The right room.** The message box stands beside the name of the chat it sends to, and asks before you type in a new one.
- **Easy on the eyes.** 13 themes, three of them for color blindness and one with high contrast, and chat text from 10 to 40 px.

There is more: spell check with Windows' own checker, mention sounds, chat read aloud, a tray icon, settings per channel, backups and updates that check themselves. The [guide](docs/GUIDE.md) has all of it.

## Small windows too

The same look at every size, and every open chat stays in view.

<p align="center">
  <img src="docs/images/small-windows.webp" width="100%" alt="Two small windows: two chats while writing a message, and three chats that are all in view.">
</p>

## Pick your animal

<p align="center">
  <img src="docs/images/themes.webp" width="100%" alt="Six of the themes: Crested gecko, Penguin, Sea turtle, Elephant, Light and High contrast.">
</p>

## Get started

1. Download `ZooChattr-portable-<version>.zip` from the [latest release](https://github.com/gecko-of-shadow/ZooChattr/releases/latest).
2. Unzip it anywhere, a USB stick works too, and run `ZooChattr.exe`.
3. Click **Pick a channel** and type a name. Log in with Twitch when you want to chat back.

The exe isn't code-signed, so Windows may say "Windows protected your PC": click **More info → Run anyway**.

It needs Windows 11 and nothing else. Your settings and saved chat live in a `ZooChattr-data` folder beside the exe. If that place can't be written to, such as under Program Files, they go to `%APPDATA%\com.geckoofshadow.zoochattr`. To update by hand, unzip the new version over the old one: your channels are kept. Before you give your copy to someone else, delete `ZooChattr-data`.

### Keys worth knowing

| Keys | What they do |
| --- | --- |
| `Ctrl`+`1` … `Ctrl`+`9` | Write in that chat |
| `Ctrl`+`G` | One chat, or all of them |
| `Ctrl`+`K` | Jump to another channel |
| `Tab` | Complete an emote or a name |
| `Ctrl`+`Shift`+`H` | Only chat, nothing else |
| `Ctrl`+`Shift`+`R` | Just reading: hides the message box |

## Your privacy

- No ZooChattr account and no tracking.
- You log in on twitch.tv, so your password never touches the app. The login is kept in Windows Credential Manager and never in the app's folder.
- It talks to Twitch, to the emote services, to GitHub for updates, and to the free [recent-messages](https://recent-messages.robotty.de/) service, which fills in missed chat and learns which channels you open. You can switch that off. If you run a history server of your own, it is asked only after you add its read token.
- Reading chat aloud is off by default. When you turn it on, that chat goes to Google with your own key.

## For developers

Built with [Tauri 2](https://tauri.app/), React, TypeScript, Tailwind and a little Rust. The [development page](docs/DEVELOPMENT.md) explains how to build it, test it without a Twitch account and release it, and how it works inside.

<sub>ZooChattr is a fan-made app and isn't affiliated with Twitch, 7TV, BetterTTV or FrankerFaceZ. The chats in the pictures are made up. The banner art was made with Gemini.</sub>
