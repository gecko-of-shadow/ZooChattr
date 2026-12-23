/** Characters sent to Google for speech, per calendar month ("2026-12"). Google's free amount and its bill go by the month. */
export type TtsUsage = Record<string, number>;

/** Google's free amount for Chirp 3 HD voices (cloud.google.com/text-to-speech/pricing, December 2026). */
export const DEFAULT_MONTHLY_LIMIT = 1_000_000;
export const MONTHLY_LIMIT_MAX = 1_000_000_000;
/** What a key check says (CHECK_TEXT in src-tauri/src/tts.rs). */
export const KEY_CHECK_TEXT = "ZooChattr voice ready";
/** The Rust side cuts a text there (MAX_TEXT_CHARS in src-tauri/src/tts.rs). */
const MAX_SENT_CHARACTERS = 1000;
const MAX_MONTHS = 12;

/** Every month has its own count, so a PC clock that is wrong for a while can't overwrite the real month's. */
export function usageMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** Characters of `text` that go to Google. It counts all of them, spaces and line breaks too. */
export function sentCharacters(text: string): number {
  return Math.min(MAX_SENT_CHARACTERS, Array.from(text.trim()).length);
}

/** Adds to a month's count (or takes back what was never sent). Past a year of months, the oldest other one goes. */
export function addUsage(usage: TtsUsage, month: string, characters: number): TtsUsage {
  const next = { ...usage, [month]: Math.max(0, (usage[month] ?? 0) + characters) };
  const others = Object.keys(next).filter((m) => m !== month).sort();
  for (const oldest of others.slice(0, Math.max(0, others.length + 1 - MAX_MONTHS))) delete next[oldest];
  return next;
}

export function sanitizeTtsUsage(raw: unknown): TtsUsage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const usage: TtsUsage = {};
  for (const [month, count] of Object.entries(raw)) {
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month) && Number.isSafeInteger(count) && count > 0) usage[month] = count;
  }
  return usage;
}

/** Only a real 0 means no limit. Junk gets the default. */
export function cleanMonthlyLimit(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return DEFAULT_MONTHLY_LIMIT;
  return Math.min(MONTHLY_LIMIT_MAX, value as number);
}

/** `1000000` as `1,000,000`. */
export function formatCharacters(count: number): string {
  return count.toLocaleString("en-CA");
}

/** What was typed as the limit, with or without commas. Null when it isn't a whole number. */
export function parseMonthlyLimit(text: string): number | null {
  const digits = text.replace(/[\s,]/g, "");
  return /^\d+$/.test(digits) ? Math.min(MONTHLY_LIMIT_MAX, Number(digits)) : null;
}
