# Window, tray, and startup

The window has no Windows title bar. Its own comes up while the pointer is at the top edge: drag there to move the window, double-click to maximize it, and minimize, maximize and close are at the right end. In a small window the buttons always show and the free part of the top chats' names moves the window.

Closing the window keeps ZooChattr in the system tray when "Close to tray" is on (the default). The tray menu is Show ZooChattr, Settings…, Check for updates…, and Quit ZooChattr. Quit asks for confirmation. Opening the exe again focuses the running copy instead of starting a second one, except on Linux when there is no `unix:` session bus. "Start with Windows" writes a shortcut in the Startup folder. That exists only on Windows.

## Sub-features

- `title-strip` shows the title bar and its three buttons at the top edge, and hides them again.
- `title-small` keeps the three buttons in the line of names in a small window.
- `tray-close` hides the window and leaves the process running.
- `tray-quit` asks "Quit ZooChattr" before exiting (`data-testid=quit-confirm`).
- `single-instance` focuses the existing window on a second launch.
- `startup-shortcut` creates or removes the Startup shortcut on Windows.

## How to get to it (user POV)

- Point at the top edge of the window and press the close button. With the default setting, the process remains and the tray icon remains.
- Right-click the tray icon and choose Quit ZooChattr. Confirm or cancel.
- Gear → Window & startup → Close to tray, and Start with Windows.
- Launch ZooChattr a second time. The existing window comes forward.

## Driving it with verify-zoochattr

Preconditions:

- Desktop doctor and both channels joined ([add-channel.md](./add-channel.md)). Have a screenshot of the work you care about first. Closing or quitting ends the harness's connection to the window.
- Linux without a `unix:` `DBUS_SESSION_BUS_ADDRESS` does not load the single-instance plugin. A second process can start. Do not call that a failed single-instance check; call it "not the Windows behavior".

- **Title bar.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --testid window-strip` and screenshot `--out window/strip.png`. The word "ZooChattr" and the buttons Minimize, Maximize and Close show. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --testid grid-header-geckotown` and screenshot `--out window/strip-gone.png`: they are gone. Do not press Close or Minimize to prove more: the harness would lose its window. Moving, resizing and snapping need a person's mouse; report them as not driven.
- **Small window.** Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 500 --height 480`, `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser wait --testid bottom-bar` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-2`. The names are on top, and the three window buttons are at the end of that line without pointing there. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser hover --attr data-chat-handle=true --nth 2`: − and ⋯ of the right chat come up beside them. Screenshot `--out window/small.png`. Go back: `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser click --testid view-4` and `node .claude/skills/verify-zoochattr/scripts/verify.mjs browser resize --width 1180 --height 760`. `browser resize` changes only the page; the window itself keeps its size.
- **Setting is on.** `side-effect` after any preference change shows `"closeToTray": true` by default. You can also open Window & startup and read the switch "Close to tray".
- **Start with Windows during verify.** `launch` sets `ZOOCHATTR_VERIFY=1`. Boot used to call `setLaunchAtLogin(false)` and, on Windows, that deletes `Startup\ZooChattr.lnk`. Verify mode returns success without creating or deleting that shortcut. Do not turn the switch on to prove the shortcut. The check is `verify-guard.txt` containing `startup_shortcut=skipped`, and, on Windows, an unchanged `ZooChattr.lnk` if one already exists. Turning the switch on only writes `startOnLogin` in the verify data directory.
- **Start with Windows outside verify, on Windows.** Turn the switch on. A shortcut `ZooChattr.lnk` appears in the user's Startup folder. Turn it off and the shortcut is gone. Do not run that against the owner's real shortcut.
- **Quit confirm.** The tray item "Quit ZooChattr" opens the dialog `data-testid=quit-confirm`, titled "Quit ZooChattr?". Choose "Keep running". The window remains and doctor still says the process is alive. "Quit" flushes chat history and exits; run it only when you are done, then cleanup. This harness cannot click the tray icon, so a run that never opens that dialog has not proved Quit.
- **Second launch.** Do not start `ZooChattr.exe` or `target/debug/zoochattr` yourself. That process is not given `ZOOCHATTR_VERIFY=1`, so on Windows it takes the production single-instance key and can focus the owner's window. Run `node .claude/skills/verify-zoochattr/scripts/verify.mjs launch` again while this verification instance is still up. The helper exits before it spawns a shell and says a verification instance is already running. That does not focus the owner's app, and it does not prove production single-instance. Leave that unproven.

## Gotchas

- The harness does not click the tray icon. A recipe that only toggles "Close to tray" has not proved the window hides. Say that.
- Killing the verification pid from cleanup is not the Quit dialog. It does not prove the confirm step.
- Close-to-tray off means the close button exits. Do not turn it off and then expect the harness to survive a close.
- `window.json` in the data directory is the window position, written when a move ends. It is not `settings.json`.
