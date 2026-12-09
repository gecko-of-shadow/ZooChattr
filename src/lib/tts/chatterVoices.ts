import { CHIRP_VOICES, shuffled } from "./voices";

/**
 * A voice chosen for one chatter (`specs/tts-chirp3hd.md` T9). `login` is lowercase; `userId` is
 * learned from the chatter's first spoken line so a rename keeps the voice.
 */
export interface ChatterVoice {
  login: string;
  voice: string;
  userId?: string;
}

/** What a pasted entry will do (T10). */
export type PasteStatus = "new" | "changed" | "kept" | "auto" | "badName" | "badVoice" | "badFormat" | "duplicate";

export const PASTE_STATUS_LABEL: Record<PasteStatus, string> = {
  new: "New",
  changed: "Changed",
  kept: "Kept",
  auto: "Auto",
  badName: "Bad name",
  badVoice: "Unknown voice",
  badFormat: "Can't read",
  duplicate: "Repeated",
};

const OK_STATUSES = new Set<PasteStatus>(["new", "changed", "kept", "auto"]);
const BAD_STATUSES = new Set<PasteStatus>(["badName", "badVoice", "badFormat"]);

export interface PasteEntry {
  /** Counts from 1. */
  line: number;
  text: string;
  login: string | null;
  voice: string | null;
  status: PasteStatus;
}

export interface PastePreview {
  entries: PasteEntry[];
  /** The whole list to save: the old list with the paste applied. */
  result: ChatterVoice[];
  /** Pasted chatters that share a voice because the 30 ran out. */
  sharedVoiceChatters: number;
  okCount: number;
  badCount: number;
  /** Voices no chatter in `result` has: the voices left for every other chatter. */
  unchosenVoices: number;
}

export interface ChatterVoiceMatch {
  choice: ChatterVoice | null;
  /** Non-null only when the list must be stored again (a learned id or a rename). */
  updated: ChatterVoice[] | null;
}

const LOGIN = /^[a-z0-9_]{4,25}$/;
const WORD_SEPARATORS = /[\s:=]+/;
const FULL_PREFIX = "en-us-chirp3-hd-";
const BY_LOWER = new Map<string, string>(CHIRP_VOICES.map((v) => [v.toLowerCase(), v]));

/** Trims, drops one leading `@`, lowercases; null unless 4 to 25 of `a-z`, `0-9`, `_`. */
export function normalizeLogin(raw: string): string | null {
  let s = raw.trim();
  if (s.startsWith("@")) s = s.slice(1);
  s = s.trim().toLowerCase();
  return LOGIN.test(s) ? s : null;
}

/** Case-blind short name (`aoede`) or full name (`en-US-Chirp3-HD-Aoede`) to the short name. */
export function matchVoice(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith(FULL_PREFIX)) s = s.slice(FULL_PREFIX.length);
  return BY_LOWER.get(s) ?? null;
}

const cleanId = (id: unknown) => (typeof id === "string" && id.trim() && !/\s/.test(id.trim()) ? id.trim() : undefined);

/** Valid entries only, one per login (the last wins). */
export function cleanChatterVoices(list: unknown): ChatterVoice[] {
  if (!Array.isArray(list)) return [];
  const byLogin = new Map<string, ChatterVoice>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const login = typeof raw.login === "string" ? normalizeLogin(raw.login) : null;
    const voice = typeof raw.voice === "string" ? matchVoice(raw.voice) : null;
    if (!login || !voice) continue;
    const userId = cleanId(raw.userId);
    byLogin.delete(login);
    byLogin.set(login, userId ? { login, voice, userId } : { login, voice });
  }
  return [...byLogin.values()];
}

/**
 * The choice for a line of `login` / `userId`. A choice with a learned id matches that id (a rename
 * keeps the voice and the stored login follows). A choice with no id matches the login and learns
 * the id. A login whose stored id differs is another account: no match.
 */
export function resolveChatterVoice(list: readonly ChatterVoice[], login: string, userId?: string | null): ChatterVoiceMatch {
  const l = login.trim().toLowerCase();
  const id = cleanId(userId);
  if (id) {
    const byId = list.find((c) => c.userId === id);
    if (byId) {
      if (byId.login === l || normalizeLogin(l) === null) return { choice: byId, updated: null };
      const renamed = { ...byId, login: l };
      const updated = list.filter((c) => !(c.login === l && c !== byId)).map((c) => (c === byId ? renamed : c));
      return { choice: renamed, updated };
    }
  }
  const byLogin = list.find((c) => c.login === l);
  if (!byLogin) return { choice: null, updated: null };
  if (!byLogin.userId && id) {
    const learned = { ...byLogin, userId: id };
    return { choice: learned, updated: list.map((c) => (c === byLogin ? learned : c)) };
  }
  if (!byLogin.userId || !id || byLogin.userId === id) return { choice: byLogin, updated: null };
  return { choice: null, updated: null };
}

