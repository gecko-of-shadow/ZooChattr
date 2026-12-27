import { useEffect, useLayoutEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { mentionsElsewhere } from "@/lib/chat/visibility";
import { linesFit, viewForSlots, wholeSwitchFits, type ViewSize } from "@/lib/gridLayout";
import { useWindowSize } from "@/lib/useWindowSize";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";
import { MentionsElsewhere, SettingsGear } from "./BottomBar";
import { ConnectionDot } from "./ChatHeader";
import { ViewSwitch } from "./ViewSwitch";

function useView(): ViewSize {
  return useChat((s) => (s.settings.mode === "focused" ? 1 : viewForSlots(s.settings.gridSlots)));
}

/**
 * Whether each chat's name line lies under it, and the lines of the bottom row carry the message box, the views and the
 * gear. Nothing else is on screen then. Smaller windows get headers on top and one bottom bar.
 */
export function useOneLine(): boolean {
  const view = useView();
  return useWindowSize((width, height) => linesFit(view, width, height));
}

/** Whether the left pane's line has room for all six view numbers. */
function useWholeSwitch(): boolean {
  const view = useView();
  return useWindowSize((width) => wholeSwitchFits(view, width));
}

/**
 * Marks the page while the names are under the chats: the styles and the window's handle depend on it. The first and
 * last line of the bottom row leave room for what LineControls puts over them.
 */
export function useLineMarks(line: boolean): void {
  const bare = useChat((s) => s.settings.chromeHidden);
  const whole = useWholeSwitch();
  const away = useChat(useShallow((s) => mentionsElsewhere(s.settings.mode, s.settings.focused, s.settings.gridChannels, s.channels)));
  useLayoutEffect(() => {
    if (!line) return;
    const root = document.documentElement;
    root.dataset.line = "";
    root.style.setProperty("--line-left", bare ? "0rem" : `${whole ? 12.25 + (away ? 3 : 0) : 2.5 + (away ? 2.25 : 0)}rem`);
    root.style.setProperty("--line-right", bare ? "0.25rem" : "2.25rem");
    return () => {
      delete root.dataset.line;
      root.style.removeProperty("--line-left");
      root.style.removeProperty("--line-right");
    };
  }, [line, bare, whole, away]);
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
        <SettingsGear dotted />
        <ConnectionDot />
      </div>
    </>
  );
}
