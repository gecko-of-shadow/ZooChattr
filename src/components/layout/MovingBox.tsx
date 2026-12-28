import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Composer } from "@/components/chat/Composer";
import { ANCHOR_MOVED } from "@/components/chat/useAnchorAbove";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { isNarrow, nameFits } from "@/lib/gridLayout";
import { useTheme } from "@/lib/useTheme";
import { useWindowSize } from "@/lib/useWindowSize";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";
import { useUi } from "@/store/ui";
import { beginChannelDrag } from "./gridDrag";
import { ChannelAvatar } from "./ChannelAvatar";
import { useView, useViewLayout } from "./OneLine";

/**
 * There is one message box. It lives in this element, which moves into the name line of the chat you're in, so it keeps
 * its text, its caret and its state.
 */
const boxHome = typeof document === "undefined" ? null : document.createElement("div");
// It sits inside the chat's line, whose right-click menu would swallow Paste. Only the text has a menu of its own: the
// rest of the box opens the chat's.
boxHome?.addEventListener("contextmenu", (event) => {
  event.stopPropagation();
  if (event.target instanceof Element && event.target.closest("[data-composer]")) return;
  event.preventDefault();
  const { clientX, clientY } = event;
  boxHome.parentElement?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY, button: 2 }));
});
/** The first press of a double-click, wherever it was. When the box opens after it, something else lies under the second. */
let first = { at: 0, text: false };
/** When the box last opened. */
let opened = 0;
if (boxHome) {
  const onPress = (event: MouseEvent) => {
    if (event.detail === 1) first = { at: performance.now(), text: event.target instanceof Element && event.target.matches("[data-composer]") };
  };
  document.addEventListener("mousedown", onPress, true);
}
boxHome?.addEventListener("mousedown", (event) => {
  const input = boxHome.querySelector<HTMLInputElement>("[data-composer]");
  if (event.detail === 2 && input && opened > first.at) {
    event.preventDefault();
    if (!first.text) return;
    // The word that the first press was on.
    const at = input.selectionStart ?? 0;
    input.setSelectionRange(input.value.slice(0, at).search(/\S*$/), at + input.value.slice(at).search(/\s|$/));
    return;
  }
  // The caret stays in the text when you press the name, Send or the space beside them. Else the box folds up, and the
  // next click lands on the chat beside it.
  if (event.target instanceof Element && !event.target.closest("[data-composer], [data-testid='channel-switch-unlock']")) event.preventDefault();
});

/** In a window narrower than this, the open box says the chat's name inside, or there would be no room to write. */
const TINY_WINDOW = 384;
/** Less room than this for the text (in its own letter size, about 40 letters): the box takes the line beside it too. */
const SHORT_TEXT = 18;

/** Sent to the box when it has a new place: the parts of the page don't change over in a fixed order. */
const MOVED = "zc-box-moved";

/** Scrolls a long text back to the caret. The browser forgets that place when the box moves or gets narrower. */
function showCaret() {
  const input = document.activeElement;
  if (!(input instanceof HTMLInputElement) || !boxHome?.contains(input)) return;
  const style = getComputedStyle(input);
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return;
  pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const caret = pen.measureText(input.value.slice(0, input.selectionEnd ?? 0)).width;
  const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  if (caret < input.scrollLeft || caret > input.scrollLeft + room) input.scrollLeft = caret - room / 2;
}
if (boxHome) new ResizeObserver(showCaret).observe(boxHome);

/** Who had the keyboard when the box left its place: an element loses it by being moved. */
let holder: { element: HTMLElement; start: number | null; end: number | null } | null = null;

/** The place for the message box in a chat's line. */
export function MessageBoxPlace() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!boxHome) return;
    boxHome.className = "zc-line-box";
    ref.current?.append(boxHome);
    boxHome.dispatchEvent(new Event(MOVED));
    if (holder) {
      const { element, start, end } = holder;
      holder = null;
      element.focus({ preventScroll: true });
      if (element instanceof HTMLInputElement) element.setSelectionRange(start, end);
      showCaret();
    }
    return () => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || !boxHome.contains(element)) return;
      const input = element instanceof HTMLInputElement ? element : null;
      holder = { element, start: input?.selectionStart ?? null, end: input?.selectionEnd ?? null };
      // The next place takes it over right away. Without one, there is nothing to give it back to.
      window.setTimeout(() => (holder = null));
    };
  }, []);
  return <span ref={ref} className="zc-line-place flex h-full min-w-0 flex-1 items-center" data-no-drag />;
}

