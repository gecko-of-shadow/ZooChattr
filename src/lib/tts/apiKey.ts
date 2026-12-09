/**
 * Pasted-key rules for Chirp 3 HD (`specs/tts-chirp3hd.md` T8). Nothing here returns a character
 * of the key after its public prefix.
 */
export type TtsKeyKind = "cloud" | "gemini" | "unknown";

export const CLOUD_PREFIX = "AIza";
export const GEMINI_PREFIX = "AQ.";

export const GEMINI_KEY_MESSAGE =
  "This is a Gemini (AI Studio) key. Chirp 3 HD needs a Google Cloud API key that starts with AIza. " +
  "Make one in Google Cloud Console > APIs & Services > Credentials.";

export const BAD_CHARACTER_MESSAGE =
  "This key has a character that cannot be in an API key. Copy the key again from Google Cloud Console > " +
  "APIs & Services > Credentials.";

const QUOTES = new Set(['"', "'", "`", "“", "”", "‘", "’"]);
// Whitespace, control characters, and format characters (zero-width, BOM, bidi marks).
const STRIP = /[\s\p{Cc}\p{Cf}]/gu;

/** Removes whitespace, line breaks, control and format characters anywhere, then surrounding quotes. */
export function cleanKey(raw: string): string {
  let s = raw.replace(STRIP, "");
  let start = 0;
  let end = s.length;
  while (start < end && QUOTES.has(s[start])) start++;
  while (end > start && QUOTES.has(s[end - 1])) end--;
  s = s.slice(start, end);
  return s;
}

/** Every character is printable ASCII without the space (`!`..`~`). */
export function hasOnlyKeyCharacters(key: string): boolean {
  return /^[\x21-\x7e]*$/.test(key);
}

export function keyKind(key: string): TtsKeyKind {
  if (key.startsWith(GEMINI_PREFIX)) return "gemini";
  if (key.startsWith(CLOUD_PREFIX)) return "cloud";
  return "unknown";
}

/** "starts with AIza, 39 characters": the public prefix and the length, nothing else. */
export function keyShape(key: string): string {
  const n = key.length;
  const chars = n === 1 ? "1 character" : `${n} characters`;
  switch (keyKind(key)) {
    case "cloud":
      return `starts with ${CLOUD_PREFIX}, ${chars}`;
    case "gemini":
      return `starts with ${GEMINI_PREFIX}, ${chars}`;
    default:
      return n === 0 ? "empty" : `does not start with ${CLOUD_PREFIX}, ${chars}`;
  }
}

const KEY_TYPE_REASONS = new Set(["CREDENTIALS_MISSING", "ACCESS_TOKEN_TYPE_UNSUPPORTED", "CREDENTIAL_TYPE_UNSUPPORTED"]);
const APP_RESTRICTION_REASONS = new Set([
  "API_KEY_ANDROID_APP_BLOCKED",
  "API_KEY_IOS_APP_BLOCKED",
  "API_KEY_HTTP_REFERRER_BLOCKED",
  "API_KEY_IP_ADDRESS_BLOCKED",
]);

/** Plain advice for a key problem Google reported, or null when it is not a known key problem. */
export function keyAdvice(status: number | null | undefined, reason: string | null | undefined, detail: string): string | null {
  const http = status && status > 0 ? `HTTP ${status}` : "Google";
  const keyTypeRejected =
    status === 401 && ((reason != null && KEY_TYPE_REASONS.has(reason)) || /API keys are not supported/i.test(detail));
  if (keyTypeRejected) {
    return (
      `This key type is not accepted by Cloud Text-to-Speech (${http}). Make a Google Cloud Console API key ` +
      `(starts with AIza) without "Authenticate API calls through a service account", restricted to Cloud Text-to-Speech API.`
    );
  }
  switch (reason) {
    case "API_KEY_INVALID":
      return `Google says this API key is not valid (${http}). Copy the whole key again from Google Cloud Console > APIs & Services > Credentials.`;
    case "API_KEY_SERVICE_BLOCKED":
      return `This key may not call Cloud Text-to-Speech (${http}). In Google Cloud Console > Credentials, add Cloud Text-to-Speech API to the key's API restrictions.`;
    case "SERVICE_DISABLED":
      return `Cloud Text-to-Speech API is off in this key's Google Cloud project (${http}). Turn it on in APIs & Services > Library.`;
    case "BILLING_DISABLED":
      return `Billing is off for this key's Google Cloud project (${http}). Chirp 3 HD needs billing.`;
  }
  if (reason && APP_RESTRICTION_REASONS.has(reason)) {
    return `This key's application restrictions block this app (${http}). In Google Cloud Console > Credentials, set Application restrictions to None.`;
  }
  return null;
}
