import { Settings } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Composer, LoginPrompt } from "@/components/chat/Composer";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { mentionsElsewhere } from "@/lib/chat/visibility";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";
import { closePicker, openSettings, useUi } from "@/store/ui";
import { countLabel } from "./ChannelPicker";
import { focusMessageBox } from "@/lib/view/focusMessageBox";
import { ConnectionDot } from "./ChatHeader";
import { ViewSwitch } from "./ViewSwitch";

/** Bottom-right corner: the Settings gear (opens the same in-window Settings panel as the tray's Settings…). */
function SettingsGear() {
  const settingsOpen = useUi((s) => s.settingsOpen);
  return (
    <Button
      variant={settingsOpen ? "default" : "ghost"}
      size="icon-sm"
      className={cn("size-8 shrink-0 rounded-lg border", settingsOpen ? "border-primary" : "border-border")}
      onClick={() => (settingsOpen ? useUi.setState({ settingsOpen: false }) : void openSettings())}
      aria-label="Settings"
      aria-expanded={settingsOpen}
      data-testid="settings-gear"
      title="Settings (also in the tray menu)"
    >
      <Settings className="size-4" />
    </Button>
  );
}

/** Next to the view switch, only while a chat that isn't on screen mentions you: the picker's count, as a button. */
function MentionsElsewhere() {
  const away = useChat(
    useShallow((s) => mentionsElsewhere(s.settings.mode, s.settings.focused, s.settings.gridChannels, s.channels)),
  );
  if (!away) return null;
  const label = `${away.total} mention${away.total === 1 ? "" : "s"} in ${away.chats === 1 ? `#${away.top}` : `${away.chats} chats`}`;
  return (
    <Button
      variant="ghost"
      className="w-12 px-0"
      onClick={() => {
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
 * The one bar under the panes: the 1 · 2 · 3 · 4 · 6 · 9 view switch on the left, the message box in the middle (it
 * sends to the focused pane, or the channel in view 1, with the "You switched channels" check as before), connection
 * dot and gear on the right (the owner's choice: views left, gear right).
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
    // Not `key`ed by channel: the box keeps its focus and drafts itself when the channel changes.
    middle = (
      <ErrorBoundary message="The message box can't be shown right now." compact resetKey={channel}>
        <Composer channel={channel} />
      </ErrorBoundary>
    );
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
      className="flex shrink-0 flex-wrap items-end gap-1.5 border-t border-border bg-surface p-1.5 sm:flex-nowrap sm:[--count-room:52px] has-data-mentions:[--count-room:0px]"
      data-testid="bottom-bar"
    >
      <div className="flex min-w-0 basis-full sm:order-2 sm:flex-1 sm:basis-auto" data-testid="bottom-bar-middle">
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
