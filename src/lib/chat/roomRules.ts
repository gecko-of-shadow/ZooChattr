import type { RoomState } from "@/lib/twitch/types";

/** What a channel asks of you before you can chat there. `short` is for a message box with little room. */
export interface RoomRule {
  kind: "emotes" | "subs" | "followers" | "slow";
  label: string;
  short: string;
}

/** 600 -> "10m", 90 -> "90s", 7200 -> "2h": as short as it gets without rounding. */
export function shortTime(seconds: number): string {
  for (const [size, unit] of [[86_400, "d"], [3_600, "h"], [60, "m"]] as const) {
    if (seconds >= size && seconds % size === 0) return `${seconds / size}${unit}`;
  }
  return `${seconds}s`;
}

export function roomRules(room: RoomState | undefined): RoomRule[] {
  const rules: RoomRule[] = [];
  if (!room) return rules;
  if (room.emoteOnly) rules.push({ kind: "emotes", label: "Emote-only", short: "emotes" });
  if (room.subsOnly) rules.push({ kind: "subs", label: "Subscribers only", short: "subs" });
  const minutes = room.followersOnly;
  if (minutes === 0) rules.push({ kind: "followers", label: "Followers only", short: "follow" });
  else if (minutes !== undefined && minutes > 0) rules.push({ kind: "followers", label: `Followers (${minutes}m+)`, short: shortTime(minutes * 60) });
  if (room.slow) rules.push({ kind: "slow", label: `Slow mode ${room.slow}s`, short: shortTime(room.slow) });
  return rules;
}
