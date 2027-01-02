import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { onMaximizeButton, placeMaximizeButton, watchWindow, windowAction } from "@/lib/platform";
import { useChat } from "@/store/chat";
import { useUi } from "@/store/ui";

/** Height of the strip at the top of the window that moves it. */
const STRIP = 32;
/** The pointer has to go this far first, so a click in the strip still is one. */
const DRAG_PX = 4;
/** How long the title bar stays after the pointer has left them: long enough to come back, or to reach the next one. */
const LINGER_MS = 160;
/** How long the pointer has to be up there before the title bar shows: one that only passes through doesn't make it flash. */
const BAR_MS = 80;
/** How long the title bar waits for a pointer that slipped onto the window's very edge... */
const SLIP_MS = 600;
/** ...and for one that was thrown to the top of the screen, or a finger's next tap. */
const HOLD_MS = 1500;

const CONTROLS = "button, input, textarea, select, a";
/** In the strip, these keep their own click and drag. Everything else there moves the window. */
const NOT_A_HANDLE = `${CONTROLS}, [role='menu'], [role='dialog'], [role='listbox'], [data-sonner-toast]`;

/** Whether a press here moves the window: the left button, in the top strip, not on something that has its own use. */
export function movesWindow(event: { button: number; clientY: number; target: EventTarget | null }): boolean {
  if (event.button !== 0) return false;
  const over = event.target instanceof Element ? event.target : null;
  // The Settings header lies over the chats and is a title bar over its whole height.
  if (over?.closest("[data-window-handle]")) return !over.closest(CONTROLS);
  if (event.clientY >= STRIP) return false;
  // The chats' text goes up to the window's edge, so only the strip that comes up there moves the window.
  if (document.documentElement.dataset.line !== undefined && !over?.closest("[data-corner][data-bare], .zc-corner-row")) return false;
  return !over?.closest(NOT_A_HANDLE);
}

/**
 * Whether a pointer that left the page went to the window's top edge. Its first few pixels are Windows' own, for
 * resizing: the page hears nothing from there, only where the pointer was last (`y`) and how it moved (`step`, down is
 * more). When the window is at the top of the screen (`stops`), a pointer thrown up there stays on them.
 */
export function wentToTop({ y, step, stops }: { y: number; step: number; stops: boolean }): boolean {
  const went = y + 2 * step;
  return y < 80 && went < 8 && (stops || went > -8);
}

/**
 * What the Windows title bar did: this window has none (tauri.conf.json). It stands beside the app and not in it: a
 * window must also close, minimize and move when the app can't be drawn.
 *
 * The top strip moves the window (Windows itself does the moving, so snapping works) and a double-click maximizes it;
 * minimize, maximize and close are drawn over its right end. All of that only comes while the pointer is at the top edge.
 * Until the app is ready the buttons always show. What else can be up there keeps that corner free (`data-corner`,
 * --window-buttons in index.css).
 */
