import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat, TTS_USAGE_SAVE_MS } from "@/lib/chat/controller";
import { parseIrcLine, type IrcMessage } from "@/lib/irc/parser";
import * as platform from "@/lib/platform";
import type { TtsOutcome } from "@/lib/platform";
import type { TtsEngine, TtsEngineDeps } from "@/lib/tts/engine";
import { ttsEngine } from "@/lib/tts/live";
import { DEFAULT_TTS_SETTINGS, type TtsSettings } from "@/lib/tts/settings";
import { KEY_CHECK_TEXT } from "@/lib/tts/usage";
import { newChannelView, useChat } from "@/store/chat";
import { DEFAULT_SETTINGS, readBackup, type Settings } from "@/store/settings";

const SETTINGS_KEY = "zoochattr.settings";
/** The settings file, in the browser's stand-in for it. */
const storage = new Map<string, string>();
/** Handlers of window events (a closing window) and of Tauri events (a quit). */
const windowEvents = new Map<string, () => void>();
const tauriEvents = new Map<string, (event: unknown) => void>();

/** The real start of the app, without the network. Settings come from the file, as after a restart. */
async function startApp(): Promise<void> {
  const internal = chat as unknown as {
    booted: boolean;
    settingsUiOnly: boolean;
    savesBlocked: boolean;
    exitFlushListening: boolean;
    read: { start(): void; join(channel: string): void };
  };
  internal.booted = false;
  internal.settingsUiOnly = false;
  internal.savesBlocked = false;
  internal.exitFlushListening = false;
  vi.spyOn(internal.read, "start").mockImplementation(() => undefined);
  vi.spyOn(internal.read, "join").mockImplementation(() => undefined);
  // As in the desktop app, so the quit event is listened to. Reading and writing files stays with the browser's stand-in.
  vi.spyOn(platform, "isTauri", "get").mockReturnValue(true);
  await chat.boot();
  await vi.advanceTimersByTimeAsync(0);
}

function savedSettings(): Settings {
  return JSON.parse(storage.get(SETTINGS_KEY) ?? "{}") as Settings;
}

/** One line as Twitch sends it to the read connection. */
function fromTwitch(raw: string): void {
  const message = parseIrcLine(raw);
  if (!message) throw new Error(`Not an IRC line: ${raw}`);
  (chat as unknown as { onReadMessage(message: IrcMessage): void }).onReadMessage(message);
}

let lines = 0;
/** A chat message; gives back its id, which no other message has. */
function say(channel: string, login: string, text: string): string {
  const id = `line-${++lines}`;
  fromTwitch(
    `@display-name=${login};id=${id};tmi-sent-ts=${Date.now()};user-id=id-${login} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${channel} :${text}`,
  );
  return id;
}

function removeMessage(channel: string, id: string): void {
  fromTwitch(`@login=someone;target-msg-id=${id};tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARMSG #${channel} :gone`);
}

function timeOut(channel: string, login: string): void {
  fromTwitch(`@ban-duration=600;target-user-id=id-${login};tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARCHAT #${channel} :${login}`);
}

function clearChat(channel: string): void {
  fromTwitch(`@tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARCHAT #${channel}`);
}

let engine: TtsEngine;
/** Texts sent to Google, in order. */
let sent: string[];
/** Texts the player started. */
let played: string[];
/** Google's answer to the running request, and the end of the running clip. */
let answer: () => void;
let endClip: () => void;

function reading(over: Partial<TtsSettings> = {}): void {
  useChat.setState((s) => ({
    settings: {
      ...s.settings,
      channels: ["zoo", "den"],
      gridChannels: ["zoo", "den"],
      tts: { ...DEFAULT_TTS_SETTINGS, enabled: true, channels: ["zoo", "den"], sayUsername: false, ...over },
    },
    channels: { zoo: newChannelView("zoo"), den: newChannelView("den") },
  }));
}

/** Lets the 80 ms paint queue empty itself. */
const paint = () => vi.advanceTimersByTimeAsync(80);
const settle = () => vi.advanceTimersByTimeAsync(0);

async function readOneLine(): Promise<void> {
  answer();
  await settle();
  endClip();
  await settle();
}

