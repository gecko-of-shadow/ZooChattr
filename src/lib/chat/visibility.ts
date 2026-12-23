import type { ViewMode } from "@/store/settings";

/**
 * A channel is on screen only in the view the user is actually looking at.
 * Grid mode shows `gridChannels` only. The last focused name must not count
 * once the grid is up, or a channel tucked off the grid never gains unread.
 */
export function channelOnScreen(
  mode: ViewMode,
  focused: string | null,
  gridChannels: readonly string[],
  channel: string,
): boolean {
  if (mode === "grid") return gridChannels.includes(channel);
  return focused === channel;
}

/** Mentions in the chats that aren't on screen, and which of those has the most. Null when there are none. */
export function mentionsElsewhere(
  mode: ViewMode,
  focused: string | null,
  gridChannels: readonly string[],
  channels: Readonly<Record<string, { mentions: number }>>,
): { total: number; chats: number; top: string } | null {
  let total = 0;
  let chats = 0;
  let top = "";
  for (const [name, { mentions }] of Object.entries(channels)) {
    if (mentions === 0 || channelOnScreen(mode, focused, gridChannels, name)) continue;
    total += mentions;
    chats++;
    if (!top || mentions > channels[top].mentions) top = name;
  }
  return chats > 0 ? { total, chats, top } : null;
}

/**
 * Opening a channel from the grid drops the "new since you left" divider only
 * when that channel was already on the grid. An off-grid channel keeps the
 * marker from when you left it.
 */
export function readMarkerAfterFocus(
  fromGrid: boolean,
  wasOnGrid: boolean,
  marker: string | undefined,
): string | undefined {
  return fromGrid && wasOnGrid ? undefined : marker;
}
