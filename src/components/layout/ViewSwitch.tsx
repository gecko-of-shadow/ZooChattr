import { useRef, type KeyboardEvent } from "react";
import { chat } from "@/lib/chat/controller";
import { VIEW_SIZES, viewForSlots, type ViewSize } from "@/lib/gridLayout";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";

const VIEW_HINTS: Record<ViewSize, string> = {
  1: "1 chat (single). Ctrl+G switches; Esc returns to the grid.",
  2: "2 chats side by side",
  3: "3 chats in a row",
  4: "4 chats, 2 by 2",
  6: "6 chats, 3 by 2",
  9: "9 chats, 3 by 3",
};

/** The 1 · 2 · 3 · 4 · 6 · 9 switch at the bottom left. 1 is Single; the others are grid views. `testIds` off for copies (Settings). */
export function ViewSwitch({ testIds = true, label = "View: how many chats" }: { testIds?: boolean; label?: string } = {}) {
  const current = useChat((s) => (s.settings.mode === "focused" ? 1 : viewForSlots(s.settings.gridSlots)));
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (VIEW_SIZES.indexOf(current) + step + VIEW_SIZES.length) % VIEW_SIZES.length;
    chat.setView(VIEW_SIZES[next]);
    // The next view can need the other layout: this switch is gone then, and the keyboard goes on in the one there.
    requestAnimationFrame(() => {
      const there = "[data-testid='bottom-bar-left'] [role='radio'][aria-checked='true']";
      (buttons.current[next] ?? document.querySelector<HTMLElement>(there))?.focus();
    });
  };

  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 overflow-hidden rounded-lg border border-border" onKeyDown={onKeyDown}>
      {VIEW_SIZES.map((view, i) => (
        <button
          key={view}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={current === view}
          aria-label={VIEW_HINTS[view]}
          title={VIEW_HINTS[view]}
          tabIndex={current === view ? 0 : -1}
          data-testid={testIds ? `view-${view}` : undefined}
          onClick={(event) => {
            // The second click of a double-click: in the view the first one picked, another number can be there.
            if (event.detail > 1) return;
            chat.setView(view);
            // In a chat's line the numbers fold up to one when the pointer leaves, or do so in the view you just picked.
            // The keyboard's place would keep them open after a mouse click.
            if (event.detail > 0 && event.currentTarget.closest(".zc-line-end")) event.currentTarget.blur();
          }}
          className={cn(
            "grid h-8 w-7 place-items-center sm:w-8 text-sm font-medium tabular-nums outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            i > 0 && "border-l border-border",
            current === view ? "bg-primary text-primary-foreground focus-visible:ring-primary-foreground" : "bg-surface-2 text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {view}
        </button>
      ))}
    </div>
  );
}