/** Whether you're writing: the caret is in the box, or in a menu of the box. `state` changes when the box itself does. */
function useWriting(state: string): boolean {
  const [writing, setWriting] = useState(false);
  useLayoutEffect(() => {
    if (!boxHome) return;
    let timer = 0;
    const look = (arrived = false) => {
      // Not while a button is down: the text would move away from the pointer in the middle of a click. But a box that
      // comes to another chat closes at once: open, it would lie over the button you're pressing there.
      if (!arrived && document.documentElement.matches(":active")) {
        timer = window.setTimeout(look, 30);
        return;
      }
      // One that arrives in the middle of a press stays closed until the button is up, also when the caret came along.
      const pressed = arrived && document.documentElement.matches(":active");
      const active = document.activeElement;
      const mine = !!active && (boxHome.contains(active) || active.closest("[data-testid='spell-menu']") !== null);
      const now = !pressed && boxHome.querySelector("[data-composer]") !== null && (mine || boxHome.querySelector("[aria-expanded='true']") !== null);
      setWriting(now);
      // The emote picker can close without the caret moving.
      if (pressed) timer = window.setTimeout(look, 30);
      else if (now && !mine) timer = window.setTimeout(look, 300);
    };
    const later = () => {
      window.clearTimeout(timer);
      // Clicking a name in chat takes the caret away and gives it back: the box doesn't blink for that.
      timer = window.setTimeout(look, boxHome.contains(document.activeElement) ? 0 : 250);
    };
    // The smiley of a closed box: the box opens with the same click. A moment later, the menu would jump with it.
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-testid='emote-picker-button']")) return;
      setWriting(true);
      later();
    };
    look(true);
    boxHome.addEventListener("click", onClick, true);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      window.clearTimeout(timer);
      boxHome.removeEventListener("click", onClick, true);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
    };
  }, [state]);
  useLayoutEffect(() => {
    boxHome?.toggleAttribute("data-writing", writing);
    if (writing) opened = performance.now();
  }, [writing]);
  return writing;
}

