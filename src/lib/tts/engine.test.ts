import { describe, expect, it, vi } from "vitest";
import type { Fragment } from "@/lib/chat/tokenize";
import type { TtsOutcome } from "@/lib/platform";
import type { ChatMessage } from "@/lib/twitch/types";
import type { ChatterVoice } from "./chatterVoices";
import { backoffSeconds, TtsEngine, type TtsEngineDeps } from "./engine";
import { DEFAULT_TTS_SETTINGS, type TtsSettings } from "./settings";

const flush = () => new Promise((r) => setTimeout(r, 0));

function line(n: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: String(n),
    channel: "zoo",
    kind: "chat",
    ts: 0,
    login: `user${n}x`,
    userId: String(n),
    displayName: `User${n}`,
    badges: [],
    text: `hello ${n}`,
    twitchEmotes: [],
    ...over,
  };
}

function setup(over: Partial<TtsSettings> = {}, speak?: (text: string, voice: string) => Promise<TtsOutcome>) {
  let settings: TtsSettings = { ...DEFAULT_TTS_SETTINGS, enabled: true, channels: ["zoo"], ...over };
  const spoken: { text: string; voice: string }[] = [];
  const saved: ChatterVoice[][] = [];
  const notes: string[] = [];
  const player = { play: vi.fn(async () => undefined), stop: vi.fn() };
  const deps: TtsEngineDeps = {
    settings: () => settings,
    own: () => ({ login: "me_myself" }),
    fragments: (m): Fragment[] => [{ type: "text", text: m.text }],
    speak: async (text, voice) => {
      spoken.push({ text, voice });
      return speak ? speak(text, voice) : { kind: "ok", audio: "SUQz" };
    },
    player,
    saveChatterVoices: (list) => {
      saved.push(list);
      settings = { ...settings, chatterVoices: list };
    },
    pause: () => {
      settings = { ...settings, enabled: false };
    },
    notify: (text) => notes.push(text),
    now: () => 0,
    sleep: async () => undefined,
  };
  const engine = new TtsEngine(deps, () => 0.42);
  return { engine, spoken, saved, notes, player, get settings() { return settings; } };
}

describe("TtsEngine", () => {
  it("reads live lines of chosen channels with one voice per chatter", async () => {
    const t = setup();
    t.engine.onLive([line(1), line(2), line(3, { channel: "other" }), line(4, { kind: "notice" })]);
    await flush();
    expect(t.spoken.map((s) => s.text)).toEqual(["User1 says hello 1", "User2 says hello 2"]);
    expect(t.spoken[0].voice).not.toBe(t.spoken[1].voice);
    expect(t.player.play).toHaveBeenCalledTimes(2);
  });

  it("reads nothing while off", async () => {
    const t = setup({ enabled: false });
    t.engine.onLive([line(1)]);
    await flush();
    expect(t.spoken).toEqual([]);
  });

  it("uses one voice for everyone in single mode, but a chosen voice wins", async () => {
    const t = setup({ voiceMode: "single", voice: "Kore", chatterVoices: [{ login: "user2x", voice: "Puck" }] });
    t.engine.onLive([line(1), line(2)]);
    await flush();
    expect(t.spoken.map((s) => s.voice)).toEqual(["Kore", "Puck"]);
    // The chatter's user id was learned and stored.
    expect(t.saved.at(-1)).toEqual([{ login: "user2x", voice: "Puck", userId: "2" }]);
  });

  it("29 other chatters get the 29 other voices, never the chosen one", async () => {
    const t = setup({ chatterVoices: [{ login: "chosen_one", voice: "Aoede" }] });
    for (let i = 0; i < 29; i++) {
      t.engine.onLive([line(i + 10)]);
      await flush();
    }
    const voices = t.spoken.map((s) => s.voice);
    expect(voices).not.toContain("Aoede");
    expect(new Set(voices).size).toBe(29);
  });

  it("pauses on a key problem and says why", async () => {
    const t = setup({}, async () => ({ kind: "error", status: 400, detail: "API key not valid.", reason: "API_KEY_INVALID" }));
    t.engine.onLive([line(1), line(2)]);
    await flush();
    expect(t.spoken).toHaveLength(1);
    expect(t.settings.enabled).toBe(false);
    expect(t.notes[0]).toMatch(/not valid \(HTTP 400\).*TTS paused\./);
  });

  it("pauses on 401 with the rejected-key text", async () => {
    const t = setup({}, async () => ({ kind: "unauthorized", status: 401, detail: "nope", reason: null }));
    t.engine.onLive([line(1)]);
    await flush();
    expect(t.notes[0]).toBe("API key rejected (401): nope. TTS paused.");
  });

  it("keeps going after a plain server error", async () => {
    const t = setup({}, async (text) => (text.includes("1") ? { kind: "error", status: 500, detail: "boom", reason: null } : { kind: "ok", audio: "SUQz" }));
    t.engine.onLive([line(1), line(2)]);
    await flush();
    expect(t.settings.enabled).toBe(true);
    expect(t.player.play).toHaveBeenCalledTimes(1);
    expect(t.notes[0]).toBe("TTS error (HTTP 500): boom");
  });

  it("stop clears the queue and the player", async () => {
    let release!: () => void;
    const t = setup({}, () => new Promise((r) => (release = () => r({ kind: "ok", audio: "SUQz" }))));
    t.engine.onLive([line(1), line(2), line(3)]);
    await flush();
    t.engine.onSettings({ ...t.settings, enabled: false });
    release();
    await flush();
    expect(t.player.stop).toHaveBeenCalled();
    expect(t.player.play).not.toHaveBeenCalled();
    expect(t.engine.pending).toBe(0);
  });

  it("dropping a channel clears its waiting lines", async () => {
    let release!: () => void;
    const t = setup({ channels: ["zoo", "den"] }, () => new Promise((r) => (release = () => r({ kind: "ok", audio: "SUQz" }))));
    t.engine.onLive([line(1), line(2, { channel: "den" }), line(3)]);
    await flush();
    t.engine.onSettings({ ...t.settings, channels: ["zoo"] });
    expect(t.engine.pending).toBe(1);
    release();
  });

  it("backs off 1 to 30 seconds after a 429", () => {
    expect(backoffSeconds(undefined)).toBe(5);
    expect(backoffSeconds(0)).toBe(5);
    expect(backoffSeconds(90)).toBe(30);
    expect(backoffSeconds(2)).toBe(2);
  });
});