/** Reads what is still waiting, to the last line. */
async function readToTheEnd(): Promise<void> {
  for (let i = 0; i < 12; i++) await readOneLine();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 22, 12) });
  storage.clear();
  windowEvents.clear();
  tauriEvents.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("document", { hasFocus: () => true, addEventListener: () => undefined, hidden: false });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  const callbacks: ((event: unknown) => void)[] = [];
  vi.stubGlobal("window", {
    addEventListener: (type: string, handler: () => void) => void windowEvents.set(type, handler),
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (event: unknown) => void) => callbacks.push(callback) - 1,
      invoke: async (command: string, args: { event: string; handler: number }) => {
        if (command === "plugin:event|listen") tauriEvents.set(args.event, callbacks[args.handler]);
      },
    },
  });
  storage.set(SETTINGS_KEY, JSON.stringify({ rememberChatHistory: false, autoCheckUpdates: false }));
  await startApp();

  engine = ttsEngine()!;
  sent = [];
  played = [];
  answer = () => undefined;
  endClip = () => undefined;
  // The clip carries the text, so the player knows which line it got.
  vi.spyOn(platform, "ttsSpeak").mockImplementation((text) => {
    sent.push(text);
    return new Promise<TtsOutcome>((resolve) => {
      answer = () => resolve({ kind: "ok", audio: text });
    });
  });
  const internal = engine as unknown as { deps: TtsEngineDeps; previous: unknown };
  // The engine outlives a test. Forget who spoke last, or their next line comes without the name.
  internal.previous = null;
  const { player } = internal.deps;
  vi.spyOn(player, "play").mockImplementation((audio) => {
    played.push(audio);
    return new Promise<void>((resolve) => {
      endClip = resolve;
    });
  });
  vi.spyOn(player, "stop").mockImplementation(() => endClip());
  reading();
});

afterEach(async () => {
  // Leave nothing for the next test: no running paint or save timer, no line being read.
  await paint();
  engine.stop();
  await readToTheEnd();
  await vi.advanceTimersByTimeAsync(TTS_USAGE_SAVE_MS);
  useChat.setState({ settings: DEFAULT_SETTINGS, channels: {} });
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("leaving a channel", () => {
  it("ends its speech: the line being read stops, the waiting ones aren't sent, and it isn't read when you come back", async () => {
    say("zoo", "ada", "zoo 1");
    say("zoo", "bob", "zoo 2");
    say("den", "cat", "den 1");
    await paint();
    answer();
    await settle();
    expect(played).toEqual(["zoo 1"]);
    say("zoo", "dee", "not shown yet");
    chat.removeChannel("zoo");
    await settle();
    await readToTheEnd();
    expect(sent).toEqual(["zoo 1", "den 1"]);
    expect(useChat.getState().settings.tts.channels).toEqual(["den"]);
  });
});

describe("reading chat aloud while moderators remove messages", () => {
  it("skips a waiting message that was removed, and reads the others", async () => {
    say("zoo", "ada", "first");
    const rude = say("zoo", "bob", "rude");
    say("zoo", "cat", "third");
    await paint();
    removeMessage("zoo", rude);
    await readToTheEnd();
    expect(sent).toEqual(["first", "third"]);
    expect(played).toEqual(["first", "third"]);
  });

  it.each([
    ["the message is removed", (id: string) => removeMessage("zoo", id)],
    ["its writer is timed out", () => timeOut("zoo", "bob")],
    ["the chat is cleared", () => clearChat("zoo")],
  ])("stops in the middle of a message when %s, and goes on with the next", async (_what, moderate) => {
    const rude = say("zoo", "bob", "rude");
    say("den", "ada", "next");
    await paint();
    answer();
    await settle();
    expect(played).toEqual(["rude"]);
    moderate(rude);
    await settle();
    expect(sent).toEqual(["rude", "next"]);
  });

  it("does not speak a message that was removed while Google was working on it", async () => {
    const rude = say("zoo", "bob", "rude");
    say("zoo", "ada", "next");
    await paint();
    expect(sent).toEqual(["rude"]);
    removeMessage("zoo", rude);
    await readToTheEnd();
    expect(played).toEqual(["next"]);
  });

  it("a timeout takes that person's lines in that chat with it, nobody else's", async () => {
    say("zoo", "cat", "now playing");
    say("zoo", "bob", "rude one");
    say("zoo", "ada", "fine");
    say("den", "bob", "nice over here");
    say("zoo", "bob", "rude two");
    await paint();
    timeOut("zoo", "bob");
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "fine", "nice over here"]);
  });

  it("a cleared chat is not read, the other chats are", async () => {
    say("zoo", "cat", "now playing");
    say("zoo", "bob", "one");
    say("den", "ada", "two");
    say("zoo", "dan", "three");
    await paint();
    answer();
    await settle();
    clearChat("zoo");
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "two"]);
  });

  it("never sends a line that is removed before it was even painted", async () => {
    say("zoo", "ada", "fine");
    removeMessage("zoo", say("zoo", "bob", "rude"));
    await readToTheEnd();
    expect(sent).toEqual(["fine"]);

    say("zoo", "bob", "rude again");
    timeOut("zoo", "bob");
    await readToTheEnd();
    say("zoo", "cat", "wiped");
    say("den", "ada", "still here");
    clearChat("zoo");
    await readToTheEnd();
    expect(sent).toEqual(["fine", "still here"]);
  });

  it("a removed line doesn't push out the one that waits, with only the newest line kept", async () => {
    reading({ queueMode: "latest" });
    say("zoo", "cat", "now playing");
    await paint();
    say("zoo", "ada", "fine");
    removeMessage("zoo", say("zoo", "bob", "rude"));
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "fine"]);
  });

  it("says the name again when the line that had it was removed", async () => {
    reading({ sayUsername: true });
    say("zoo", "cat", "now playing");
    const link = say("zoo", "bob", "look at my link");
    await paint();
    removeMessage("zoo", link);
    say("zoo", "bob", "why was that removed");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["cat says now playing", "bob says why was that removed"]);
  });

  it("the removed line still shows as deleted, and a cleared chat keeps its lines", async () => {
    removeMessage("zoo", say("zoo", "bob", "rude"));
    say("den", "ada", "hello");
    clearChat("den");
    await paint();
    const { zoo, den } = useChat.getState().channels;
    expect(zoo.messages.map((m) => [m.text, !!m.deleted])).toEqual([["rude", true]]);
    expect(den.messages.map((m) => [m.text, !!m.deleted])).toEqual([
      ["hello", false],
      ["A moderator cleared the chat.", false],
    ]);
  });
});

