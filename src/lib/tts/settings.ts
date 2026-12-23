import { normalizeChannelName } from "@/lib/twitch/messages";
import { cleanChatterVoices, type ChatterVoice } from "./chatterVoices";
import { DEFAULT_IGNORED_USERS, DEFAULT_MAX_CHARS } from "./cleaner";
import type { TtsQueueMode } from "./queue";
import { cleanMonthlyLimit, DEFAULT_MONTHLY_LIMIT } from "./usage";
import { DEFAULT_VOICE, validVoice } from "./voices";

/** Text to speech preferences. The Google key is in the credential store, never here. */
export interface TtsSettings {
  /** Master switch. Off: nothing is read, the speaker buttons hide. */
  enabled: boolean;
  /** Channels whose live chat is read aloud (the speaker button on each chat's header). */
  channels: string[];
  /** `unique`: each chatter gets its own voice. `single`: everyone uses `voice`. */
  voiceMode: "unique" | "single";
  voice: string;
  /** Google speakingRate, 0.5..2. */
  rate: number;
  /** 0..1 */
  volume: number;
  sayUsername: boolean;
  skipEmotes: boolean;
  skipLinks: boolean;
  skipCommands: boolean;
  skipOwn: boolean;
  maxChars: number;
  queueMode: TtsQueueMode;
  ignoredUsers: string[];
  chatterVoices: ChatterVoice[];
  /** Most characters sent to Google in a calendar month. 0: no limit. */
  monthlyLimit: number;
}

export const TTS_RATE_MIN = 0.5;
export const TTS_RATE_MAX = 2;
export const TTS_MAX_CHARS_MIN = 20;
export const TTS_MAX_CHARS_MAX = 500;

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  enabled: false,
  channels: [],
  voiceMode: "unique",
  voice: DEFAULT_VOICE,
  rate: 1,
  volume: 1,
  sayUsername: true,
  skipEmotes: true,
  skipLinks: true,
  skipCommands: true,
  skipOwn: true,
  maxChars: DEFAULT_MAX_CHARS,
  queueMode: "queue",
  ignoredUsers: DEFAULT_IGNORED_USERS,
  chatterVoices: [],
  monthlyLimit: DEFAULT_MONTHLY_LIMIT,
};

const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

function clampNumber(value: unknown, min: number, max: number, fallback: number, step = 0.05): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n / step) * step));
}

function cleanLogins(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const out = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const login = entry.trim().replace(/^@/, "").toLowerCase();
    if (login) out.add(login);
    if (out.size >= 200) break;
  }
  return [...out];
}

export function sanitizeTtsSettings(raw: unknown): TtsSettings {
  const input = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_TTS_SETTINGS;
  const channels: string[] = [];
  if (Array.isArray(input.channels)) {
    for (const entry of input.channels) {
      const name = typeof entry === "string" ? normalizeChannelName(entry) : null;
      if (name && !channels.includes(name)) channels.push(name);
    }
  }
  return {
    enabled: bool(input.enabled, d.enabled),
    channels,
    voiceMode: input.voiceMode === "single" ? "single" : "unique",
    voice: validVoice(input.voice),
    rate: clampNumber(input.rate, TTS_RATE_MIN, TTS_RATE_MAX, d.rate),
    volume: clampNumber(input.volume, 0, 1, d.volume),
    sayUsername: bool(input.sayUsername, d.sayUsername),
    skipEmotes: bool(input.skipEmotes, d.skipEmotes),
    skipLinks: bool(input.skipLinks, d.skipLinks),
    skipCommands: bool(input.skipCommands, d.skipCommands),
    skipOwn: bool(input.skipOwn, d.skipOwn),
    maxChars: Math.round(clampNumber(input.maxChars, TTS_MAX_CHARS_MIN, TTS_MAX_CHARS_MAX, d.maxChars, 1)),
    queueMode: input.queueMode === "latest" ? "latest" : "queue",
    ignoredUsers: cleanLogins(input.ignoredUsers, d.ignoredUsers),
    chatterVoices: cleanChatterVoices(input.chatterVoices),
    monthlyLimit: cleanMonthlyLimit(input.monthlyLimit),
  };
}
