import { describe, expect, it } from "vitest";
import type { Fragment } from "@/lib/chat/tokenize";
import type { Emote } from "@/lib/emotes/types";
import type { ChatMessage } from "@/lib/twitch/types";
import { DEFAULT_FORMAT_OPTIONS, formatForTts, speakerKey, truncateCleanly } from "./cleaner";

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "1",
  channel: "zoo",
  kind: "chat",
  ts: 0,
  login: "kiridane",
  userId: "42",
  displayName: "Kiridane",
  badges: [],
  text: "",
  twitchEmotes: [],
  ...over,
});
const text = (t: string): Fragment => ({ type: "text", text: t });
const emote = (name: string): Fragment => ({ type: "emote", emote: { name } as Emote, overlays: [] });
const opts = DEFAULT_FORMAT_OPTIONS;

describe("formatForTts", () => {
  it("says the name and skips emotes without joining words", () => {
    expect(formatForTts(msg(), [text("hello"), emote("Kappa"), text("world")], opts)).toBe("Kiridane says hello world");
  });

  it("reads emotes when skipEmotes is off", () => {
    expect(formatForTts(msg(), [text("hi "), emote("Kappa")], { ...opts, skipEmotes: false, sayUsername: false })).toBe("hi Kappa");
  });

  it("drops emote-only, deleted, own, ignored and notice lines", () => {
    expect(formatForTts(msg(), [emote("Kappa")], opts)).toBeNull();
    expect(formatForTts(msg({ deleted: true }), [text("x")], opts)).toBeNull();
    expect(formatForTts(msg({ self: true }), [text("x")], opts)).toBeNull();
    expect(formatForTts(msg(), [text("x")], opts, { userId: "42" })).toBeNull();
    expect(formatForTts(msg(), [text("x")], opts, { login: "KIRIDANE" })).toBeNull();
    expect(formatForTts(msg({ login: "Nightbot" }), [text("x")], opts)).toBeNull();
    expect(formatForTts(msg({ kind: "notice" }), [text("x")], opts)).toBeNull();
  });

  it("skips or keeps !commands", () => {
    expect(formatForTts(msg(), [text("!uptime")], opts)).toBeNull();
    expect(formatForTts(msg(), [text("!uptime")], { ...opts, skipCommands: false, sayUsername: false })).toBe("!uptime");
  });

  it("strips links but keeps word.word", () => {
    const frags: Fragment[] = [text("see "), { type: "link", text: "https://x.com/a", href: "https://x.com/a" }, text(" and www.y.com or file.txt")];
    expect(formatForTts(msg(), frags, { ...opts, sayUsername: false })).toBe("see and or file.txt");
  });

  it("reads mentions", () => {
    expect(formatForTts(msg(), [text("hey "), { type: "mention", text: "@bob", login: "bob" }], { ...opts, sayUsername: false })).toBe("hey @bob");
  });

  it("uses the /me form and skips the name for the same speaker within 15 s", () => {
    expect(formatForTts(msg({ kind: "action" }), [text("waves")], opts)).toBe("Kiridane waves");
    const prev = { key: "42", at: 1000 };
    expect(formatForTts(msg(), [text("again")], opts, {}, prev, 1000 + 15_000)).toBe("again");
    expect(formatForTts(msg(), [text("again")], opts, {}, prev, 1000 + 15_001)).toBe("Kiridane says again");
  });

  it("truncates on a word boundary", () => {
    expect(truncateCleanly("aaa bbb ccc", 6)).toBe("aaa");
    expect(truncateCleanly("aaa bbb ccc", 7)).toBe("aaa bbb");
    expect(truncateCleanly("abcdefgh", 4)).toBe("abcd");
  });

  it("speaker key prefers the user id", () => {
    expect(speakerKey({ userId: "7", login: "X" })).toBe("7");
    expect(speakerKey({ login: " Bob " })).toBe("bob");
  });
});