describe("what reading chat aloud costs", () => {
  const thisMonth = () => useChat.getState().settings.ttsUsage["2026-12"] ?? 0;
  const setTts = (tts: Partial<TtsSettings>) => chat.updateSettings((s) => ({ tts: { ...s.tts, ...tts } }));
  /** Sends one text through the app and takes Google's answer. */
  async function speak(text: string): Promise<TtsOutcome> {
    const outcome = chat.speak(text, "Kore", 1);
    await settle();
    answer();
    return outcome;
  }

  it("sends nothing at volume 0, and doesn't read those lines later", async () => {
    setTts({ volume: 0 });
    say("zoo", "ada", "unheard");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual([]);
    setTts({ volume: 0.5 });
    say("zoo", "bob", "heard");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["heard"]);
  });

  it("drops the lines that wait when the volume goes to 0", async () => {
    say("zoo", "ada", "one");
    say("zoo", "bob", "two");
    await paint();
    setTts({ volume: 0 });
    await settle();
    setTts({ volume: 1 });
    await readToTheEnd();
    expect(sent).toEqual(["one"]);
    expect(played).toEqual([]);
  });

  it("counts exactly what goes to Google: names and spaces too, from chat, a sample or a key check", async () => {
    reading({ sayUsername: true });
    say("zoo", "ada", "hello   there https://example.com");
    say("zoo", "bob", "🦎🦎");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["ada says hello there", "bob says 🦎🦎"]);
    expect(thisMonth()).toBe(20 + 11);

    await speak("Hi, I'm Kore.");
    expect(thisMonth()).toBe(31 + 13);
    vi.spyOn(platform, "ttsKeyCheck").mockResolvedValue({ kind: "ok", audio: "" });
    await chat.checkTtsKey("AIza-made-up");
    expect(thisMonth()).toBe(44 + KEY_CHECK_TEXT.length);
  });

  it("has no other way to Google than the one that counts", () => {
    const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
    const callers = Object.keys(sources).filter((path) => !path.includes(".test.") && /\btts(Speak|KeyCheck)\b/.test(sources[path]));
    expect(callers.sort()).toEqual(["/src/lib/chat/controller.ts", "/src/lib/platform.ts"]);
  });

  it("doesn't count a line that never left, because no key is saved", async () => {
    await speak("12345");
    vi.mocked(platform.ttsSpeak).mockResolvedValueOnce({ kind: "noKey" });
    await chat.speak("never sent", "Kore", 1);
    vi.mocked(platform.ttsSpeak).mockRejectedValueOnce("credential store locked");
    await expect(chat.speak("never sent", "Kore", 1)).rejects.toBe("credential store locked");
    expect(thisMonth()).toBe(5);
  });

  it("stops before the line that would go over the limit, turns itself off and says why", async () => {
    const error = vi.spyOn(toast, "error");
    reading({ monthlyLimit: 10 });
    say("zoo", "ada", "12345");
    say("zoo", "bob", "67890");
    say("zoo", "cat", "x");
    say("zoo", "dan", "y");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["12345", "67890"]);
    expect(thisMonth()).toBe(10);
    expect(useChat.getState().settings.tts.enabled).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    const why = String(error.mock.calls[0][1]?.description);
    expect(why).toContain("limit of 10 characters");
    expect(why).toMatch(/nothing more is sent to Google or billed/);
    expect(why).toContain("Settings → Text to speech");

    // On again at the limit: off again. A higher limit lets it go on.
    setTts({ enabled: true });
    say("zoo", "ada", "z");
    await paint();
    await readToTheEnd();
    expect(sent).toHaveLength(2);
    expect(useChat.getState().settings.tts.enabled).toBe(false);
    setTts({ enabled: true, monthlyLimit: 11 });
    say("zoo", "ada", "z");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["12345", "67890", "z"]);
  });

  it("holds samples and key checks to the limit too", async () => {
    const check = vi.spyOn(platform, "ttsKeyCheck").mockResolvedValue({ kind: "ok", audio: "" });
    reading({ monthlyLimit: 4 });
    expect(await speak("12345")).toEqual({ kind: "limitReached", limit: 4 });
    expect(await chat.checkTtsKey("AIza-made-up")).toEqual({ kind: "limitReached", limit: 4 });
    expect(sent).toEqual([]);
    expect(check).not.toHaveBeenCalled();
    expect(thisMonth()).toBe(0);
  });

  it("a limit of 0 is no limit", async () => {
    reading({ monthlyLimit: 0 });
    useChat.setState((s) => ({ settings: { ...s.settings, ttsUsage: { "2026-12": 50_000_000 } } }));
    expect(await speak("12345")).toEqual({ kind: "ok", audio: "12345" });
    expect(thisMonth()).toBe(50_000_005);
  });

  it("saves the count now and then, not with every line, and keeps it over a restart", async () => {
    const save = vi.spyOn(platform, "saveSettings");
    for (let i = 0; i < 8; i++) say("zoo", "ada", "12345");
    await paint();
    await readToTheEnd();
    expect(sent).toHaveLength(8);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TTS_USAGE_SAVE_MS);
    expect(save).toHaveBeenCalledTimes(1);
    expect(savedSettings().ttsUsage).toEqual({ "2026-12": 40 });

    await startApp();
    expect(thisMonth()).toBe(40);
    await speak("12345");
    expect(thisMonth()).toBe(45);
  });

  it.each(["beforeunload", "pagehide"])("a closing window (%s) saves the count at once", async (event) => {
    await speak("12345");
    expect(savedSettings().ttsUsage).toBeUndefined();
    windowEvents.get(event)!();
    await settle();
    expect(savedSettings().ttsUsage).toEqual({ "2026-12": 5 });
  });

  it("quitting waits for the count, also when an older save is still running", async () => {
    let atExit: unknown;
    vi.spyOn(platform, "finishExit").mockImplementation(async () => {
      atExit = savedSettings().ttsUsage;
    });
    const slowDisk = vi.spyOn(platform, "saveSettings").mockImplementation(async (settings) => {
      const text = JSON.stringify(settings);
      await new Promise((resolve) => setTimeout(resolve, 300));
      storage.set(SETTINGS_KEY, text);
    });
    chat.updateSettings({ zebra: true });
    await speak("12345");
    tauriEvents.get("flush-history")!({ payload: null });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(slowDisk).toHaveBeenCalledTimes(2);
    expect(atExit).toEqual({ "2026-12": 5 });
  });

  it("a PC clock that jumps doesn't lose the month's count", async () => {
    await speak("12345");
    vi.setSystemTime(new Date(2031, 4, 2));
    await speak("123");
    expect(useChat.getState().settings.ttsUsage).toEqual({ "2026-12": 5, "2031-05": 3 });
    await vi.advanceTimersByTimeAsync(TTS_USAGE_SAVE_MS);
    await startApp();
    vi.setSystemTime(new Date(2026, 11, 22, 13));
    await speak("1");
    expect(thisMonth()).toBe(6);
  });

  it("a restored backup and Reset leave the count alone", async () => {
    await speak("12345");
    chat.restoreBackup({ ...DEFAULT_SETTINGS, ttsUsage: { "2026-12": 1, "2026-11": 9 } });
    expect(useChat.getState().settings.ttsUsage).toEqual({ "2026-12": 5 });
    chat.resetPreferences();
    expect(useChat.getState().settings.ttsUsage).toEqual({ "2026-12": 5 });
  });

  it("a backup from before text to speech leaves its settings as they are, in the file too", async () => {
    setTts({ chatterVoices: [{ login: "tokaytom", voice: "Puck" }], ignoredUsers: ["noisy"], monthlyLimit: 500 });
    const { tts, zebra } = useChat.getState().settings;
    const { tts: _tts, ttsUsage: _count, ...older } = { ...DEFAULT_SETTINGS, zebra: !zebra };
    chat.restoreBackup(readBackup(JSON.stringify({ zoochattr: 1, settings: older }), useChat.getState().settings)!);
    await settle();
    expect(useChat.getState().settings).toMatchObject({ zebra: !zebra, tts });
    expect(savedSettings()).toMatchObject({ zebra: !zebra, tts });
  });
});
