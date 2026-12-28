import { useEffect, useLayoutEffect } from "react";
import { Settings } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { mentionsElsewhere } from "@/lib/chat/visibility";
import { isNarrow, layoutViewGrid, viewForSlots, wholeSwitchFits, type ViewGridLayout, type ViewSize } from "@/lib/gridLayout";
import { useWindowSize } from "@/lib/useWindowSize";
import { cn } from "@/lib/utils";
import { focusMessageBox } from "@/lib/view/focusMessageBox";
import { useChat } from "@/store/chat";
import { closePicker, openSettings, useUi } from "@/store/ui";
import { countLabel } from "./ChannelPicker";
import { ConnectionDot, useConnection } from "./ChatHeader";
import { ViewSwitch } from "./ViewSwitch";

export function useView(): ViewSize {
  return useChat((s) => (s.settings.mode === "focused" ? 1 : viewForSlots(s.settings.gridSlots)));
}

/** What `read` says about the chats' layout in a window of this size. The grid itself asks here too, so all parts agree. */
export function useViewLayout<T extends boolean | number>(read: (layout: ViewGridLayout, width: number) => T): T {
  const view = useView();
  const height = useUi((s) => s.gridHeight);
  return useWindowSize((width) => read(layoutViewGrid(view, width, height), width));
}

/** Whether the left pane's line has room for all six view numbers. */
function useWholeSwitch(): boolean {
  return useViewLayout(wholeSwitchFits);
}

/**
 * Marks the page while the chats are on it: the window's handle depends on it. The first and last line of the bottom row
 * leave room for what LineControls puts over them.
 */
export function useLineMarks(): void {
  const ready = useChat((s) => s.ready);
  const narrow = useWindowSize(isNarrow);
  const bare = useChat((s) => s.settings.chromeHidden);
  const whole = useWholeSwitch();
  const away = useChat(useShallow((s) => mentionsElsewhere(s.settings.mode, s.settings.focused, s.settings.gridChannels, s.channels)));
  useLayoutEffect(() => {
    if (!ready) return;
    const root = document.documentElement;
    root.dataset.line = "";
    root.toggleAttribute("data-narrow", narrow);
    root.style.setProperty("--line-left", bare ? "0rem" : `${whole ? 12.25 + (away ? 3 : 0) : 2.5 + (away ? 2.25 : 0)}rem`);
    root.style.setProperty("--line-right", bare ? "0.25rem" : "2.25rem");
    return () => {
      delete root.dataset.line;
      delete root.dataset.narrow;
      root.style.removeProperty("--line-left");
      root.style.removeProperty("--line-right");
    };
  }, [ready, narrow, bare, whole, away]);
}

/**
 * The folded numbers open over the first chat's name, whose own buttons then step aside (index.css). The page is marked
 * for that: a :has() on the page itself would have to be checked again at every new chat line.
 */
function markOpen(): void {
  requestAnimationFrame(() => {
    const open = document.querySelector(".zc-line-fold [role='radiogroup']:is(:hover, :focus-within)") !== null;
    document.documentElement.toggleAttribute("data-line-open", open);
  });
}

/**
 * Bottom-right corner: the Settings gear (opens the same in-window Settings panel as the tray's Settings…). The
 * connection dot sits on it, so its words are in this tooltip too.
 */
function SettingsGear() {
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
      title={`Settings (also in the tray menu)\n${more}`}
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
      data-testid="mentions-elsewhere"
      title={`${label}\nClick: open #${away.top} alone`}
    >
      <span className="zc-badge grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1.5 text-[11px] leading-none font-bold text-primary-foreground tabular-nums">
        @{countLabel(away.total)}
      </span>
    </Button>
  );
}

/** Views on the left end of the bottom line, gear on the right end. */
export function LineControls() {
  const whole = useWholeSwitch();
  useEffect(() => {
    markOpen();
    return markOpen;
  }, [whole]);
  return (
    <>
      <div
        className={cn("zc-line-end absolute bottom-0 left-0 z-20 flex h-8 items-center", !whole && "zc-line-fold")}
        data-testid="bottom-bar-left"
        onPointerOver={markOpen}
        onPointerOut={markOpen}
        onFocus={markOpen}
        onBlur={markOpen}
      >
        <ViewSwitch />
        <MentionsElsewhere />
      </div>
      <div className="zc-line-end absolute right-0 bottom-0 z-20 flex h-8 items-center" data-testid="bottom-bar-right">
        <SettingsGear />
        <ConnectionDot />
      </div>
    </>
  );
}