/** Sets the voice of the chatter {@link resolveChatterVoice} finds, or adds one. Bad input changes nothing. */
export function upsertChatterVoice(list: readonly ChatterVoice[], login: string, voice: string, userId?: string | null): ChatterVoice[] {
  const l = normalizeLogin(login);
  const v = matchVoice(voice);
  if (!l || !v) return list.slice();
  const id = cleanId(userId);
  const base = resolveChatterVoice(list, l, id).updated ?? list.slice();
  const hit = resolveChatterVoice(base, l, id).choice;
  if (hit) return base.map((c) => (c === hit ? { ...c, voice: v } : c));
  return [...base.filter((c) => c.login !== l), id ? { login: l, voice: v, userId: id } : { login: l, voice: v }];
}

/** Removes the choice {@link resolveChatterVoice} finds; never another account's choice. */
export function removeChatterVoice(list: readonly ChatterVoice[], login: string, userId?: string | null): ChatterVoice[] {
  const l = normalizeLogin(login);
  if (!l) return list.slice();
  const id = cleanId(userId);
  const hit = resolveChatterVoice(list, l, id).choice;
  if (!hit) return list.slice();
  return list.filter((c) => !((id && c.userId === id) || (c.login === l && (!c.userId || c.userId === hit.userId))));
}

/** "login Voice", one per line, sorted by login. The paste box reads it back. */
export function copyText(list: readonly ChatterVoice[]): string {
  return [...list]
    .sort((a, b) => a.login.localeCompare(b.login))
    .map((c) => `${c.login} ${c.voice}`)
    .join("\n");
}

interface Item {
  line: number;
  text: string;
  login: string | null;
  voice: string | null;
  status: PasteStatus | null;
}

/**
 * Reads a pasted list (T10): one chatter per line, also split on commas. An entry is a name, or a
 * name and a voice split by spaces, `:` or `=`. A comma part that is only a voice gives its voice
 * to the name just before it on that line. The same name again: the last wins. A new chatter with
 * no voice gets a voice no chatter has (shuffled), else the least-used voice.
 */
export function parsePaste(text: string, existing: readonly ChatterVoice[], random: () => number = Math.random): PastePreview {
  const items: Item[] = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const line = index + 1;
    let waiting: Item | null = null;
    for (const part of rawLine.split(",").map((p) => p.trim()).filter(Boolean)) {
      const words = part.split(WORD_SEPARATORS).filter(Boolean);
      const pending: Item | null = waiting;
      if (words.length === 1 && pending && matchVoice(words[0])) {
        if (pending.status === null) pending.voice = matchVoice(words[0]);
        pending.text = `${pending.text}, ${part}`;
        waiting = null;
        continue;
      }
      waiting = null;
      if (words.length === 1) {
        const login = normalizeLogin(words[0]);
        const item: Item = { line, text: part, login, voice: null, status: login ? null : "badName" };
        items.push(item);
        waiting = item;
      } else if (words.length === 2) {
        const login = normalizeLogin(words[0]);
        const voice = matchVoice(words[1]);
        items.push({ line, text: part, login, voice, status: !login ? "badName" : !voice ? "badVoice" : null });
      } else if (words.length > 2) {
        items.push({ line, text: part, login: null, voice: null, status: "badFormat" });
      }
    }
  });

  const lastIndex = new Map<string, number>();
  items.forEach((item, i) => {
    if (item.status === null && item.login) lastIndex.set(item.login, i);
  });
  items.forEach((item, i) => {
    if (item.status === null && item.login && lastIndex.get(item.login) !== i) item.status = "duplicate";
  });

  const old = cleanChatterVoices(existing);
  const oldByLogin = new Map(old.map((c) => [c.login, c]));
  const result = new Map<string, ChatterVoice>(old.map((c) => [c.login, c]));
  const autos: Item[] = [];
  for (const item of items) {
    if (item.status !== null || !item.login) continue;
    const before = oldByLogin.get(item.login);
    if (item.voice) {
      item.status = !before ? "new" : before.voice === item.voice ? "kept" : "changed";
      result.delete(item.login);
      result.set(item.login, before?.userId ? { login: item.login, voice: item.voice, userId: before.userId } : { login: item.login, voice: item.voice });
    } else if (before) {
      item.status = "kept";
      item.voice = before.voice;
    } else {
      autos.push(item);
    }
  }

  const uses = new Map<string, number>();
  for (const c of result.values()) uses.set(c.voice, (uses.get(c.voice) ?? 0) + 1);
  const order = shuffled(CHIRP_VOICES, random);
  let shared = 0;
  for (const item of autos) {
    if (!item.login) continue;
    let voice: string = order[0];
    for (const v of order) if ((uses.get(v) ?? 0) < (uses.get(voice) ?? 0)) voice = v;
    if ((uses.get(voice) ?? 0) > 0) shared++;
    uses.set(voice, (uses.get(voice) ?? 0) + 1);
    item.voice = voice;
    item.status = "auto";
    result.set(item.login, { login: item.login, voice });
  }

  const entries: PasteEntry[] = items.map((it) => ({ line: it.line, text: it.text, login: it.login, voice: it.voice, status: it.status ?? "badFormat" }));
  const resultList = [...result.values()];
  return {
    entries,
    result: resultList,
    sharedVoiceChatters: shared,
    okCount: entries.filter((e) => OK_STATUSES.has(e.status)).length,
    badCount: entries.filter((e) => BAD_STATUSES.has(e.status)).length,
    unchosenVoices: CHIRP_VOICES.length - new Set(resultList.map((c) => c.voice)).size,
  };
}
