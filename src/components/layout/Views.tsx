import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { AlertTriangle, Link2, Minus, MoreHorizontal, RotateCw, UserRoundX } from "lucide-react";
import { ChatLog } from "@/components/chat/ChatLog";
import { RoomIcons } from "@/components/chat/RoomRules";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Mascot } from "@/components/mascots/Mascot";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { chat } from "@/lib/chat/controller";
import { emoteRegistry } from "@/lib/emotes/registry";
import { liveLabel, shortLiveLabel } from "@/lib/follows";
import { PROVIDER_LABELS, THIRD_PARTY_PROVIDERS, type ProviderStatus } from "@/lib/emotes/types";
import { firstOfBottomRow, packView } from "@/lib/gridLayout";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "@/store/chat";
import { isFeatureOn } from "@/store/settings";
import { closePicker, insertIntoComposer, openPicker, useUi, type PaneTarget } from "@/store/ui";
import { ChannelAvatar } from "./ChannelAvatar";
import { ChannelMenuPopup } from "./ChannelMenu";
import { TtsToggle } from "./TtsToggle";
import { ChannelPicker } from "./ChannelPicker";
import { beginChannelDrag } from "./gridDrag";
import { MessageBoxPlace } from "./MovingBox";
import { useView, useViewLayout } from "./OneLine";
import { movesWindow } from "./WindowFrame";

function statusText(status: ProviderStatus): string {
  switch (status.state) {
    case "ok":
      return `${status.count} emote${status.count === 1 ? "" : "s"}`;
    case "none":
      return "none for this channel";
    case "loading":
      return "loading…";
    case "error":
      return `unavailable (${status.error})`;
    default:
      return "waiting";
  }
}

/** Re-renders when a channel's (or the global) emotes change, and reads their load status. */
function useEmoteStatus(channel: string) {
  const version = useChat((s) => `${s.emoteVersions[channel] ?? 0}.${s.globalEmoteVersion}`);
  const settings = useChat((s) => s.settings);
  const [, force] = useState(0);
  useEffect(() => force((n) => n + 1), [version]);
  const channelStatus = emoteRegistry.getChannelStatus(channel);
  const globalStatus = emoteRegistry.getGlobalStatus();
  const failing = THIRD_PARTY_PROVIDERS.some(
    (p) => channelStatus?.[p].state === "error" || globalStatus[p].state === "error",
  );
  return { settings, channelStatus, globalStatus, failing };
}

/**
 * A warning beside a chat's name when an emote source failed (not a button: a pane has only "−" and "⋯" there).
 * The full table is "Emote status…" on the channel's right-click menu.
 */
function EmoteStatusNote({ channel }: { channel: string }) {
  const { failing } = useEmoteStatus(channel);
  if (!failing) return null;
  const label = `Emotes in #${channel}: an emote source failed. Right-click the chat's name (or Shift+F10 on its row in the channel picker) for Emote status.`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="zc-emote-note flex shrink-0 items-center text-warn"
      data-testid={`emote-note-${channel}`}
    >
      <AlertTriangle className="size-3" />
    </span>
  );
}

/** Where "Emote status…" opens: at the channel's picker row when the picker is showing it, else at its name. */
function emoteStatusAnchor(channel: string): Element | null {
  const name = CSS.escape(channel);
  return (
    document.querySelector(`[data-picker-row="${name}"]`) ??
    document.querySelector(`[data-testid="grid-header-${name}"]`) ??
    document.querySelector(`[data-single-header="${name}"]`)
  );
}

/** "Emote status…" from a channel's right-click menu (picker row or name): the emote table in a popover. */
export function EmoteStatusPopover() {
  const channel = useUi((s) => s.emoteStatusFor);
  if (!channel || !emoteStatusAnchor(channel)) return null;
  const close = (open: boolean, details: { reason: string }) => {
    if (open) return;
    useUi.setState({ emoteStatusFor: null });
    // No trigger button to return to: Esc puts focus back in the picker's search box, or on the pane's "⋯".
    if (details.reason === "escape-key") {
      const name = CSS.escape(channel);
      const back =
        document.querySelector<HTMLElement>("[data-testid='channel-picker-search']") ??
        document.querySelector<HTMLElement>(`[data-grid-channel="${name}"] [data-pane-return]`) ??
        document.querySelector<HTMLElement>(`[data-single-header="${name}"] [data-pane-return]`);
      requestAnimationFrame(() => back?.focus());
    }
  };
  return (
    <Popover open onOpenChange={close}>
      <PopoverContent anchor={() => emoteStatusAnchor(channel)} align="start" className="w-72 text-xs" data-testid="emote-status">
        <EmoteStatusTable channel={channel} />
      </PopoverContent>
    </Popover>
  );
}

