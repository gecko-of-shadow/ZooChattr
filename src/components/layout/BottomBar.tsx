import { Settings } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { LoginPrompt } from "@/components/chat/Composer";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { mentionsElsewhere } from "@/lib/chat/visibility";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";
import { closePicker, openSettings, useUi } from "@/store/ui";
import { countLabel } from "./ChannelPicker";
import { focusMessageBox } from "@/lib/view/focusMessageBox";
import { ConnectionDot, useConnection } from "./ChatHeader";
import { MessageBoxPlace } from "./MovingBox";
import { ViewSwitch } from "./ViewSwitch";

/**
 * Bottom-right corner: the Settings gear (opens the same in-window Settings panel as the tray's Settings…). `dotted`: the
 * connection dot sits on it, so its words are in this tooltip too.
 */
export function SettingsGear({ dotted = false }: { dotted?: boolean }) {
  const settingsOpen = useUi((s) => s.settingsOpen);
  const { more } = useConnection();
  return (
    <Button
      variant={settingsOpen ? "default" : "ghost"}
      size="icon-sm"
      className={cn("zc-gear size-8 shrink-0 rounded-lg border", settingsOpen ? "border-primary" : "border-border")}
      onClick={() => (settingsOpen ? useUi.setState({ settingsOpen: false }) : void openSettings())}
      aria-label="Settings"
      aria-expanded={settingsOpen}
      data-testid="settings-gear"
      title={`Settings (also in the tray menu)${dotted ? `\n${more}` : ""}`}
    >
      <Settings className="size-4" />
    </Button>
  );
}

/** Next to the view switch, only while a chat that isn't on screen mentions you: the picker's count, as a button. */
export function MentionsElsewhere() {
  const away = useChat(
    useShallow((s) => mentionsElsewhere(s.settings.mode, s.settings.focused, s.settings.gridChannels, s.channels)),
  );
  if (!away) return null;
  const label = `${away.total} mention${away.total === 1 ? "" : "s"} in ${away.chats === 1 ? `#${away.top}` : `${away.chats} chats`}`;
  return (
    <Button
      variant="ghost"
      className="zc-mentions w-12 px-0"
      onClick={(event) => {
        // The second click of a double-click: the count can already be another chat's.
        if (event.detail > 1) return;
        // An open channel picker would cover the chat.
        closePicker(false);
        chat.focus(away.top);
        // This button goes away with its count, and the focus would go with it.
        requestAnimationFrame(() => focusMessageBox(away.top));
      }}
      aria-label={label}
      data-mentions
      data-testid="mentions-elsewhere"
      title={`${label}\nClick: open #${away.top} alone`}
    >
      <span className="zc-badge grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1.5 text-[11px] leading-none font-bold text-primary-foreground tabular-nums">
        @{countLabel(away.total)}
      </span>
    </Button>
  );
}

/**
 * The bar under the panes of a small window, where the name lines have no room for all of this (see useOneLine): the
 * 1 · 2 · 3 · 4 · 6 · 9 view switch on the left, the message box in the middle (it sends to the focused pane, or the
 * channel in view 1), connection dot and gear on the right (the owner's choice: views left, gear right).
 */
export function BottomBar({ channel }: { channel: string | null }) {
  const readOnly = useChat((s) => s.settings.readOnly);
  const emptySingle = useChat((s) => s.settings.mode === "focused" && !s.settings.focused);
  const loggedIn = useChat((s) => s.auth.status === "logged_in");
  const anyChannel = useChat((s) => s.settings.channels.length > 0);

  let middle;
  if (readOnly) {
    middle = (
      <p className="min-w-0 flex-1 truncate text-center text-xs leading-8 text-muted-foreground" data-testid="bottom-bar-read-only">
        Read only: the message box is hidden. Ctrl+Shift+R shows it again.
      </p>
    );
  } else if (channel) {
    middle = <MessageBoxPlace bar />;
  } else if (anyChannel && !loggedIn) {
    middle = <LoginPrompt />;
  } else {
    middle = (
      <p className="min-w-0 flex-1 truncate text-center text-xs leading-8 text-muted-foreground" data-testid="bottom-bar-hint">
        {anyChannel && !emptySingle ? "Click a pane to chat in it." : "Pick a channel in a pane to start reading."}
      </p>
    );
  }

  return (
    // Narrow windows: the message box gets a row of its own above the view switch and gear, so there's room to type.
    // Wider ones: text in the middle keeps --count-room free until the mention count (48 px and its gap) takes it, so
    // it wraps the same with and without the count, and the bar never gets taller when someone mentions you.
    <div
      className="flex shrink-0 flex-wrap items-end gap-1 border-t border-border bg-surface p-1 sm:flex-nowrap sm:[--count-room:52px] has-data-mentions:[--count-room:0px]"
      data-testid="bottom-bar"
    >
      <div className="@container/bar flex min-w-0 basis-full sm:order-2 sm:flex-1 sm:basis-auto" data-testid="bottom-bar-middle">
        {middle}
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:order-1" data-testid="bottom-bar-left">
        <ViewSwitch />
        <MentionsElsewhere />
      </div>
      <div className="ml-auto flex shrink-0 items-center sm:order-3 sm:ml-0" data-testid="bottom-bar-right">
        <ConnectionDot />
        <SettingsGear />
      </div>
    </div>
  );
}
