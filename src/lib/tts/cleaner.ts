import type { Fragment } from "@/lib/chat/tokenize";
import type { ChatMessage } from "@/lib/twitch/types";

/** How a live chat line becomes spoken text (`specs/tts-chirp3hd.md` T3). */
export interface TtsFormatOptions {
  sayUsername: boolean;
  skipEmotes: boolean;
  skipLinks: boolean;
  skipCommands: boolean;
  skipOwn: boolean;
  maxChars: number;
  sameSpeakerWindowMs: number;
  /** Lowercase logins that are never read. */
  ignoredUsers: readonly string[];
}

export const DEFAULT_MAX_CHARS = 300;
export const SAME_SPEAKER_WINDOW_MS = 15_000;
export const DEFAULT_IGNORED_USERS = ["streamelements", "nightbot", "streamlabs", "moobot", "fossabot", "wizebot"];

export const DEFAULT_FORMAT_OPTIONS: TtsFormatOptions = {
  sayUsername: true,
  skipEmotes: true,
  skipLinks: true,
  skipCommands: true,
  skipOwn: true,
  maxChars: DEFAULT_MAX_CHARS,
  sameSpeakerWindowMs: SAME_SPEAKER_WINDOW_MS,
  ignoredUsers: DEFAULT_IGNORED_USERS,
};

const URL_RE = /(?:https?:\/\/\S+|\bwww\.\S+)/gi;

/** Stable key for the voice pool and same-speaker check: the user id, else the lowercase login. */
export function speakerKey(message: Pick<ChatMessage, "userId" | "login">): string {
  return message.userId?.trim() || (message.login ?? "").trim().toLowerCase();
}

export interface PreviousSpeaker {
  key: string;
  at: number;
}

/**
 * Spoken text for a live line, or null when it should not be read. `fragments` is the line as
 * the chat shows it (emotes already found), so emotes are skipped without breaking words.
 */
export function formatForTts(
  message: ChatMessage,
  fragments: readonly Fragment[],
  options: TtsFormatOptions,
  own: { login?: string; userId?: string } = {},
  previous?: PreviousSpeaker | null,
  now: number = Date.now(),
): string | null {
  if (message.kind !== "chat" && message.kind !== "action") return null;
  if (message.deleted) return null;

  const login = (message.login ?? "").trim().toLowerCase();
  if (options.skipOwn) {
    if (message.self) return null;
    if (own.userId && message.userId === own.userId) return null;
    if (own.login && login === own.login.trim().toLowerCase()) return null;
  }
  if (login && options.ignoredUsers.some((u) => u.trim().toLowerCase() === login)) return null;

  let raw = "";
  let afterEmote = false;
  const append = (part: string, separate: boolean) => {
    if (!part) return;
    if (separate && raw && !/\s$/.test(raw) && !/^\s/.test(part)) raw += " ";
    raw += part;
  };
  for (const fragment of fragments) {
    switch (fragment.type) {
      case "emote":
        if (!options.skipEmotes) append(fragment.emote.name, true);
        afterEmote = true;
        continue;
      case "link":
        if (!options.skipLinks) append(fragment.text, afterEmote);
        else raw += " ";
        afterEmote = false;
        continue;
      case "mention":
        append(fragment.text, afterEmote);
        afterEmote = false;
        continue;
      case "text":
        append(fragment.text, afterEmote);
        afterEmote = false;
        continue;
    }
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (options.skipCommands && trimmed.startsWith("!")) return null;
  const withoutLinks = options.skipLinks ? trimmed.replace(URL_RE, " ") : trimmed;
  const collapsed = withoutLinks.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  const body = truncateCleanly(collapsed, Math.max(1, options.maxChars));

  const sameSpeaker =
    previous != null &&
    previous.key === speakerKey(message) &&
    now - previous.at >= 0 &&
    now - previous.at <= options.sameSpeakerWindowMs;
  if (!options.sayUsername || sameSpeaker) return body;

  const name = (message.displayName ?? "").trim() || (message.login ?? "").trim();
  if (!name) return body;
  return message.kind === "action" ? `${name} ${body}` : `${name} says ${body}`;
}

export function truncateCleanly(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (/\s/.test(text[maxChars])) return text.slice(0, maxChars).trimEnd();
  const slice = text.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  return lastSpace > 0 ? slice.slice(0, lastSpace).trimEnd() : slice;
}
