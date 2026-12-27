import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Composer } from "@/components/chat/Composer";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { nameFits, viewColumns, viewForSlots } from "@/lib/gridLayout";
import { useTheme } from "@/lib/useTheme";
import { useWindowSize } from "@/lib/useWindowSize";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";
import { useUi } from "@/store/ui";
import { ChannelAvatar } from "./ChannelAvatar";

/**
 * There is one message box. It lives in this element, which moves into the name line of the chat you're in (or into the
 * bottom bar of a small window), so it keeps its text, its caret and its state.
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

/** A box shorter than this (px) leaves too little room for the text beside the chat's name and rules: it takes the line beside it too. */
const SHORT_LINE = 440;

/** Sent to the box when it has a new place: the parts of the page don't change over in a fixed order. */
const MOVED = "zc-box-moved";

/** Who had the keyboard when the box left its place: an element loses it by being moved. */
let holder: { element: HTMLElement; start: number | null; end: number | null } | null = null;

/** The place for the message box: in a chat's line, or in the bottom bar. */
export function MessageBoxPlace({ bar = false }: { bar?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!boxHome) return;
    boxHome.className = bar ? "flex min-w-0 flex-1" : "zc-line-box";
    ref.current?.append(boxHome);
    boxHome.dispatchEvent(new Event(MOVED));
    if (holder) {
      const { element, start, end } = holder;
      holder = null;
      element.focus({ preventScroll: true });
      if (element instanceof HTMLInputElement) element.setSelectionRange(start, end);
    }
    return () => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || !boxHome.contains(element)) return;
      const input = element instanceof HTMLInputElement ? element : null;
      holder = { element, start: input?.selectionStart ?? null, end: input?.selectionEnd ?? null };
      // The next place takes it over right away. Without one, there is nothing to give it back to.
      window.setTimeout(() => (holder = null));
    };
  }, [bar]);
  return <span ref={ref} className={cn("flex min-w-0 flex-1", !bar && "zc-line-place h-full items-center")} data-no-drag />;
}

/** Whether you're writing: the caret is in the box, or in a menu of the box. `state` changes when the box itself does. */
function useWriting(state: string): boolean {
  const [writing, setWriting] = useState(false);
  useLayoutEffect(() => {
    if (!boxHome) return;
    let timer = 0;
    const look = () => {
      // Not while the button is down: the text would move away from the pointer in the middle of a click.
      if (boxHome.matches(":active")) {
        timer = window.setTimeout(look, 30);
        return;
      }
      const active = document.activeElement;
      const mine = !!active && (boxHome.contains(active) || active.closest("[data-testid='spell-menu']") !== null);
      const now = boxHome.querySelector("[data-composer]") !== null && (mine || boxHome.querySelector("[aria-expanded='true']") !== null);
      setWriting(now);
      // The emote picker can close without the caret moving.
      if (now && !mine) timer = window.setTimeout(look, 300);
    };
    const later = () => {
      window.clearTimeout(timer);
      // Clicking a name in chat takes the caret away and gives it back: the box doesn't blink for that.
      timer = window.setTimeout(look, boxHome.contains(document.activeElement) ? 0 : 250);
    };
    look();
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      window.clearTimeout(timer);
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

/** What is in the message box. Mounted once, beside the chats, wherever the box is: `line` for a chat's line. */
export function MovingBox({ channel, line }: { channel: string; line: boolean }) {
  const readOnly = useChat((s) => s.settings.readOnly);
  const auth = useChat((s) => s.auth.status);
  const name = useChat((s) => s.channels[channel]?.displayName ?? channel);
  const failed = useChat((s) => s.channels[channel]?.status === "error");
  const view = useChat((s) => (s.settings.mode === "focused" ? 1 : viewForSlots(s.settings.gridSlots)));
  const order = useChat((s) => s.settings.gridChannels.join());
  const index = useChat((s) => (s.settings.mode === "focused" ? 0 : s.settings.gridChannels.indexOf(channel)));
  const named = useWindowSize((width) => nameFits(view, width, index));
  const verb = useTheme().sendVerb;
  const writing = useWriting(`${channel} ${line} ${auth} ${readOnly}`);
  // While you write, the box takes the whole line, and a short one's neighbour too. At once and not when the text gets
  // long, or the text would jump while you type.
  const wide = line && writing && viewColumns(view) > 1;
  // The chat's name stands there once: beside the box, or in it. One chat alone gives its place to the text while you write.
  const beside = wide || (named && !(view === 1 && writing));

  useLayoutEffect(() => {
    if (!boxHome || !wide) return;
    let pane: Element | null = null;
    const place = () => {
      const now = boxHome.parentElement?.closest("[data-pane-index]") ?? null;
      if (now !== pane) {
        pane = now;
        watch.disconnect();
        if (pane) watch.observe(pane);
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
      lie(0);
      if (boxHome.offsetWidth < SHORT_LINE) lie(rect.width);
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
  }, [wide, channel, view, order]);

  // The first click on another chat's name brings the box there, under the pointer. The second still means "open alone".
  useEffect(() => {
    if (!boxHome || !line || view === 1) return;
    const arrived = performance.now();
    const onClick = (event: MouseEvent) => {
      if (event.detail !== 2 || performance.now() - arrived > 600) return;
      event.preventDefault();
      event.stopPropagation();
      chat.focus(channel);
    };
    boxHome.addEventListener("click", onClick, true);
    return () => boxHome.removeEventListener("click", onClick, true);
  }, [channel, line, view]);

  if (!boxHome) return null;
  return createPortal(
    <>
      {wide ? (
        <span
          className="flex shrink-0 cursor-default items-center gap-2 pl-2.5 text-[13px] font-semibold"
          title={`#${name}. Double-click to open alone. Right-click: more.`}
          onDoubleClick={() => {
            if (opened < first.at) chat.focus(channel);
          }}
        >
          <ChannelAvatar login={channel} className="size-5 text-[10px]" />#{name}
          {failed ? <span className="text-xs font-normal text-danger-text">couldn't join</span> : null}
        </span>
      ) : null}
      <ErrorBoundary message="The message box can't be shown right now." compact resetKey={channel}>
        {line && readOnly ? (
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
        ) : line && auth !== "logged_in" ? (
          <Button size="sm" className="h-6.5" onClick={() => useUi.setState({ loginOpen: true })} disabled={auth === "booting"} data-testid="login-prompt">
            <span>
              Log in<span className="zc-login-more"> to chat</span>
            </span>
          </Button>
        ) : (
          <Composer channel={channel} hint={line ? (beside ? `${verb} a message` : `#${name}`) : undefined} />
        )}
      </ErrorBoundary>
    </>,
    boxHome,
  );
}