/** What is in the message box. Mounted once, beside the chats, wherever the box is. */
export function MovingBox({ channel }: { channel: string }) {
  const readOnly = useChat((s) => s.settings.readOnly);
  const auth = useChat((s) => s.auth.status);
  const name = useChat((s) => s.channels[channel]?.displayName ?? channel);
  const failed = useChat((s) => s.channels[channel]?.status === "error");
  const view = useView();
  const order = useChat((s) => s.settings.gridChannels.join());
  const index = useChat((s) => (s.settings.mode === "focused" ? 0 : s.settings.gridChannels.indexOf(channel)));
  const named = useViewLayout((layout, width) => nameFits(layout, width, index));
  const narrow = useWindowSize(isNarrow);
  const tiny = useWindowSize((width) => width < TINY_WINDOW);
  const verb = useTheme().sendVerb;
  const writing = useWriting(`${channel} ${auth} ${readOnly}`);
  // While you write, the box takes the whole line, and a short one's neighbour too. In a narrow window it covers all of the
  // window's line. At once and not when the text gets long, or the text would jump while you type.
  const wide = writing && (view > 1 || narrow);
  // The chat's name stands there once: beside the box, or in it. One chat alone in a window with room gives its place to the text while you write.
  const beside = wide ? !tiny : named && !(view === 1 && writing);

  useLayoutEffect(() => {
    if (!boxHome || !wide) return;
    let watched: (Element | null)[] = [];
    const place = () => {
      const pane = boxHome.parentElement?.closest("[data-pane-index]") ?? null;
      const input = boxHome.querySelector<HTMLElement>("[data-composer]");
      // The input too: a rule like slow mode can come while you write, and takes room from the text.
      if (pane !== watched[0] || input !== watched[1]) {
        watched = [pane, input];
        watch.disconnect();
        for (const element of watched) if (element) watch.observe(element);
      }
      boxHome.classList.toggle("zc-line-box-wide", pane !== null);
      if (!pane) return;
      const rect = pane.getBoundingClientRect();
      const first = rect.left < 4;
      const last = rect.right > window.innerWidth - 4;
      // Not the window's edge: a notice can lie under the chats.
      const area = pane.closest("[data-testid='grid-canvas']")?.getBoundingClientRect().bottom ?? window.innerHeight;
      const bottom = rect.bottom > area - 4;
      const lie = (more: number) => {
        const from = first ? 0 : rect.left - more;
        const to = last ? 0 : window.innerWidth - rect.right - (first ? more : 0);
        Object.assign(boxHome.style, {
          bottom: `${window.innerHeight - rect.bottom}px`,
          // In the bottom row it leaves the views and the gear free.
          left: bottom && from < 4 ? "var(--line-left)" : `${from}px`,
          right: bottom && to < 4 ? "var(--line-right)" : `${to}px`,
        });
      };
      if (narrow) Object.assign(boxHome.style, { bottom: `${window.innerHeight - rect.bottom}px`, left: "0px", right: "0px" });
      else lie(0);
      if (!narrow && (!input || input.offsetWidth < SHORT_TEXT * parseFloat(getComputedStyle(input).fontSize))) lie(rect.width);
      // Where its own chat is above it: a reply lies there, and not over the chat beside it.
      const box = boxHome.getBoundingClientRect();
      boxHome.style.setProperty("--own-left", `${rect.left - box.left}px`);
      boxHome.style.setProperty("--own-right", `${box.right - rect.right}px`);
      window.dispatchEvent(new Event(ANCHOR_MOVED));
    };
    const watch = new ResizeObserver(place);
    place();
    boxHome.addEventListener(MOVED, place);
    window.addEventListener("resize", place);
    return () => {
      watch.disconnect();
      boxHome.removeEventListener(MOVED, place);
      window.removeEventListener("resize", place);
      boxHome.classList.remove("zc-line-box-wide");
      boxHome.removeAttribute("style");
    };
  }, [wide, narrow, channel, view, order]);

  // The first click on another chat's name brings the box there, under the pointer. The second still means "open alone".
  useEffect(() => {
    if (!boxHome || view === 1) return;
    const arrived = performance.now();
    const onClick = (event: MouseEvent) => {
      if (event.detail !== 2 || performance.now() - arrived > 600) return;
      event.preventDefault();
      event.stopPropagation();
      chat.focus(channel);
    };
    boxHome.addEventListener("click", onClick, true);
    return () => boxHome.removeEventListener("click", onClick, true);
  }, [channel, view]);

  if (!boxHome) return null;
  return createPortal(
    <>
      {wide ? (
        <span
          className={cn("flex h-full shrink-0 items-center gap-2 pl-2.5 text-[13px] font-semibold", view > 1 && "cursor-grab active:cursor-grabbing")}
          title={view > 1 ? `#${name}. Drag to swap chats. Double-click to open alone. Right-click: more.` : `#${name}. Right-click: more.`}
          // One chat alone has nothing to swap with.
          {...(view > 1 && {
            "data-drag": true,
            onPointerDown: (event: ReactPointerEvent) => beginChannelDrag(event, channel, "box"),
            onMouseDown: (event: ReactMouseEvent) => beginChannelDrag(event, channel, "box"),
            onDoubleClick: () => {
              if (opened < first.at) chat.focus(channel);
            },
          })}
        >
          <ChannelAvatar login={channel} className="size-5 text-[10px]" />
          {tiny ? null : `#${name}`}
          {failed && !tiny ? <span className="text-xs font-normal text-danger-text">couldn't join</span> : null}
        </span>
      ) : null}
      <ErrorBoundary message="The message box can't be shown right now." compact resetKey={channel}>
        {readOnly ? (
          <Button
            variant="secondary"
            size="sm"
            className="h-6.5"
            onClick={() => chat.updateSettings({ readOnly: false })}
            title="The message box is hidden. Click here (or Ctrl+Shift+R) to show it again."
            data-testid="line-read-only"
          >
            Read only
          </Button>
        ) : auth !== "logged_in" ? (
          <Button size="sm" className="h-6.5" onClick={() => useUi.setState({ loginOpen: true })} disabled={auth === "booting"} data-testid="login-prompt">
            <span>
              Log in<span className="zc-login-more"> to chat</span>
            </span>
          </Button>
        ) : (
          <Composer channel={channel} hint={beside ? `${verb} a message` : `#${name}`} />
        )}
      </ErrorBoundary>
    </>,
    boxHome,
  );
}