function EmoteStatusTable({ channel }: { channel: string }) {
  const { settings, channelStatus, globalStatus } = useEmoteStatus(channel);
  return (
    <>
      <div className="mb-2 font-semibold">Emotes in #{channel}</div>
      <table className="w-full">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="pb-1 font-medium">Provider</th>
            <th className="pb-1 font-medium">Channel</th>
            <th className="pb-1 font-medium">Global</th>
          </tr>
        </thead>
        <tbody>
          {THIRD_PARTY_PROVIDERS.map((p) => {
            const on = isFeatureOn(settings, channel, p);
            return (
              <tr key={p}>
                <td className="py-0.5 pr-2 font-medium">{PROVIDER_LABELS[p]}</td>
                <td className={cn("py-0.5 pr-2", channelStatus?.[p].state === "error" && "text-warn")}>
                  {!on ? "off here" : channelStatus ? statusText(channelStatus[p]) : "waiting"}
                </td>
                <td className={cn("py-0.5", globalStatus[p].state === "error" && "text-warn")}>
                  {!on ? "off here" : statusText(globalStatus[p])}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-muted-foreground">Twitch emotes always come straight from chat messages.</p>
      <Button size="xs" variant="outline" className="mt-2 gap-1" onClick={() => chat.reloadEmotes(channel)}>
        <RotateCw className="size-3" /> Reload emotes
      </Button>
    </>
  );
}

/** What a channel's log shows before its first message arrives. */
const ChannelPlaceholder = memo(function ChannelPlaceholder({ login, compact = false }: { login: string; compact?: boolean }) {
  const view = useChat(
    useShallow((s) => {
      const channel = s.channels[login];
      if (!channel) return null;
      return { status: channel.status, error: channel.error };
    }),
  );
  if (!view) return null;
  const size = compact ? "size-10" : "size-16";
  if (view.status === "error") {
    return (
      <div className="max-w-sm space-y-3 text-center">
        <Mascot className={cn("mx-auto opacity-60 grayscale", size)} />
        <p className="font-semibold">Couldn't join #{login}</p>
        <p className="text-sm text-muted-foreground">{view.error}</p>
        <Button variant="outline" size="sm" onClick={() => chat.removeChannel(login)}>
          Remove #{login}
        </Button>
      </div>
    );
  }
  if (view.status === "joining") {
    return (
      <div className="space-y-3 text-center">
        <Mascot anim="scurry" className={cn("mx-auto", size)} />
        <p className="text-sm text-muted-foreground">Joining #{login}…</p>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-center">
      <Mascot anim="idle" className={cn("mx-auto", size)} />
      <p className="text-sm text-muted-foreground">
        Connected to #{login}. New messages show up here the moment someone talks.
      </p>
    </div>
  );
});

/** Subscribes to the message list only, so headers and composers stay put while chat arrives. */
function ChannelLog({
  login,
  viewKey,
  label,
  liveRows,
  compactEmpty = false,
}: {
  login: string;
  viewKey: string;
  label: string;
  liveRows?: number;
  compactEmpty?: boolean;
}) {
  const messages = useChat((s) => s.channels[login]?.messages);
  const readMarker = useChat((s) => s.channels[login]?.readMarker);
  const sent = useChat((s) => s.channels[login]?.sent);
  // A fresh function here would redraw every visible row on each incoming line.
  const onNameClick = useCallback((name: string) => insertIntoComposer(`@${name} `, login), [login]);
  if (!messages) return null;
  return (
    <ChatLog
      messages={messages}
      channel={login}
      viewKey={`${viewKey}:${sent}`}
      label={label}
      liveRows={liveRows}
      readMarker={readMarker}
      empty={<ChannelPlaceholder login={login} compact={compactEmpty} />}
      onNameClick={onNameClick}
    />
  );
}

/** Where a pane sits in the grid. The window has no title bar of its own, and no bar at the bottom: panes share those jobs. */
interface PanePlace {
  /** The last of the top row: the window buttons come up over its right end. */
  corner: boolean;
  /** In the bottom row, at its left or right end: the views and the gear are in that pane's line. */
  first: boolean;
  last: boolean;
}

/** "40,302 watching" where it fits, "● 40.3K" in a narrow header (the words stay in the tooltip). */
function LiveCount({ viewers }: { viewers: number | undefined }) {
  if (viewers === undefined) return liveLabel(viewers);
  return (
    <>
      <span className="zc-count-long">{liveLabel(viewers)}</span>
      <span className="zc-count-short items-center gap-1" title={liveLabel(viewers)}>
        <span aria-hidden className="size-1.5 rounded-full bg-live" />
        {shortLiveLabel(viewers)}
        <span className="sr-only"> watching</span>
      </span>
    </>
  );
}

/** The two header buttons every pane has: "−" empties the pane, "⋯" opens its channel picker. */
function PaneButtons({
  pane,
  name,
  testIds,
  onClear,
}: {
  pane: PaneTarget;
  name: string;
  testIds: { clear: string; pick: string };
  onClear: () => void;
}) {
  const open = useUi((s) => s.pickerPane === pane);
  return (
    // Side by side with no gap between them (the owner's choice), right at the header's edge.
    <span className="zc-pane-buttons -mr-0.5 flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon-xs"
        // Touching buttons: the focused one draws on top, so its focus ring isn't hidden by its neighbour.
        className="relative focus-visible:z-10"
        onClick={onClear}
        aria-label={`Clear this pane (#${name} stays in the channel picker)`}
        title="Clear this pane"
        data-testid={testIds.clear}
      >
        <Minus className="size-3.5" />
      </Button>
      <Button
        variant={open ? "secondary" : "ghost"}
        size="icon-xs"
        className="relative focus-visible:z-10"
        onClick={() => (open ? closePicker() : openPicker(pane))}
        aria-label={`Pick a channel for this pane (now #${name})`}
        aria-expanded={open}
        title="Pick a channel"
        data-testid={testIds.pick}
        data-pane-return={String(pane)}
      >
        <MoreHorizontal className="size-3.5" />
      </Button>
    </span>
  );
}

/** An empty pane: one button that opens its channel picker (or the picker itself while it's open). */
function EmptyPaneBody({ pane, testId, hint, place }: { pane: PaneTarget; testId: string; hint?: string; place: PanePlace }) {
  const open = useUi((s) => s.pickerPane === pane);
  const first = useChat((s) => s.settings.channels.length === 0 && Object.keys(s.follows).length === 0);
  return (
    <div
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background"
      data-pane-index={String(pane)}
      data-corner={place.corner || undefined}
      data-bare
    >
      {open ? (
        // Not over the line below: the views and the gear would cover its last row.
        <div className="relative min-h-0 flex-1">
          <ChannelPicker pane={pane} label="Pick a channel for this empty pane" />
        </div>
      ) : (
        <div className="zc-empty flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-y-auto p-4 text-center">
          {/* The theme's animal stays on empty screens (still, no animation: a 9-pane view can have many). */}
          <Mascot className="size-10 opacity-80" />
          <Button variant="outline" size="sm" onClick={() => openPicker(pane)} data-testid={testId} data-pane-return={String(pane)}>
            Pick a channel
          </Button>
          {hint ? <p className="max-w-xs text-xs text-muted-foreground">{hint}</p> : null}
          {first ? (
            <ul className="grid gap-1.5 pt-1 text-left text-xs text-muted-foreground">
              <li className="flex items-center gap-2">
                <Link2 className="size-3.5 shrink-0 text-accent-text" /> In the picker, paste a twitch.tv link, #channel, or just the name.
              </li>
              <li className="flex items-center gap-2">
                <UserRoundX className="size-3.5 shrink-0 text-accent-text" /> No login needed to read. Log in only to chat.
              </li>
            </ul>
          ) : null}
        </div>
      )}
      <div className="zc-line h-8 shrink-0 border-t border-border bg-surface" data-line-left={place.first || undefined} />
    </div>
  );
}

/** Name line of the single view (view 1), under the chat: the channel, its status, the message box, "−" and "⋯". */
function SingleHeader({ login }: { login: string }) {
  const view = useChat(
    useShallow((s) => {
      const channel = s.channels[login];
      return channel ? { displayName: channel.displayName, status: channel.status } : null;
    }),
  );
  const viewers = useChat((s) => (s.live === null ? null : s.live[login]));
  const box = useLineBox(true);
  if (!view) return null;
  return (
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger
        render={
          <div
            className="zc-line flex h-8 shrink-0 items-center gap-2 border-t border-accent-2 bg-surface pr-1 pl-3"
            data-line-left
            data-line-right
            data-has-box={box === "box" || undefined}
            data-testid="single-header"
            data-single-header={login}
            title={`#${view.displayName ?? login}${viewers === undefined || viewers === null ? "" : `, ${liveLabel(viewers)}`}. Right-click: more.`}
          />
        }
      >
        <span className="zc-title flex min-w-0 items-center gap-2">
          <ChannelAvatar login={login} className="zc-picture size-5 shrink-0" />
          <h2 className="zc-name truncate text-sm font-semibold">#{view.displayName ?? login}</h2>
          <span
            className={cn("zc-status truncate text-xs text-muted-foreground", (view.status === "joining" || view.status === "error") && "zc-not-joined")}
            data-testid="single-status"
          >
            {view.status === "joining"
              ? "Joining…"
              : view.status === "error"
                ? "Couldn't join"
                : viewers === null
                  ? "Connected"
                  : liveLabel(viewers)}
          </span>
        </span>
        {box === "box" ? null : <span className="flex-1" />}
        <EmoteStatusNote channel={login} />
        <TtsToggle login={login} name={view.displayName ?? login} />
        <PaneButtons
          pane="single"
          name={view.displayName ?? login}
          testIds={{ clear: "single-clear", pick: "single-pick" }}
          onClear={() => chat.clearSingle()}
        />
        {box ? <MessageBoxPlace /> : null}
      </ContextMenuPrimitive.Trigger>
      <ChannelMenuPopup login={login} joined onClear={() => chat.clearSingle()} />
    </ContextMenuPrimitive.Root>
  );
}

export function FocusedView({ login }: { login: string }) {
  const exists = useChat((s) => s.channels[login] != null);
  const picking = useUi((s) => s.pickerPane === "single");
  if (!exists) return null;
  return (
    <div className="@container/pane flex min-h-0 flex-1 flex-col-reverse" data-pane-index="single" data-corner>
      <SingleHeader login={login} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ChannelLog login={login} viewKey={`focused:${login}`} label="Chat messages" />
        {picking ? <ChannelPicker pane="single" label={`Pick a channel instead of #${login}`} /> : null}
      </div>
    </div>
  );
}

/** View 1 after "−": an empty pane until a channel is picked. */
export function EmptySingleView() {
  return <EmptyPaneBody pane="single" testId="pane-empty-single" place={{ corner: true, first: true, last: true }} />;
}

/**
 * Clicking or tabbing into a pane makes it the focused one, and also the one "under the pointer" that Ctrl+G,
 * Alt+Shift+arrows and Ctrl+K's grid slot use, so keyboard and mouse agree.
 */
function activate(login: string): void {
  chat.setActivePane(login);
  if (useUi.getState().hoveredChannel !== login) useUi.setState({ hoveredChannel: login });
}

/** What the focused chat's line has in it besides its name: the message box, or a small button (log in, leave Read only). */
function useLineBox(here: boolean): "box" | "button" | null {
  return useChat((s) => (!here || s.settings.chromeHidden ? null : s.auth.status === "logged_in" && !s.settings.readOnly ? "box" : "button"));
}

/**
 * One channel's chat inside the grid: its log and its name line (drag to swap, double-click for Single, "−" and "⋯").
 * The one shared message box sits in the focused pane's line and sends there.
 */
function ChatBox({ login, index, place }: { login: string; index: number; place: PanePlace }) {
  const view = useChat(
    useShallow((s) => {
      const channel = s.channels[login];
      if (!channel) return null;
      return { status: channel.status, error: channel.error, displayName: channel.displayName };
    }),
  );
  const active = useChat((s) => s.settings.focused === login);
  const dropTarget = useUi((s) => s.dropTarget);
  const picking = useUi((s) => s.pickerPane === index);
  const viewers = useChat((s) => (s.live === null ? null : s.live[login]));
  const box = useLineBox(active);
  if (!view) return null;

  const name = view.displayName ?? login;
  const joined = view.status !== "error" && view.status !== "joining";
  // Joined: "N watching" / "offline" once live status is known (logged in); otherwise the join state.
  const status =
    view.status === "joining" ? "joining…" : view.status === "error" ? "couldn't join" : viewers === null ? null : <LiveCount viewers={viewers} />;
  const about = `#${name}${viewers === undefined || viewers === null ? "" : `, ${liveLabel(viewers)}`}.`;

  return (
    <section
      aria-label={`#${name} chat${active ? " (focused)" : ""}${view.status === "error" ? `, couldn't join: ${view.error ?? "error"}` : ""}`}
      data-grid-channel={login}
      data-pane-index={index}
      data-active={active || undefined}
      data-corner={place.corner || undefined}
      onPointerEnter={() => useUi.setState({ hoveredChannel: login })}
      // Clicking anywhere in a pane makes it the focused one (the message box sends there). Not what moves the window:
      // that never changes where you're chatting. And not a right-click: it opens the chat's menu, and the message box
      // must not take the name's place first.
      onPointerDownCapture={(event) => (movesWindow(event) || event.button !== 0 ? undefined : activate(login))}
      onFocusCapture={() => activate(login)}
      className={cn(
        "@container/pane relative flex h-full min-h-0 w-full min-w-0 flex-col-reverse bg-background",
        // The focused pane (where the message box sends): a teal frame around the whole pane, drawn on top.
        active &&
          "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:shadow-[inset_0_0_0_2px_var(--zc-accent-2)] before:content-['']",
        // Drop target: an overlay ring drawn on top of the header, log and box (an inset shadow would sit under them).
        dropTarget === login &&
          "after:pointer-events-none after:absolute after:inset-0 after:z-20 after:shadow-[inset_0_0_0_2px_var(--primary)] after:content-['']",
      )}
    >
      <ContextMenuPrimitive.Root>
        <ContextMenuPrimitive.Trigger
          render={
            <header
              className={cn(
                // Dragging it must not select chat text on its way.
                "zc-line flex h-8 shrink-0 cursor-grab items-center gap-2 border-t bg-surface pr-1 pl-3 select-none active:cursor-grabbing",
                // The focused pane: a tinted line (and a word for screen readers in the section name).
                active ? "border-accent-2 bg-accent-2/20" : "border-border",
              )}
              data-line-left={place.first || undefined}
              data-line-right={place.last || undefined}
              data-has-box={box === "box" || undefined}
              data-testid={`grid-header-${login}`}
              onPointerDown={(event) => beginChannelDrag(event, login, "box")}
              onMouseDown={(event) => beginChannelDrag(event, login, "box")}
              onDoubleClick={(event) => {
                if (event.target instanceof Element && event.target.closest("button")) return;
                chat.focus(login);
              }}
              title={`${about} Drag to swap. Double-click to open alone. Right-click: more.`}
            />
          }
        >
          {/* Same picture as in the single view and the picker, so a pane is easy to match to its avatar. */}
          {/* The name comes first: what doesn't fit beside it goes to a second line, which this one-line box cuts off.
              Only a chat that isn't joined says so in full, and its name gives way. */}
          <span className={cn("zc-title flex h-full min-w-0 flex-1 items-center gap-x-2 overflow-hidden", joined && "flex-wrap content-start")}>
            <span className={cn("flex h-full max-w-full items-center gap-2", joined ? "min-w-0" : "min-w-5")}>
              <ChannelAvatar login={login} className="zc-picture size-5 shrink-0 text-[10px]" />
              {/* The focused pane's name is full strength; the others step back, so the send target reads at a glance. */}
              <h2 className={cn("zc-name min-w-0 truncate text-[13px] font-semibold", !active && "text-muted-foreground")}>#{name}</h2>
            </span>
            {status ? (
              <span
                className={cn(
                  "zc-status flex h-full shrink-0 items-center text-xs whitespace-nowrap",
                  view.status === "error" ? "text-danger-text" : "text-muted-foreground",
                  !joined && "zc-not-joined",
                )}
                title={view.error}
                data-testid={`grid-status-${login}`}
              >
                {status}
              </span>
            ) : null}
            {joined ? (
              <span className="zc-rules flex h-full shrink-0 items-center gap-2">
                <RoomIcons login={login} />
              </span>
            ) : null}
          </span>
          <EmoteStatusNote channel={login} />
          <TtsToggle login={login} name={name} />
          <PaneButtons
            pane={index}
            name={name}
            testIds={{ clear: `pane-clear-${index}`, pick: `pane-pick-${index}` }}
            onClear={() => chat.hideFromGrid(login)}
          />
          {/* After the buttons for the Tab key: the box only comes here once the keyboard is on one of them. On screen it
              stands before them (index.css). */}
          {box ? <MessageBoxPlace /> : null}
        </ContextMenuPrimitive.Trigger>
        <ChannelMenuPopup login={login} joined onClear={() => chat.hideFromGrid(login)} />
      </ContextMenuPrimitive.Root>
      {/* h-full chain matters: without a definite height the absolute ChatLog collapses to 0 (composer-only pane). */}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" data-testid={`grid-log-${login}`}>
        <ChannelLog
          login={login}
          viewKey={`box:${login}`}
          label={`#${login} messages`}
          liveRows={120}
          compactEmpty
        />
        {picking ? <ChannelPicker pane={index} label={`Pick a channel for this pane instead of #${name}`} /> : null}
      </div>
    </section>
  );
}

/** A pane with no channel: emptied with "−", or a view with more panes than channels. */
function EmptyPane({ index, place }: { index: number; place: PanePlace }) {
  const parked = useChat((s) => s.settings.gridParked.length);
  return (
    <EmptyPaneBody
      pane={index}
      testId={`pane-empty-${index}`}
      place={place}
      hint={
        parked > 0
          ? `${parked} channel${parked === 1 ? "" : "s"} set aside from a bigger view: pick that view again at the bottom left to bring ${parked === 1 ? "it" : "them"} back.`
          : undefined
      }
    />
  );
}

/** Panes smaller than this have no room for a channel picker: it opens over all the chats (index.css). */
const SMALL_WIDTH = 240;
const SMALL_HEIGHT = 220;
/** An empty pane this low shows only its button. */
const TINY_HEIGHT = 130;

/** The grid views (2, 3, 4, 6, 9 panes): pinned channels in a fixed packing, empty panes after them. All of them are always in view. */
export function GridView() {
  const panes = useChat((s) => s.settings.gridChannels);
  const view = useView();
  const layout = packView(view, useViewLayout((l) => l.columns));
  const low = useUi((s) => s.gridHeight / layout.rows < SMALL_HEIGHT);
  const small = useViewLayout((l, width) => width / l.columns < SMALL_WIDTH) || low;
  const tiny = useUi((s) => s.gridHeight / layout.rows < TINY_HEIGHT);
  const canvas = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const read = () => {
      const { height, bottom } = el.getBoundingClientRect();
      // A notice can lie under the chats: a picker over all of them ends above it (index.css).
      el.style.setProperty("--under-chats", `${window.innerHeight - bottom}px`);
      useUi.setState({ gridHeight: height });
    };
    // The first time at once, or the first frame shows another layout.
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const place = (index: number): PanePlace => ({
    corner: index === layout.columns - 1,
    first: index === firstOfBottomRow(layout),
    last: index === view - 1,
  });
  // Panes keep their place: "" is a pane emptied with "−".
  const shown = panes.slice(0, view);
  const empty = Math.max(0, view - shown.length);

  return (
    <div ref={canvas} data-testid="grid-canvas" className="min-h-0 flex-1 overflow-hidden bg-gap">
      <div
        className="zc-pane-grid grid h-full w-full"
        data-grid-rows={layout.rows}
        data-grid-last={layout.lastSpan}
        data-small={small || undefined}
        data-tiny={tiny || undefined}
        style={{
          gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
        }}
        data-testid="chat-grid"
        data-grid-cols={layout.columns}
        data-view={view}
      >
        {shown.map((login, i) =>
          login ? (
            // One pane that can't be drawn leaves the others alone.
            <ErrorBoundary key={login} message={`#${login} can't be shown right now.`} onClear={() => chat.hideFromGrid(login)} clearLabel="Clear this pane">
              <ChatBox login={login} index={i} place={place(i)} />
            </ErrorBoundary>
          ) : (
            <EmptyPane key={`empty-${i}`} index={i} place={place(i)} />
          ),
        )}
        {Array.from({ length: empty }, (_, i) => (
          <EmptyPane key={`empty-${shown.length + i}`} index={shown.length + i} place={place(shown.length + i)} />
        ))}
      </div>
    </div>
  );
}