export function WindowFrame() {
  const onDemand = useChat((s) => s.ready);
  const [state, setState] = useState({ maximized: false, focused: true });
  const [look, setLook] = useState({ over: false, pressed: false });
  const [near, setNear] = useState(false);
  /** The title bar can be seen: the strip and its buttons, always both at once. Before that they only take the pointer. */
  const [bar, setBar] = useState(false);
  /** For how many ms the title bar waits, 0 when it doesn't. */
  const [held, setHeld] = useState(0);
  const since = useRef(Infinity);
  const leaving = useRef(0);
  const blind = useRef(false);
  const over = useRef({ page: false, maximize: false });
  const maximize = useRef<HTMLButtonElement>(null);

  // Over the maximize button the pointer is Windows' and has left the page. The two tell of it in any order, so each has
  // its own say.
  const point = (part: "page" | "maximize", there: boolean) => {
    over.current[part] = there;
    window.clearTimeout(leaving.current);
    if (!over.current.page && !over.current.maximize) {
      leaving.current = window.setTimeout(() => setNear(false), LINGER_MS);
      return;
    }
    setNear(true);
    if (performance.now() - since.current >= BAR_MS) setBar(true);
  };

  useEffect(() => {
    if (!held) return;
    setBar(true);
    const timer = window.setTimeout(() => setHeld(0), held);
    return () => window.clearTimeout(timer);
  }, [held]);

  useEffect(() => {
    const offs: (() => void)[] = [];
    let gone = false;
    const keep = (stop: () => void) => (gone ? stop() : void offs.push(stop));
    void watchWindow(setState).then(keep);
    void onMaximizeButton((next) => {
      setLook(next);
      point("maximize", next.over);
    }).then(keep);
    let from: { x: number; y: number } | null = null;
    // A double-click needs both presses here: the first can be on a button that goes away with it, like a chat's "−".
    let here = false;
    const onMouseDown = (event: MouseEvent) => {
      const twice = here && event.detail === 2;
      here = movesWindow(event);
      from = null;
      if (!here) return;
      // No text selection starts here, and the message box keeps the caret.
      event.preventDefault();
      if (twice) void windowAction("toggleMaximize");
      else from = { x: event.screenX, y: event.screenY };
    };
    let last = { y: 0, step: 0 };
    const onMouseMove = (event: MouseEvent) => {
      last = { y: event.clientY, step: event.clientY - last.y };
      if (!from) return;
      if (event.buttons !== 1) from = null;
      else if (Math.hypot(event.screenX - from.x, event.screenY - from.y) >= DRAG_PX) {
        from = null;
        void windowAction("startDragging");
      }
    };
    const onLeave = () => {
      const { availTop = 0 } = window.screen as Screen & { availTop?: number };
      const stops = window.screenY - availTop <= 2;
      // Anywhere else it may just be on its way out, so there it's only a title bar you already see that waits.
      const seen = performance.now() - since.current > 200;
      if (wentToTop({ ...last, stops }) && (stops || seen)) setHeld(stops ? HOLD_MS : SLIP_MS);
    };
    const onEnter = (event: MouseEvent) => {
      last = { y: event.clientY, step: 0 };
      setHeld(0);
    };
    const page = document.documentElement;
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mousemove", onMouseMove);
    page.addEventListener("mouseleave", onLeave);
    page.addEventListener("mouseenter", onEnter);
    return () => {
      gone = true;
      offs.forEach((off) => off());
      window.clearTimeout(leaving.current);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mousemove", onMouseMove);
      page.removeEventListener("mouseleave", onLeave);
      page.removeEventListener("mouseenter", onEnter);
    };
  }, []);

  // Settings and the channel picker have buttons right under the edge.
  const low = useUi((s) => s.settingsOpen || s.pickerPane !== null);
  const shown = !onDemand || near || held > 0;
  useEffect(() => {
    since.current = shown ? performance.now() : Infinity;
    if (!shown) return setBar(false);
    // Not for a pointer that is gone again by then: it only passed through.
    const timer = window.setTimeout(() => (over.current.page || over.current.maximize) && setBar(true), BAR_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  // Also when the window comes back: a page that was loaded while it was minimized has measured against no window.
  useLayoutEffect(() => {
    const tell = () => placeMaximizeButton(shown && maximize.current ? maximize.current.getBoundingClientRect() : null);
    tell();
    window.addEventListener("resize", tell);
    return () => window.removeEventListener("resize", tell);
  }, [shown, state]);
  useEffect(() => () => placeMaximizeButton(null), []);

  // Not in the Tab order, like the real ones: the keyboard has Alt+F4, Alt+Space and Win+arrows.
  const button =
    "grid h-full flex-1 place-items-center text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
  // Windows' own thin glyphs.
  const glyph = { "aria-hidden": true, viewBox: "0 0 10 10", className: "size-2.5", fill: "none", stroke: "currentColor", strokeWidth: 1 } as const;
  // On the body, above dialogs and their backdrop: a window must always close and minimize.
  return createPortal(
    <div
      className="contents"
      data-window-frame
      data-shown={shown || undefined}
      data-bar={(shown && bar) || undefined}
      data-low={low || undefined}
      onPointerEnter={() => point("page", true)}
      onPointerLeave={(event) => {
        point("page", false);
        if (event.pointerType === "touch") setHeld(HOLD_MS);
      }}
      // A finger's first tap only brings the title bar up: it must not press a button that nobody could see.
      onPointerDownCapture={(event) => {
        blind.current = event.pointerType === "touch" && event.currentTarget.dataset.shown === undefined;
      }}
      onClickCapture={(event) => {
        if (blind.current) event.stopPropagation();
        blind.current = false;
      }}
    >
      {onDemand ? (
        <div className="zc-window-strip" data-window-handle data-testid="window-strip">
          <span>ZooChattr</span>
        </div>
      ) : null}
      <div
        role="group"
        aria-label="Window"
        data-testid="window-buttons"
        className={cn(
          "zc-window-buttons pointer-events-auto fixed top-0 right-0 z-[60] flex h-8 w-(--window-buttons)",
          !state.focused && "zc-window-behind",
          onDemand && "zc-window-tab",
        )}
        // The caret stays where it is, as with the real ones. Else the next Space or Enter would press the button again.
        onMouseDown={(event) => event.preventDefault()}
      >
        <button type="button" tabIndex={-1} className={button} aria-label="Minimize" title="Minimize" onClick={() => void windowAction("minimize")}>
          <svg {...glyph}>
            <path d="M0 5.5h10" />
          </svg>
        </button>
        <button
          ref={maximize}
          type="button"
          tabIndex={-1}
          className={cn(button, look.over && "bg-accent text-foreground", look.pressed && "opacity-70")}
          data-over={look.over || undefined}
          aria-label={state.maximized ? "Restore" : "Maximize"}
          title={state.maximized ? "Restore" : "Maximize"}
          onClick={() => void windowAction("toggleMaximize")}
        >
          <svg {...glyph}>{state.maximized ? <path d="M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z" /> : <path d="M.5.5h9v9h-9z" />}</svg>
        </button>
        <button
          type="button"
          tabIndex={-1}
          className={cn(button, "hover:bg-[#c42b1c] hover:text-white")}
          aria-label="Close"
          title="Close"
          onClick={() => void windowAction("close")}
        >
          <svg {...glyph}>
            <path d="M0 0l10 10M10 0L0 10" />
          </svg>
        </button>
      </div>
    </div>,
    document.body,
  );
}
