import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { toast } from "sonner";
import { chat, HISTORY_FLUSH_MS, HISTORY_TRIM_MS, ALL_CHANNELS, EMOTE_RETRY_GAP_MS } from "@/lib/chat/controller";
import { HISTORY_HARD_CAP } from "@/lib/chat/history";
import { config } from "@/lib/config";
import { emoteRegistry } from "@/lib/emotes/registry";
import * as platform from "@/lib/platform";
import { settingsLoadFailure } from "@/lib/platform";
import { newChannelView, useChat } from "@/store/chat";
import { DEFAULT_SETTINGS, NOT_SAVED_NOTE, restoreSummary, sanitizeSettings } from "@/store/settings";
import { useUi } from "@/store/ui";
import type { ChatMessage } from "@/lib/twitch/types";
import { parseIrcLine, type IrcMessage } from "@/lib/irc/parser";

const memory = new Map<string, string>();
const tabMemory = new Map<string, string>();
const SETTINGS_KEY = "zoochattr.settings";
const HISTORY_KEY = "zoochattr.chat.geckotown";
/** What the next settings read fails with, as settings_load would reject. */
let settingsReadFailure: { error: unknown } | null = null;

function installStorage(): void {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (key === SETTINGS_KEY && settingsReadFailure) {
        const { error } = settingsReadFailure;
        settingsReadFailure = null;
        throw error;
      }
      return memory.get(key) ?? null;
    },
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  });
  // Browser stand-in for the credential store (the history server's read token lives here in dev mode).
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => tabMemory.get(key) ?? null,
    setItem: (key: string, value: string) => void tabMemory.set(key, value),
    removeItem: (key: string) => void tabMemory.delete(key),
    clear: () => tabMemory.clear(),
  });
}

/** A line as the history server stores it. */
function serverLine(id: string, ts: number, text: string): string {
  return `@id=${id};display-name=Ada;tmi-sent-ts=${ts};user-id=7 :ada!ada@ada.tmi.twitch.tv PRIVMSG #geckotown :${text}`;
}

function serverAnswer(lines: string[], status = 200): Response {
  const error = status === 401 ? "unauthorized" : null;
  return new Response(JSON.stringify({ messages: lines, error, error_code: error }), { status });
}

/** The same line arriving on the live connection. */
function receive(id: string, ts: number, text = "hi"): void {
  (chat as unknown as { onReadMessage: (message: IrcMessage | null) => void }).onReadMessage(parseIrcLine(serverLine(id, ts, text)));
}

/** History on, a history server set, and its read token saved. */
function useHistoryServer(): void {
  useChat.setState((s) => ({ settings: { ...s.settings, historyServer: "https://logger.test" } }));
  tabMemory.set("zoochattr.historyToken", "secret");
}

type ServerInternals = {
  read: { join: (channel: string) => void };
  historyWriting: Map<string, Promise<void>>;
  restoreHistory: (channels: string[]) => Promise<void>;
  fetchServerHistory: (channels: string[]) => Promise<unknown[]>;
  applyServerHistory: (fills: unknown[]) => void;
  openChannel: (name: string) => void;
};

function line(channel: string, text: string, id = `${channel}-${text}`): ChatMessage {
  return {
    id,
    channel,
    kind: "chat",
    ts: Date.now(),
    login: "someone",
    displayName: "Someone",
    badges: [],
    text,
    twitchEmotes: [],
  };
}

function seed(options: {
  mode: "grid" | "focused";
  focused: string | null;
  gridChannels: string[];
  channels: string[];
  remember?: boolean;
  /** The public recent-messages fallback; off unless a test asks for it, so no test reaches it by accident. */
  publicHistory?: boolean;
}): void {
  useChat.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      channels: options.channels,
      gridChannels: options.gridChannels,
      mode: options.mode,
      focused: options.focused,
      rememberChatHistory: options.remember ?? false,
      publicRecentMessages: options.publicHistory ?? false,
    },
    channels: Object.fromEntries(options.channels.map((name) => [name, { ...newChannelView(name), status: "joined" as const }])),
  });
}

function resetHistoryBookkeeping(): void {
  const internal = chat as unknown as {
    historyUnsaved: Set<string>;
    historyOnDisk: Map<string, WeakSet<ChatMessage>>;
    historyWriting: Map<string, Promise<void>>;
    historyFlushTimer: ReturnType<typeof setInterval> | null;
    historyTrimmedAt: number;
    twitchTime: number;
    saveFailures: Map<string, number>;
    saveWarned: boolean;
  };
  internal.saveFailures.clear();
  internal.saveWarned = false;
  internal.historyUnsaved.clear();
  internal.historyOnDisk.clear();
  internal.historyWriting.clear();
  internal.historyTrimmedAt = 0;
  internal.twitchTime = 0;
  if (internal.historyFlushTimer) clearInterval(internal.historyFlushTimer);
  internal.historyFlushTimer = null;
}

type BootInternals = {
  booted: boolean;
  settingsUiOnly: boolean;
  savesBlocked: boolean;
  saveDirty: boolean;
  saveErrorShown: boolean;
  read: { start: () => void; join: (channel: string) => void };
};

function bootInternals(): BootInternals {
  return chat as unknown as BootInternals;
}

function resetBootState(): void {
  const internal = bootInternals();
  internal.booted = false;
  internal.settingsUiOnly = false;
  internal.savesBlocked = false;
  internal.saveDirty = false;
  internal.saveErrorShown = false;
  settingsReadFailure = null;
}

/** The real startup, with the network and the browser's window events stubbed out. */
async function bootMainWindow(): Promise<void> {
  vi.spyOn(bootInternals().read, "start").mockImplementation(() => undefined);
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("document", { hasFocus: () => true, addEventListener: () => undefined, hidden: false });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  await chat.boot();
  await vi.advanceTimersByTimeAsync(0);
}

/** A settings-changing click: a view button, then whatever is queued to save. */
async function clickViewButton(): Promise<void> {
  chat.updateSettings({ gridSlots: 3 });
  await vi.advanceTimersByTimeAsync(0);
}

function parseLog(raw: string | undefined): ChatMessage[] {
  if (!raw) return [];
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ChatMessage);
}

/** Entries in every map, set and list the controller itself holds on to, however deep. */
function entriesHeld(value: unknown): number {
  if (value instanceof Map) return [...value.values()].reduce<number>((sum, item) => sum + 1 + entriesHeld(item), 0);
  if (value instanceof Set || Array.isArray(value)) return [...value].reduce<number>((sum, item) => sum + 1 + entriesHeld(item), 0);
  return 0;
}

function putMessage(channel: string, message: ChatMessage): void {
  useChat.setState((state) => {
    const view = state.channels[channel];
    return { channels: { ...state.channels, [channel]: { ...view, messages: [...view.messages, message] } } };
  });
}

describe("chat controller view and history", () => {
  beforeEach(() => {
    memory.clear();
    tabMemory.clear();
    installStorage();
    vi.stubGlobal("document", { hasFocus: () => true });
    vi.useFakeTimers();
    const internal = chat as unknown as {
      session: unknown;
      pendingSends: unknown[];
      write: unknown;
      sentLog: number[];
      chatterLists: Map<string, unknown>;
      seenIds: Map<string, Set<string>>;
    };
    internal.session = null;
    internal.pendingSends = [];
    internal.write = null;
    internal.sentLog = [];
    internal.chatterLists.clear();
    internal.seenIds.clear();
    // A developer's .env may build a history server in; these tests choose their own.
    (config as { builtInHistoryServer: string }).builtInHistoryServer = "";
    resetHistoryBookkeeping();
    resetBootState();
  });

  afterEach(() => {
    resetHistoryBookkeeping();
    resetBootState();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** History on, one line saved for geckotown. The stub storage can't list its keys, so the wipe is stubbed too. */
  async function seedSavedLog(): Promise<string> {
    vi.spyOn(platform, "clearChatHistory").mockImplementation(async () => void memory.delete(HISTORY_KEY));
    seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    putMessage("geckotown", line("geckotown", "keep me"));
    (chat as unknown as { historyUnsaved: Set<string> }).historyUnsaved.add("geckotown");
    await chat.flushSavedHistory();
    const saved = memory.get(HISTORY_KEY);
    expect(parseLog(saved).map((row) => row.text)).toEqual(["keep me"]);
    return saved ?? "";
  }

  it("a restore that turns history off keeps every saved log", async () => {
    const saved = await seedSavedLog();

    chat.replacePreferences({ ...DEFAULT_SETTINGS, rememberChatHistory: false });
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS * 2);

    expect(memory.get(HISTORY_KEY)).toBe(saved);
    expect(useChat.getState().settings.rememberChatHistory).toBe(false);
    expect(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}")).toMatchObject({ rememberChatHistory: false });
  });

  it("after that restore, new chat isn't saved until history is back on, and old lines aren't written twice", async () => {
    await seedSavedLog();
    chat.replacePreferences({ ...DEFAULT_SETTINGS, rememberChatHistory: false });

    putMessage("geckotown", line("geckotown", "not saved yet"));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS * 2);
    expect(parseLog(memory.get(HISTORY_KEY)).map((row) => row.text)).toEqual(["keep me"]);

    chat.updateSettings({ rememberChatHistory: true });
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS + 1);
    expect(parseLog(memory.get(HISTORY_KEY)).map((row) => row.text)).toEqual(["keep me", "not saved yet"]);
  });

  it("restoring a backup with history off keeps the logs and the toast says so", async () => {
    const saved = await seedSavedLog();
    const success = vi.spyOn(toast, "success");

    chat.restoreBackup({ ...DEFAULT_SETTINGS, channels: ["geckotown"], rememberChatHistory: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(memory.get(HISTORY_KEY)).toBe(saved);
    expect(useChat.getState().settings.rememberChatHistory).toBe(false);
    expect(success).toHaveBeenCalledTimes(1);
    const [title, options] = success.mock.calls[0];
    expect(title).toBe("Settings restored");
    expect(options?.description).toBe(restoreSummary(0, true));
    expect(options?.duration).toBe(15_000);
  });

  it("the toast doesn't mention chat history when the restore didn't turn it off", async () => {
    await seedSavedLog();
    const success = vi.spyOn(toast, "success");
    chat.restoreBackup({ ...DEFAULT_SETTINGS, channels: ["geckotown"], rememberChatHistory: true });
    expect(success.mock.calls[0][1]?.description).toBe(restoreSummary(0, false));

    // History already off: the restore turned nothing off, so there's nothing to warn about.
    useChat.setState((s) => ({ settings: { ...s.settings, rememberChatHistory: false } }));
    success.mockClear();
    chat.restoreBackup({ ...DEFAULT_SETTINGS, channels: ["geckotown"], rememberChatHistory: false });
    expect(success.mock.calls[0][1]?.description).toBe(restoreSummary(0, false));
  });

  it("hands back the channels to join, and the toast counts them", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a"], channels: ["a"] });
    const success = vi.spyOn(toast, "success");
    expect(chat.restoreBackup({ ...DEFAULT_SETTINGS, channels: ["a", "b"] })).toEqual(["b"]);
    expect(success.mock.calls[0][1]?.description).toBe(restoreSummary(1, false));
  });

  it("restore and reset say the change won't last while saving is blocked", async () => {
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    await bootMainWindow();
    const warning = vi.spyOn(toast, "warning");
    const success = vi.spyOn(toast, "success");

    chat.restoreBackup({ ...DEFAULT_SETTINGS, rememberChatHistory: false });
    expect(success).not.toHaveBeenCalled();
    expect(warning.mock.calls[0][0]).toBe("Settings restored for now");
    expect(warning.mock.calls[0][1]?.description).toBe(restoreSummary(0, true, true));

    chat.resetPreferences();
    expect(warning.mock.calls[1][0]).toBe("Settings reset for now");
    expect(warning.mock.calls[1][1]?.description).toContain(NOT_SAVED_NOTE);
    await vi.advanceTimersByTimeAsync(0);
    expect(memory.has(SETTINGS_KEY)).toBe(false);
  });

  it("reset says plainly what it did when saving works", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a"], channels: ["a"] });
    const plain = vi.spyOn(toast, "warning");
    chat.resetPreferences();
    expect(plain).not.toHaveBeenCalled();
    expect(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}")).toMatchObject({ channels: ["a"] });
  });

  it("a full word list keeps its words and names the ones that didn't fit", () => {
    const warning = vi.spyOn(toast, "warning");
    const full = Array.from({ length: 5000 }, (_, i) => `word${i}`);
    chat.saveWordList("spellDictionary", full);
    expect(warning).not.toHaveBeenCalled();

    chat.saveWordList("spellDictionary", [...full, "gecko"]);
    expect(useChat.getState().settings.spellDictionary).toEqual(full);
    expect(sanitizeSettings(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}")).spellDictionary).toEqual(full);
    expect(warning.mock.calls[0][0]).toBe("Your dictionary is full");
    expect(warning.mock.calls[0][1]?.description).toBe("It holds 5000 words. Not saved: gecko. Remove some words in Settings to make room.");

    chat.saveWordList("highlightWords", [...full, "a", "b", "c", "d", "e"]);
    expect(warning.mock.calls[1][0]).toBe("Your list of highlight words is full");
    expect(warning.mock.calls[1][1]?.description).toContain("Not saved: a, b, c and 2 more.");
  });

  it("the Settings toggle still wipes saved logs, as its hint says", async () => {
    await seedSavedLog();
    chat.updateSettings({ rememberChatHistory: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(memory.has(HISTORY_KEY)).toBe(false);
  });

  it("Clear history still works while history is off after a restore", async () => {
    await seedSavedLog();
    chat.replacePreferences({ ...DEFAULT_SETTINGS, rememberChatHistory: false });
    await chat.clearSavedHistory();
    expect(memory.has(HISTORY_KEY)).toBe(false);
  });

  it("settings_load's two kinds of failure both read back with their message", () => {
    expect(settingsLoadFailure({ message: "moved", keptCopy: "settings.corrupt-1.json" })).toEqual({
      message: "moved",
      keptCopy: "settings.corrupt-1.json",
    });
    expect(settingsLoadFailure({ message: "locked", keptCopy: null })).toEqual({ message: "locked", keptCopy: null });
    expect(settingsLoadFailure("plain text")).toEqual({ message: "plain text", keptCopy: null });
    expect(settingsLoadFailure(new Error("thrown"))).toEqual({ message: "thrown", keptCopy: null });
  });

  it("never saves defaults over a settings file it couldn't read", async () => {
    memory.set(SETTINGS_KEY, JSON.stringify({ channels: ["real"], gridChannels: ["real"] }));
    const before = memory.get(SETTINGS_KEY);
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    const shown = vi.spyOn(toast, "error");

    await bootMainWindow();
    expect(useChat.getState().settings.channels).toEqual([]);
    await clickViewButton();
    await clickViewButton();

    expect(memory.get(SETTINGS_KEY)).toBe(before);
    expect(shown).toHaveBeenCalledTimes(1);
    const [title, options] = shown.mock.calls[0];
    expect(title).toBe("Couldn't read your saved settings");
    expect(options).toMatchObject({ duration: Number.POSITIVE_INFINITY, closeButton: true });
    expect(String(options?.description)).toContain("won't save");
    expect(String(options?.description)).toContain("Restart ZooChattr");
    expect(String(options?.description)).toContain("os error 32");
  });

  it("leaves start-on-login alone when it couldn't read what the setting was", async () => {
    const launch = vi.spyOn(platform, "setLaunchAtLogin");
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    await bootMainWindow();
    expect(launch).not.toHaveBeenCalled();
  });

  it("applies start-on-login as usual after a normal start", async () => {
    const launch = vi.spyOn(platform, "setLaunchAtLogin");
    memory.set(SETTINGS_KEY, JSON.stringify({ channels: [], startOnLogin: true }));
    await bootMainWindow();
    expect(launch).toHaveBeenCalledWith(true);
  });

  it("treats a plain-text read failure as a blocked file too", async () => {
    settingsReadFailure = { error: "Couldn't read settings.json" };
    await bootMainWindow();
    await clickViewButton();
    expect(memory.has(SETTINGS_KEY)).toBe(false);
  });

  it("starts fresh and keeps saving once the damaged file has been moved aside", async () => {
    settingsReadFailure = { error: { message: "damaged", keptCopy: "%USERPROFILE%\\settings.corrupt-1.json" } };
    const shown = vi.spyOn(toast, "error");

    await bootMainWindow();
    await clickViewButton();

    expect(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}")).toMatchObject({ gridSlots: 3 });
    const [title, options] = shown.mock.calls[0];
    expect(title).toBe("Your saved settings were damaged");
    expect(options).toMatchObject({ duration: Number.POSITIVE_INFINITY, closeButton: true });
    expect(String(options?.description)).toContain("settings.corrupt-1.json");
  });

  it("a first run with no settings file saves as usual and shows no error", async () => {
    const shown = vi.spyOn(toast, "error");
    await bootMainWindow();
    await clickViewButton();
    expect(memory.has(SETTINGS_KEY)).toBe(true);
    expect(shown).not.toHaveBeenCalled();
  });

  it("the Settings window never saves after a failed read, even with the file moved aside", async () => {
    for (const keptCopy of [null, "settings.corrupt-1.json"]) {
      resetBootState();
      memory.delete(SETTINGS_KEY);
      settingsReadFailure = { error: { message: "unreadable", keptCopy } };
      const shown = vi.spyOn(toast, "error").mockClear();

      await chat.bootSettingsUi();
      await vi.advanceTimersByTimeAsync(0);
      await clickViewButton();

      expect(memory.has(SETTINGS_KEY)).toBe(false);
      expect(bootInternals().savesBlocked).toBe(true);
      expect(shown).toHaveBeenCalledTimes(1);
      const description = String(shown.mock.calls[0][1]?.description);
      if (keptCopy) {
        // The file has been moved, so "stay safe" and "try again" would both be false here.
        expect(description).toContain(keptCopy);
        expect(description).toContain("won't be saved");
        expect(description).not.toContain("try again");
      } else {
        expect(description).toContain("try again");
      }
    }
  });

  it("a later good read lifts the block without writing the defaults out", async () => {
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    await bootMainWindow();
    await clickViewButton();
    const dismissed = vi.spyOn(toast, "dismiss").mockImplementation((id) => id ?? 0);

    // The lock has ended and the Settings window saved the real settings.
    const real = JSON.stringify({ channels: ["real"], gridChannels: ["real"], rememberChatHistory: false });
    memory.set(SETTINGS_KEY, real);
    vi.spyOn(bootInternals().read, "join").mockImplementation(() => undefined);
    await chat.pullSettingsFromDisk();
    await vi.advanceTimersByTimeAsync(0);

    expect(useChat.getState().settings.channels).toEqual(["real"]);
    expect(memory.get(SETTINGS_KEY)).toBe(real);
    expect(dismissed).toHaveBeenCalled();

    await clickViewButton();
    expect(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}")).toMatchObject({ channels: ["real"], gridSlots: 3 });
  });

  it("stays blocked when a later read fails too", async () => {
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    await bootMainWindow();
    settingsReadFailure = { error: { message: "os error 32", keptCopy: null } };
    await chat.pullSettingsFromDisk();
    await clickViewButton();
    expect(memory.has(SETTINGS_KEY)).toBe(false);
  });

  it("counts unread for a focused channel that is not on the grid", async () => {
    seed({ mode: "grid", focused: "offgrid", gridChannels: ["geckotown"], channels: ["geckotown", "offgrid"] });
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    enqueue(line("offgrid", "hidden"));
    enqueue(line("geckotown", "visible"));
    await vi.advanceTimersByTimeAsync(100);
    const state = useChat.getState();
    expect(state.channels.offgrid.unread).toBe(1);
    expect(state.channels.offgrid.mentions).toBe(0);
    expect(state.channels.geckotown.unread).toBe(0);
  });

  it("still counts the other channel while one chat is focused", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown", "offgrid"], channels: ["geckotown", "offgrid"] });
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    enqueue({ ...line("offgrid", "hey @me", "mention-1"), mention: true });
    enqueue(line("geckotown", "looking"));
    await vi.advanceTimersByTimeAsync(100);
    const state = useChat.getState();
    expect(state.channels.offgrid.unread).toBe(1);
    expect(state.channels.offgrid.mentions).toBe(1);
    expect(state.channels.geckotown.unread).toBe(0);
  });

  it("remembers where you left an off-grid channel, and does not mark a channel you can still see", () => {
    seed({ mode: "focused", focused: "offgrid", gridChannels: ["geckotown"], channels: ["geckotown", "offgrid"] });
    putMessage("offgrid", line("offgrid", "before", "last-off"));
    putMessage("geckotown", line("geckotown", "live", "last-grid"));
    chat.setMode("grid");
    expect(useChat.getState().channels.offgrid.readMarker).toBe("last-off");
    expect(useChat.getState().channels.geckotown.readMarker).toBeUndefined();

    chat.focus("offgrid");
    expect(useChat.getState().settings.mode).toBe("focused");
    expect(useChat.getState().channels.offgrid.readMarker).toBe("last-off");
    expect(useChat.getState().channels.offgrid.unread).toBe(0);

    chat.focus("geckotown");
    chat.setMode("grid");
    expect(useChat.getState().channels.geckotown.readMarker).toBeUndefined();
  });

  it("stamps a read marker when a grid box is hidden", () => {
    seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown", "lizardlounge"], channels: ["geckotown", "lizardlounge"] });
    putMessage("lizardlounge", line("lizardlounge", "seen", "liz-1"));
    chat.hideFromGrid("lizardlounge");
    const state = useChat.getState();
    expect(state.settings.gridChannels).toEqual(["geckotown"]);
    expect(state.channels.lizardlounge.readMarker).toBe("liz-1");
  });

  describe("while the window is in the tray or minimized", () => {
    const internal = chat as unknown as {
      enqueue: (message: ChatMessage) => void;
      pendingSends: unknown[];
      resolvePending: (echo: ChatMessage) => boolean;
    };
    const say = (...messages: ChatMessage[]) => {
      for (const message of messages) internal.enqueue(message);
      vi.advanceTimersByTime(100);
    };
    const mention = (channel: string, text: string): ChatMessage => ({ ...line(channel, text), mention: true });
    const counts = (channel: string) => {
      const { unread, mentions } = useChat.getState().channels[channel];
      return { unread, mentions };
    };
    const marker = (channel: string) => useChat.getState().channels[channel].readMarker;
    const onGrid = { mode: "grid" as const, focused: "geckotown", gridChannels: ["geckotown", "lizardlounge"], channels: ["geckotown", "lizardlounge", "offgrid"] };

    afterEach(() => chat.setWindowSeen(true));

    it("counts chats on the grid too; coming back reads them, but not the ones off the grid", () => {
      seed(onGrid);
      say(mention("geckotown", "while you look"));
      expect(counts("geckotown")).toEqual({ unread: 0, mentions: 0 });

      chat.setWindowSeen(false);
      say(mention("geckotown", "hey you"), line("geckotown", "and more"), line("lizardlounge", "hi"), mention("offgrid", "you too"));
      expect(counts("geckotown")).toEqual({ unread: 2, mentions: 1 });
      expect(counts("lizardlounge")).toEqual({ unread: 1, mentions: 0 });
      expect(counts("offgrid")).toEqual({ unread: 1, mentions: 1 });

      chat.setWindowSeen(true);
      expect(counts("geckotown")).toEqual({ unread: 0, mentions: 0 });
      expect(counts("lizardlounge")).toEqual({ unread: 0, mentions: 0 });
      expect(counts("offgrid")).toEqual({ unread: 1, mentions: 1 });
      say(mention("geckotown", "seen again"));
      expect(counts("geckotown")).toEqual({ unread: 0, mentions: 0 });
    });

    it("marks where you left in each chat on screen, and the divider is still there when you're back", () => {
      seed(onGrid);
      say(line("geckotown", "read"), line("lizardlounge", "read"), line("offgrid", "never seen"));
      chat.setWindowSeen(false);
      say(line("geckotown", "new"), line("lizardlounge", "new"), line("offgrid", "new"));
      chat.setWindowSeen(true);
      say(line("geckotown", "newer"));
      expect(marker("geckotown")).toBe("geckotown-read");
      expect(marker("lizardlounge")).toBe("lizardlounge-read");
      expect(marker("offgrid")).toBeUndefined();
    });

    it("in view 1 only the open chat is on screen", () => {
      seed({ ...onGrid, mode: "focused" });
      say(line("geckotown", "read"));
      chat.setWindowSeen(false);
      say(line("geckotown", "new"), line("lizardlounge", "new"));
      expect(counts("geckotown")).toEqual({ unread: 1, mentions: 0 });
      chat.setWindowSeen(true);
      expect(counts("geckotown")).toEqual({ unread: 0, mentions: 0 });
      expect(marker("geckotown")).toBe("geckotown-read");
      expect(counts("lizardlounge")).toEqual({ unread: 1, mentions: 0 });
      expect(marker("lizardlounge")).toBeUndefined();
    });

    it("keeps the divider when you open a pane alone to read what you missed", () => {
      seed(onGrid);
      say(line("geckotown", "read"));
      chat.setWindowSeen(false);
      say(line("geckotown", "new"));
      chat.setWindowSeen(true);
      chat.focus("geckotown");
      expect(marker("geckotown")).toBe("geckotown-read");
      chat.setMode("grid");
      expect(marker("geckotown")).toBeUndefined();
    });

    it("leaves no divider for the next line when nothing was said meanwhile", () => {
      seed(onGrid);
      say(line("geckotown", "read"));
      chat.setWindowSeen(false);
      chat.setWindowSeen(true);
      say(line("geckotown", "you saw this one come in"));
      expect(marker("geckotown")).toBeUndefined();
    });

    it("a line that came in just before it went away counts as read", () => {
      seed(onGrid);
      internal.enqueue(mention("geckotown", "just in time"));
      chat.setWindowSeen(false);
      vi.advanceTimersByTime(100);
      expect(counts("geckotown")).toEqual({ unread: 0, mentions: 0 });
      expect(marker("geckotown")).toBe("geckotown-just in time");
    });

    it("keeps the place when Twitch confirms the last thing you said after you left", () => {
      seed(onGrid);
      say({ ...line("geckotown", "bye", "send-1"), self: true, pending: "sending" });
      internal.pendingSends = [{ id: "send-1", channel: "geckotown", text: "bye", state: "sending", timer: 0 }];
      chat.setWindowSeen(false);
      internal.resolvePending({ ...line("geckotown", "bye", "twitch-1"), self: true });
      say(line("geckotown", "new"));
      chat.setWindowSeen(true);
      expect(marker("geckotown")).toBe("twitch-1");
    });
  });

  it("\"−\" empties a pane in place: the panes after it don't move and the channel stays joined", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a", "b", "c", "d"], channels: ["a", "b", "c", "d"] });
    chat.hideFromGrid("b");
    const state = useChat.getState();
    expect(state.settings.gridChannels).toEqual(["a", "", "c", "d"]);
    expect(state.settings.channels).toContain("b");
    expect(state.channels.b).toBeDefined();
  });

  it("the picker loads a channel into an empty pane, replaces a pane, or swaps with the pane already showing it", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a", "", "c"], channels: ["a", "b", "c", "d"] });
    chat.setPaneChannel(1, "b");
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "b", "c"]);
    expect(useChat.getState().settings.focused).toBe("b");
    chat.setPaneChannel(3, "d");
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "b", "c", "d"]);
    chat.setPaneChannel(0, "c");
    expect(useChat.getState().settings.gridChannels).toEqual(["c", "b", "a", "d"]);
    // Past the view (4 panes) or a channel not in the app: nothing happens.
    chat.setPaneChannel(4, "a");
    chat.setPaneChannel(0, "nope");
    expect(useChat.getState().settings.gridChannels).toEqual(["c", "b", "a", "d"]);
  });

  it("a new channel fills the first empty pane; leaving a channel leaves its pane empty", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a", "", "c"], channels: ["a", "c"] });
    (chat as unknown as { settingsUiOnly: boolean }).settingsUiOnly = true;
    try {
      chat.addChannel("newone");
    } finally {
      (chat as unknown as { settingsUiOnly: boolean }).settingsUiOnly = false;
    }
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "newone", "c"]);
    chat.removeChannel("a");
    expect(useChat.getState().settings.gridChannels).toEqual(["", "newone", "c"]);
    expect(useChat.getState().settings.focused).not.toBe("a");
  });

  it("Alt+Shift+arrows move a pane into an empty pane, at the end too", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a", "b"], channels: ["a", "b"] });
    chat.moveGridChannel("b", 1);
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "", "b"]);
    chat.moveGridChannel("b", -1);
    // No empty pane is left hanging at the end.
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "b"]);
  });

  it("restoring preferences keeps an emptied pane empty when the view size is the same", () => {
    seed({ mode: "grid", focused: "a", gridChannels: ["a", "", "c"], channels: ["a", "b", "c"] });
    useChat.setState((s) => ({ settings: { ...s.settings, gridParked: ["b"] } }));
    chat.replacePreferences({ ...DEFAULT_SETTINGS });
    expect(useChat.getState().settings.gridChannels).toEqual(["a", "", "c"]);
    expect(useChat.getState().settings.gridParked).toEqual(["b"]);
  });

  it("\"−\" in view 1 shows nothing until a channel is picked", () => {
    seed({ mode: "focused", focused: "a", gridChannels: ["a"], channels: ["a", "b"] });
    chat.clearSingle();
    expect(useChat.getState().settings).toMatchObject({ mode: "focused", focused: null });
    chat.focus("b");
    expect(useChat.getState().settings).toMatchObject({ mode: "focused", focused: "b" });
  });

  it("writes a replaced pending line after the history timer already stripped it", async () => {
    seed({
      mode: "focused",
      focused: "geckotown",
      gridChannels: ["geckotown"],
      channels: ["geckotown"],
      remember: true,
    });
    putMessage("geckotown", { ...line("geckotown", "hello", "send-abc"), self: true, pending: "sending", login: "me" });
    const replace = (
      chat as unknown as {
        replaceMessage: (channel: string, id: string, update: (message: ChatMessage) => ChatMessage) => void;
      }
    ).replaceMessage.bind(chat);
    replace("geckotown", "send-abc", (message) => ({ ...message, id: "twitch-99", pending: undefined }));
    expect(memory.has("zoochattr.chat.geckotown")).toBe(false);
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    const saved = parseLog(memory.get("zoochattr.chat.geckotown"));
    expect(saved.map((message) => message.id)).toEqual(["twitch-99"]);
    expect(saved[0]?.pending).toBeUndefined();
  });

  it("keeps a busy channel in memory and appends once per 30 seconds", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const schedule = (chat as unknown as { scheduleHistorySave: (channel: string) => void }).scheduleHistorySave.bind(chat);
    let writes = 0;
    const store = localStorage;
    const orig = store.setItem.bind(store);
    store.setItem = (key: string, value: string) => {
      if (key === "zoochattr.chat.geckotown") writes += 1;
      orig(key, value);
    };
    putMessage("geckotown", line("geckotown", "one", "m-0"));
    schedule("geckotown");
    for (let second = 5; second < 30; second += 5) {
      await vi.advanceTimersByTimeAsync(5_000);
      putMessage("geckotown", line("geckotown", `line ${second}`, `m-${second}`));
      schedule("geckotown");
      expect(writes).toBe(0);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes).toBe(1);
    const first = memory.get("zoochattr.chat.geckotown") ?? "";
    expect(parseLog(first).map((message) => message.id)).toEqual(["m-0", "m-5", "m-10", "m-15", "m-20", "m-25"]);
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    expect(writes).toBe(1);
    putMessage("geckotown", line("geckotown", "later", "m-later"));
    schedule("geckotown");
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    expect(writes).toBe(2);
    const second = memory.get("zoochattr.chat.geckotown") ?? "";
    expect(second.startsWith(first)).toBe(true);
    expect(parseLog(second).map((message) => message.id)).toContain("m-later");
    expect(parseLog(second).filter((message) => message.id === "m-0")).toHaveLength(1);
  });

  it("holds no more after many lines than the chat list and the last ids", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    let written = 0;
    vi.spyOn(platform, "appendChatHistory").mockImplementation(async (_channel, messages) => (written += messages.length));
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    const total = HISTORY_HARD_CAP + 15_000;
    const held = () => Object.values(chat).reduce<number>((sum, field) => sum + entriesHeld(field), 0);
    const before = held();
    for (let sent = 0; sent < total; ) {
      for (let i = 0; i < 5_000; i++, sent++) enqueue(line("geckotown", "hi", `m-${sent}`));
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    }
    expect(written).toBe(total);
    expect(useChat.getState().channels.geckotown.messages).toHaveLength(HISTORY_HARD_CAP);
    expect(held() - before).toBeLessThan(3_000);
  });

  it("drops old lines from the saved logs soon after the start, then every few hours", async () => {
    const trim = vi.spyOn(platform, "trimChatHistory").mockResolvedValue();
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    receive("live-1", Date.now());
    (chat as unknown as { armHistoryFlush: () => void }).armHistoryFlush();
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    expect(trim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HISTORY_TRIM_MS - HISTORY_FLUSH_MS);
    expect(trim).toHaveBeenCalledTimes(1);
    // One that fails (a virus scanner has the file open) doesn't stop the next.
    trim.mockRejectedValueOnce(new Error("in use"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    expect(trim).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HISTORY_TRIM_MS);
    expect(trim).toHaveBeenCalledTimes(3);
    // History off (here by a restored backup): saved logs are left alone.
    chat.updateSettings({ rememberChatHistory: false }, { keepSavedHistory: true });
    await vi.advanceTimersByTimeAsync(2 * HISTORY_TRIM_MS);
    expect(trim).toHaveBeenCalledTimes(3);
  });

  describe("when the PC clock is wrong", () => {
    const HOUR = 60 * 60_000;
    let trim: MockInstance<typeof platform.trimChatHistory>;

    beforeEach(() => {
      trim = vi.spyOn(platform, "trimChatHistory").mockResolvedValue();
      seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
      (chat as unknown as { armHistoryFlush: () => void }).armHistoryFlush();
    });

    /** Moves the PC clock, not the timers, and lets the next one run. */
    async function moveClock(by: number): Promise<void> {
      vi.setSystemTime(Date.now() + by);
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    }

    it("a clock days ahead doesn't delete the saved logs", async () => {
      const start = Date.now();
      receive("live-1", start);
      await moveClock(0);
      expect(trim).toHaveBeenCalledTimes(1);

      await moveClock(72 * HOUR);
      expect(trim).toHaveBeenCalledTimes(1);
      // Twitch goes on sending the real time.
      receive("live-2", start + HOUR);
      await vi.advanceTimersByTimeAsync(2 * HISTORY_TRIM_MS);
      expect(trim).toHaveBeenCalledTimes(1);

      // Right again, and more than six hours after the last trim.
      await moveClock(-72 * HOUR);
      expect(trim).toHaveBeenCalledTimes(2);
    });

    it("nothing is dropped before Twitch has sent a line, when only the PC clock is known", async () => {
      await moveClock(72 * HOUR);
      // A line without a time gets the PC clock's, so it says nothing about that clock.
      (chat as unknown as { onReadMessage: (message: IrcMessage | null) => void }).onReadMessage(
        parseIrcLine("@id=no-time;user-id=7 :ada!ada@ada.tmi.twitch.tv PRIVMSG #geckotown :hi"),
      );
      await moveClock(0);
      expect(trim).not.toHaveBeenCalled();

      await moveClock(-72 * HOUR);
      receive("live-1", Date.now());
      await moveClock(0);
      expect(trim).toHaveBeenCalledTimes(1);
    });

    it("a clock put back doesn't hold up the next trim", async () => {
      const start = Date.now();
      receive("live-1", start);
      // Less than a day ahead: close enough to trim, and that trim is dated tomorrow.
      await moveClock(20 * HOUR);
      expect(trim).toHaveBeenCalledTimes(1);
      await moveClock(-20 * HOUR);
      expect(trim).toHaveBeenCalledTimes(2);
      // Then every six hours, as always.
      await vi.advanceTimersByTimeAsync(HISTORY_TRIM_MS - HISTORY_FLUSH_MS);
      expect(trim).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
      expect(trim).toHaveBeenCalledTimes(3);
    });
  });

  it("leaving a channel saves the lines that weren't saved yet, so they are back when you add it again", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const internal = chat as unknown as ServerInternals & { enqueue: (message: ChatMessage) => void };
    vi.spyOn(internal.read, "join").mockImplementation(() => undefined);
    internal.enqueue(line("geckotown", "saved in time"));
    await chat.flushSavedHistory();

    putMessage("geckotown", line("geckotown", "seen before leaving"));
    putMessage("geckotown", { ...line("geckotown", "still sending", "send-1"), self: true, pending: "sending" });
    putMessage("geckotown", line("geckotown", "the divider", "hist-boundary:geckotown"));
    // The last one isn't even on screen yet.
    internal.enqueue(line("geckotown", "just in"));
    chat.removeChannel("geckotown");
    await vi.advanceTimersByTimeAsync(0);
    expect(parseLog(memory.get(HISTORY_KEY)).map((message) => message.text)).toEqual(["saved in time", "seen before leaving", "just in"]);

    chat.addChannel("geckotown");
    await vi.advanceTimersByTimeAsync(0);
    expect(useChat.getState().channels.geckotown.messages.map((message) => message.text).slice(0, 3)).toEqual([
      "saved in time",
      "seen before leaving",
      "just in",
    ]);
  });

  it("leaving a channel writes nothing while history is off", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: false });
    putMessage("geckotown", line("geckotown", "private"));
    chat.removeChannel("geckotown");
    await vi.advanceTimersByTimeAsync(0);
    expect(memory.has(HISTORY_KEY)).toBe(false);
  });

  describe("a log that can't be written", () => {
    const enqueue = (channel: string, text: string) =>
      (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue(line(channel, text));
    let full: Set<string>;
    let warned: ReturnType<typeof vi.spyOn>;
    let good: ReturnType<typeof vi.spyOn>;
    let gone: ReturnType<typeof vi.spyOn>;
    const rounds = (n: number) => vi.advanceTimersByTimeAsync(n * HISTORY_FLUSH_MS);

    beforeEach(() => {
      full = new Set(["geckotown", "skinkstation"]);
      vi.spyOn(platform, "appendChatHistory").mockImplementation(async (channel, messages) => {
        if (full.has(channel)) throw new Error("There is not enough space on the disk.");
        return messages.length;
      });
      gone = vi.spyOn(toast, "dismiss").mockReturnValue("");
      warned = vi.spyOn(toast, "warning");
      good = vi.spyOn(toast, "success");
      seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown", "skinkstation"], channels: ["geckotown", "skinkstation"], remember: true });
      enqueue("geckotown", "one");
      enqueue("skinkstation", "two");
    });

    it("is said once, after a few tries, and again when it works", async () => {
      await rounds(2);
      expect(warned).not.toHaveBeenCalled();
      await rounds(20);
      expect(warned).toHaveBeenCalledTimes(1);
      const [title, options] = warned.mock.calls[0] as [string, { description: string; duration: number }];
      expect(title).toBe("Chat isn't being saved");
      expect(options.description).toContain("There is not enough space on the disk.");
      expect(options.duration).toBe(Number.POSITIVE_INFINITY);
      full.delete("geckotown");
      await rounds(1);
      expect(good).not.toHaveBeenCalled();
      full.clear();
      await rounds(1);
      expect(good).toHaveBeenCalledTimes(1);
      expect(good.mock.calls[0][0]).toBe("Chat is being saved again");
      // A new problem is a new message.
      full.add("geckotown");
      enqueue("geckotown", "three");
      await rounds(4);
      expect(warned).toHaveBeenCalledTimes(2);
    });

    it("says nothing about a single failure", async () => {
      await rounds(1);
      full.clear();
      await rounds(5);
      expect(warned).not.toHaveBeenCalled();
      expect(good).not.toHaveBeenCalled();
    });

    it("doesn't wait for a channel you left, or for history you turned off", async () => {
      await rounds(4);
      full.delete("skinkstation");
      chat.removeChannel("geckotown");
      await rounds(1);
      expect(good).toHaveBeenCalledTimes(1);
      full.add("skinkstation");
      enqueue("skinkstation", "three");
      await rounds(4);
      expect(warned).toHaveBeenCalledTimes(2);
      vi.spyOn(platform, "clearChatHistory").mockResolvedValue();
      chat.updateSettings({ rememberChatHistory: false });
      await rounds(1);
      expect(gone).toHaveBeenCalledTimes(2);
      expect(good).toHaveBeenCalledTimes(1);
    });
  });

  describe("a warning about saving", () => {
    const enqueue = (channel: string, text: string) =>
      (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue(line(channel, text));
    const rounds = (n: number) => vi.advanceTimersByTimeAsync(n * HISTORY_FLUSH_MS);
    let gone: ReturnType<typeof vi.spyOn>;
    let warned: ReturnType<typeof vi.spyOn>;
    let good: ReturnType<typeof vi.spyOn>;
    /** Set: the next write of geckotown waits for it, and then fails. */
    let held: Promise<void> | null;
    let working: boolean;

    beforeEach(async () => {
      held = null;
      working = false;
      vi.spyOn(platform, "appendChatHistory").mockImplementation(async (channel, messages) => {
        if (channel === "geckotown" && held) {
          await held;
          throw new Error("disk full");
        }
        if (!working) throw new Error("disk full");
        return messages.length;
      });
      gone = vi.spyOn(toast, "dismiss").mockReturnValue("");
      warned = vi.spyOn(toast, "warning");
      good = vi.spyOn(toast, "success");
      seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown", "skinkstation"], channels: ["geckotown", "skinkstation"], remember: true });
      enqueue("geckotown", "one");
      enqueue("skinkstation", "two");
      await rounds(4);
      expect(warned).toHaveBeenCalledTimes(1);
    });

    it("goes when a restored backup turns chat history off", async () => {
      chat.updateSettings({ rememberChatHistory: false }, { keepSavedHistory: true });
      expect(gone).toHaveBeenCalledTimes(1);
      expect(good).not.toHaveBeenCalled();
    });

    it.each([
      ["leave its channel", () => chat.removeChannel("geckotown")],
      ["turn chat history off", () => chat.updateSettings({ rememberChatHistory: false }, { keepSavedHistory: true })],
    ])("doesn't stay when a write fails just after you %s", async (_, act) => {
      let fail = () => {};
      held = new Promise((resolve) => (fail = resolve));
      await rounds(1);
      act();
      fail();
      await vi.advanceTimersByTimeAsync(0);
      working = true;
      await rounds(2);
      expect(gone).toHaveBeenCalledTimes(1);
      const { saveFailures } = chat as unknown as { saveFailures: Map<string, number> };
      expect([...saveFailures]).toEqual([]);
    });
  });

  describe("a write that takes a while", () => {
    let finishWrite: () => void;
    let log: string[];
    let written: string[];

    beforeEach(async () => {
      log = [];
      written = [];
      vi.spyOn(platform, "appendChatHistory").mockImplementation(async (_channel, messages) => {
        written.push(...(messages as ChatMessage[]).map((message) => message.text));
        log.push("write starts");
        await new Promise<void>((resolve) => (finishWrite = resolve));
        log.push("written");
        return messages.length;
      });
      vi.spyOn(platform, "clearChatHistory").mockImplementation(async () => void log.push("wiped"));
      seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
      const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
      enqueue(line("geckotown", "slow"));
      await vi.advanceTimersByTimeAsync(100 + HISTORY_FLUSH_MS);
      expect(log).toEqual(["write starts"]);
    });

    it("is waited for when quitting", async () => {
      // Nothing new to save, but the timer's write isn't done.
      const quitting = chat.flushSavedHistory().then(() => log.push("quit"));
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(["write starts"]);
      finishWrite();
      await quitting;
      expect(log).toEqual(["write starts", "written", "quit"]);
    });

    it("can't bring lines back after Clear history or turning history off", async () => {
      const clearing = chat.clearSavedHistory();
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(["write starts"]);
      expect(useChat.getState().channels.geckotown.messages).toEqual([]);
      finishWrite();
      await clearing;
      expect(log).toEqual(["write starts", "written", "wiped"]);
    });

    describe("when you leave the channel meanwhile", () => {
      beforeEach(() => {
        putMessage("geckotown", line("geckotown", "last words"));
        chat.removeChannel("geckotown");
      });

      it("its last lines come after that write, once, and quitting waits for them", async () => {
        const quitting = chat.flushSavedHistory().then(() => log.push("quit"));
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toEqual(["write starts"]);
        finishWrite();
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toEqual(["write starts", "written", "write starts"]);
        finishWrite();
        await quitting;
        expect(log).toEqual(["write starts", "written", "write starts", "written", "quit"]);
        expect(written).toEqual(["slow", "last words"]);
      });

      it("adding it again reads the log only after they are in it", async () => {
        vi.spyOn(platform, "loadChatHistory").mockImplementation(async () => void log.push("read"));
        vi.spyOn((chat as unknown as ServerInternals).read, "join").mockImplementation(() => undefined);
        chat.addChannel("geckotown");
        await vi.advanceTimersByTimeAsync(0);
        finishWrite();
        await vi.advanceTimersByTimeAsync(0);
        finishWrite();
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toEqual(["write starts", "written", "write starts", "written", "read"]);
      });

      it("Clear history still wipes them", async () => {
        const clearing = chat.clearSavedHistory();
        await vi.advanceTimersByTimeAsync(0);
        finishWrite();
        await vi.advanceTimersByTimeAsync(0);
        finishWrite();
        await clearing;
        expect(log).toEqual(["write starts", "written", "write starts", "written", "wiped"]);
      });

      it("turning history off still wipes the logs, and those lines are never written", async () => {
        chat.updateSettings({ rememberChatHistory: false });
        await vi.advanceTimersByTimeAsync(0);
        finishWrite();
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toEqual(["write starts", "written", "wiped"]);
        expect(written).toEqual(["slow"]);
      });
    });
  });

  it("Clear history also covers a log that is still loading", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    let loaded: (messages: ChatMessage[]) => void = () => undefined;
    vi.spyOn(platform, "loadChatHistory").mockImplementation(() => new Promise((resolve) => (loaded = resolve)));
    const restore = (chat as unknown as { restoreHistory: (channels: string[]) => Promise<void> }).restoreHistory.bind(chat);
    const loading = restore(["geckotown"]);
    vi.spyOn(platform, "clearChatHistory").mockImplementation(async () => {
      loaded([line("geckotown", "old")]);
      await loading;
      expect(useChat.getState().channels.geckotown.messages.length).toBeGreaterThan(0);
    });
    await chat.clearSavedHistory();
    expect(useChat.getState().channels.geckotown.messages).toEqual([]);
  });

  describe("chat you cleared", () => {
    const internal = chat as unknown as ServerInternals;
    const MINUTE = 60_000;
    /** What recent-messages holds. It sends all of it whatever it's asked, so only ZooChattr can leave lines out. */
    let service: string[];
    let asked: URL[];

    beforeEach(() => {
      service = [serverLine("old-1", Date.now() - 10 * MINUTE, "before the clear")];
      asked = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        asked.push(new URL(String(input)));
        return serverAnswer(service);
      });
      vi.spyOn(platform, "clearChatHistory").mockImplementation(async () => void memory.delete(HISTORY_KEY));
      seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true, publicHistory: true });
      putMessage("geckotown", { ...line("geckotown", "before the clear", "old-1"), ts: Date.now() - 10 * MINUTE });
    });

    const fill = async () => internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
    /** Chat lines on screen: no notes, no divider. */
    const shown = () =>
      useChat
        .getState()
        .channels.geckotown.messages.filter((message) => message.kind === "chat")
        .map((message) => message.text);

    /** Quits, and starts again minutes later with the settings and the log that were saved. */
    async function restart(): Promise<void> {
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      resetHistoryBookkeeping();
      const settings = sanitizeSettings(JSON.parse(memory.get(SETTINGS_KEY) ?? "{}"));
      useChat.setState({ settings, channels: { geckotown: newChannelView("geckotown") } });
      await internal.restoreHistory(["geckotown"]);
      await fill();
    }

    it("stays away after a restart; what was said later is filled in", async () => {
      const clearedAt = Date.now();
      await chat.clearSavedHistory();
      expect(shown()).toEqual([]);
      service.push(serverLine("new-1", clearedAt + MINUTE, "after the clear"));
      await restart();
      expect(asked[0].searchParams.get("after")).toBe(String(clearedAt));
      expect(shown()).toEqual(["after the clear"]);
      expect(parseLog(memory.get(HISTORY_KEY)).map((message) => message.text)).toEqual([
        "Filled in 1 message from recent-messages.",
        "after the clear",
      ]);
    });

    it("stays away when a fill was already on its way", async () => {
      useChat.setState({ channels: { geckotown: newChannelView("geckotown") } });
      const filling = internal.fetchServerHistory(["geckotown"]);
      await chat.clearSavedHistory();
      internal.applyServerHistory(await filling);
      expect(useChat.getState().channels.geckotown.messages).toEqual([]);
      expect(memory.has(HISTORY_KEY)).toBe(false);
    });

    it("stays away when you cleared it by turning history off", async () => {
      chat.updateSettings({ rememberChatHistory: false });
      await restart();
      expect(asked).toEqual([]);
      service.push(serverLine("new-1", Date.now(), "after the clear"));
      chat.updateSettings({ rememberChatHistory: true });
      await restart();
      expect(shown()).toEqual(["after the clear"]);
    });

    it("stays away after an older backup is restored or the settings are reset", async () => {
      const clearedAt = Date.now();
      await chat.clearSavedHistory();
      chat.restoreBackup({ ...DEFAULT_SETTINGS, historyClearedAt: clearedAt - 60 * MINUTE });
      expect(useChat.getState().settings.historyClearedAt).toBe(clearedAt);
      chat.resetPreferences();
      expect(useChat.getState().settings.historyClearedAt).toBe(clearedAt);
      await restart();
      expect(shown()).toEqual([]);

      // Cleared later on the PC the backup is from.
      chat.restoreBackup({ ...DEFAULT_SETTINGS, historyClearedAt: clearedAt + 60 * MINUTE });
      expect(useChat.getState().settings.historyClearedAt).toBe(clearedAt + 60 * MINUTE);
    });

    it("stays away when the PC clock is behind Twitch's", async () => {
      const twitchNow = Date.now() + 60 * MINUTE;
      receive("live-1", twitchNow, "live, by Twitch's clock");
      await vi.advanceTimersByTimeAsync(100);
      putMessage("geckotown", { ...line("geckotown", "filled in a moment ago", "filled-1"), ts: twitchNow + 1_000 });
      service = [
        serverLine("live-1", twitchNow, "live, by Twitch's clock"),
        serverLine("filled-1", twitchNow + 1_000, "filled in a moment ago"),
        serverLine("new-1", twitchNow + MINUTE, "after the clear"),
      ];
      await chat.clearSavedHistory();
      await restart();
      expect(shown()).toEqual(["after the clear"]);
    });

    it("a PC clock that was days ahead doesn't keep new chat out", async () => {
      const start = Date.now();
      vi.setSystemTime(start + 72 * 60 * MINUTE);
      await chat.clearSavedHistory();
      vi.setSystemTime(start + MINUTE);
      // The first live line after the clear gives the real time.
      receive("live-1", start + MINUTE, "live again");
      service.push(serverLine("live-1", start + MINUTE, "live again"), serverLine("new-1", start + 2 * MINUTE, "said while closed"));
      await vi.advanceTimersByTimeAsync(100);
      await chat.flushSavedHistory();
      await restart();
      expect(shown()).toEqual(["live again", "said while closed"]);
    });
  });

  it("says so when Clear history fails", async () => {
    const error = vi.spyOn(toast, "error");
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    vi.spyOn(platform, "clearChatHistory").mockRejectedValue("The file is in use.");
    await chat.clearSavedHistory();
    expect(error).toHaveBeenCalledWith("Couldn't clear saved chat history", { description: "The file is in use." });
  });

  it("does not write history when remember is off", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: false });
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    enqueue(line("geckotown", "quiet", "quiet-1"));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS + 1_000);
    await chat.flushSavedHistory();
    expect(memory.has("zoochattr.chat.geckotown")).toBe(false);
  });

  it("loads the file and keeps lines that arrived while it was loading", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const saved = line("geckotown", "from disk", "disk-1");
    const arrived = line("geckotown", "while loading", "live-1");
    const original = `${JSON.stringify(saved)}\n`;
    memory.set("zoochattr.chat.geckotown", original);
    putMessage("geckotown", { ...saved, deleted: true });
    putMessage("geckotown", arrived);
    const restore = (chat as unknown as { restoreHistory: (channels: string[]) => Promise<void> }).restoreHistory.bind(chat);
    await restore(["geckotown"]);
    const messages = useChat.getState().channels.geckotown.messages;
    expect(messages.filter((message) => message.id === "disk-1")).toHaveLength(1);
    expect(messages.find((message) => message.id === "disk-1")?.deleted).toBe(true);
    expect(messages.some((message) => message.id === "live-1")).toBe(true);
    expect(messages.some((message) => message.id.startsWith("hist-boundary:"))).toBe(true);
    expect(memory.get("zoochattr.chat.geckotown")).toBe(original);
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_MS);
    const next = memory.get("zoochattr.chat.geckotown") ?? "";
    expect(next.startsWith(original)).toBe(true);
    const ids = parseLog(next).map((message) => message.id);
    expect(ids.filter((id) => id === "disk-1")).toHaveLength(2);
    expect(ids).toContain("live-1");
    expect(parseLog(next).filter((message) => message.id === "disk-1").at(-1)?.deleted).toBe(true);
  });

  it("fills the gap from the history server above the divider and writes it once", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    useHistoryServer();
    const now = Date.now();
    const saved = { ...line("geckotown", "before quitting", "saved-1"), ts: now - 10 * 60_000 };
    memory.set("zoochattr.chat.geckotown", `${JSON.stringify(saved)}\n`);
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(new URL(String(input)));
      if (new Headers(init?.headers).get("Authorization") !== "Bearer secret") return serverAnswer([], 401);
      return serverAnswer([
        serverLine("saved-1", saved.ts, "before quitting"),
        serverLine("gap-1", now - 5 * 60_000, "while you were away"),
        serverLine("gap-2", now - 4 * 60_000, "still away"),
      ]);
    });
    const internal = chat as unknown as ServerInternals;
    await internal.restoreHistory(["geckotown"]);
    internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));

    expect(asked[0].searchParams.get("after")).toBe(String(saved.ts - 120_000));
    const shape = (messages: ChatMessage[]) =>
      messages.map((message) => (message.id.startsWith("hist-boundary:") ? "|" : message.kind === "system" ? "note" : message.id));
    const messages = useChat.getState().channels.geckotown.messages;
    expect(shape(messages)).toEqual(["saved-1", "note", "gap-1", "gap-2", "|"]);
    expect(messages[1].text).toBe("Filled in 2 messages from your history server.");

    await internal.historyWriting.get("geckotown");
    expect(shape(parseLog(memory.get("zoochattr.chat.geckotown")))).toEqual(["saved-1", "note", "gap-1", "gap-2"]);

    // Asking again finds nothing new.
    internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
    expect(shape(useChat.getState().channels.geckotown.messages)).toEqual(["saved-1", "note", "gap-1", "gap-2", "|"]);
  });

  it("joins a channel only after the history server answered, so no line arrives twice", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    useHistoryServer();
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    const internal = chat as unknown as ServerInternals;
    const joined: string[] = [];
    const realJoin = internal.read.join;
    internal.read.join = (channel: string) => void joined.push(channel);
    try {
      internal.openChannel("geckotown");
      await vi.waitFor(() => expect(answer).toBeDefined());
      expect(joined).toEqual([]);
      answer?.(serverAnswer([serverLine("gap-1", Date.now() - 1_000, "said while closed")]));
      await vi.waitFor(() => expect(joined).toEqual(["geckotown"]));
      expect(useChat.getState().channels.geckotown.messages.some((message) => message.id === "gap-1")).toBe(true);
    } finally {
      internal.read.join = realJoin;
    }
  });

  it("still joins, and changes nothing, when the history server refuses the token", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    useHistoryServer();
    vi.stubGlobal("fetch", async () => serverAnswer([], 401));
    const internal = chat as unknown as ServerInternals;
    const joined: string[] = [];
    const realJoin = internal.read.join;
    internal.read.join = (channel: string) => void joined.push(channel);
    try {
      internal.openChannel("geckotown");
      await vi.waitFor(() => expect(joined).toEqual(["geckotown"]));
      expect(useChat.getState().channels.geckotown.messages).toEqual([]);
    } finally {
      internal.read.join = realJoin;
    }
  });

  it("uses the built-in history server quietly: nothing asked without a token, filled in with one", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const built = config as { builtInHistoryServer: string };
    const before = built.builtInHistoryServer;
    built.builtInHistoryServer = "https://logger.test";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return serverAnswer([serverLine("gap-1", Date.now() - 1_000, "said while closed")]);
    });
    const internal = chat as unknown as ServerInternals;
    try {
      // No token saved: no request and no warning (no fill result to report).
      expect(await internal.fetchServerHistory(["geckotown"])).toEqual([]);
      expect(asked).toEqual([]);

      tabMemory.set("zoochattr.historyToken", "secret");
      internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
      expect(asked[0]?.startsWith("https://logger.test/")).toBe(true);
      expect(useChat.getState().channels.geckotown.messages.some((message) => message.id === "gap-1")).toBe(true);

      // The credential store can't be read: still no warning for the built-in address.
      tabMemory.delete("zoochattr.historyToken");
      vi.stubGlobal("sessionStorage", {
        getItem: () => {
          throw new Error("store locked");
        },
        setItem: () => undefined,
        removeItem: () => undefined,
        clear: () => undefined,
      });
      asked.length = 0;
      expect(await internal.fetchServerHistory(["geckotown"])).toEqual([]);
      expect(asked).toEqual([]);
      installStorage();

      // Switched off in Settings: the built-in address isn't used either.
      useChat.setState((s) => ({ settings: { ...s.settings, historyServerOff: true } }));
      asked.length = 0;
      expect(await internal.fetchServerHistory(["geckotown"])).toEqual([]);
      expect(asked).toEqual([]);
    } finally {
      built.builtInHistoryServer = before;
    }
  });

  it("still warns when a typed history server has no token", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    useChat.setState((s) => ({ settings: { ...s.settings, historyServer: "https://logger.test" } }));
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return serverAnswer([]);
    });
    const fills = (await (chat as unknown as ServerInternals).fetchServerHistory(["geckotown"])) as { error?: unknown }[];
    expect(asked).toEqual([]);
    expect(fills).toHaveLength(1);
    expect((fills[0].error as { problem?: string }).problem).toBe("unauthorized");
  });

  it("fills in from public recent-messages when no read token is saved for the built-in server", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true, publicHistory: true });
    const built = config as { builtInHistoryServer: string };
    const before = built.builtInHistoryServer;
    built.builtInHistoryServer = "https://logger.test";
    const now = Date.now();
    const saved = { ...line("geckotown", "before quitting", "saved-1"), ts: now - 10 * 60 * 60_000 };
    memory.set("zoochattr.chat.geckotown", `${JSON.stringify(saved)}\n`);
    const asked: { url: URL; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push({ url: new URL(String(input)), auth: new Headers(init?.headers).get("Authorization") });
      // Like the real service on a first request: 200, channel_not_joined, and lines anyway.
      return new Response(
        JSON.stringify({
          messages: [serverLine("gap-1", now - 3 * 60 * 60_000, "said while closed")],
          error: "not joined",
          error_code: "channel_not_joined",
        }),
        { status: 200 },
      );
    });
    const internal = chat as unknown as ServerInternals;
    const warned = vi.spyOn(toast, "warning");
    try {
      await internal.restoreHistory(["geckotown"]);
      internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
      expect(asked).toHaveLength(1);
      expect(asked[0].url.origin).toBe("https://recent-messages.robotty.de");
      expect(asked[0].url.pathname).toBe("/api/v2/recent-messages/geckotown");
      expect(asked[0].url.searchParams.get("after")).toBe(String(saved.ts - 120_000));
      expect(asked[0].url.searchParams.get("hide_moderated_messages")).toBe("true");
      expect(asked[0].auth).toBeNull();
      const messages = useChat.getState().channels.geckotown.messages;
      expect(messages.map((message) => message.id.startsWith("hist-boundary:") ? "|" : message.kind === "system" ? "note" : message.id)).toEqual([
        "saved-1",
        "note",
        "gap-1",
        "|",
      ]);
      expect(messages[1].text).toBe("Filled in 1 message from recent-messages.");
      expect(warned).not.toHaveBeenCalled();
    } finally {
      built.builtInHistoryServer = before;
    }
  });

  it("asks recent-messages for a channel your own logger doesn't record, and stays quiet when it's down", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true, publicHistory: true });
    useHistoryServer();
    const asked: string[] = [];
    let publicDown = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      asked.push(url.origin);
      if (url.origin === "https://logger.test") {
        return new Response(JSON.stringify({ messages: [], error: "not recorded", error_code: "channel_not_joined" }), { status: 404 });
      }
      if (publicDown) throw new TypeError("Failed to fetch");
      return serverAnswer([serverLine("gap-1", Date.now() - 1_000, "said while closed")]);
    });
    const internal = chat as unknown as ServerInternals;
    const warned = vi.spyOn(toast, "warning");
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
    expect(asked).toEqual(["https://logger.test", "https://recent-messages.robotty.de"]);
    expect(useChat.getState().channels.geckotown.messages.some((message) => message.id === "gap-1")).toBe(true);

    publicDown = true;
    internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
    expect(warned).not.toHaveBeenCalled();
    expect(quiet).toHaveBeenCalled();
  });

  it("never asks recent-messages when it's switched off", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return serverAnswer([]);
    });
    expect(await (chat as unknown as ServerInternals).fetchServerHistory(["geckotown"])).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("fetches a channel's emotes again once they're an hour old, one channel per tick", () => {
    seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown", "lizardlounge"], channels: ["geckotown", "lizardlounge"] });
    useChat.setState((s) => ({
      channels: {
        geckotown: { ...s.channels.geckotown, roomId: "1" },
        lizardlounge: { ...s.channels.lizardlounge, roomId: "2" },
      },
    }));
    const internal = chat as unknown as {
      read: unknown;
      emoteLoadedAt: Map<string, number>;
      globalEmotesLoadedAt: number;
      tick: () => void;
    };
    const loadChannel = vi.spyOn(emoteRegistry, "loadChannel").mockResolvedValue();
    const loadGlobal = vi.spyOn(emoteRegistry, "loadGlobal").mockResolvedValue();
    // Earlier tests leave the shared registry with failed downloads; this test is about lists that loaded fine.
    const channelFailed = vi.spyOn(emoteRegistry, "channelNeedsRetry").mockReturnValue(false);
    const globalFailed = vi.spyOn(emoteRegistry, "globalNeedsRetry").mockReturnValue(false);
    const realRead = internal.read;
    internal.read = { status: "connected" };
    try {
      const start = Date.now();
      internal.globalEmotesLoadedAt = start;
      internal.emoteLoadedAt.set("geckotown", start);
      internal.emoteLoadedAt.set("lizardlounge", start);
      vi.setSystemTime(start + 30 * 60_000);
      internal.tick();
      expect(loadChannel).not.toHaveBeenCalled();

      vi.setSystemTime(start + 61 * 60_000);
      internal.tick();
      expect(loadChannel).toHaveBeenCalledTimes(1);
      expect(loadChannel).toHaveBeenLastCalledWith("geckotown", "1", true);
      internal.tick();
      expect(loadChannel).toHaveBeenCalledTimes(2);
      expect(loadChannel).toHaveBeenLastCalledWith("lizardlounge", "2", true);
      internal.tick();
      expect(loadChannel).toHaveBeenCalledTimes(2);
      expect(loadGlobal).not.toHaveBeenCalled();

      // Global 7TV / BTTV / FFZ sets change rarely: every 12 hours.
      vi.setSystemTime(start + 12 * 60 * 60_000 + 1);
      internal.tick();
      expect(loadGlobal).toHaveBeenCalledWith(true);
    } finally {
      internal.read = realRead;
      internal.emoteLoadedAt.clear();
      internal.globalEmotesLoadedAt = Date.now();
      loadChannel.mockRestore();
      loadGlobal.mockRestore();
      channelFailed.mockRestore();
      globalFailed.mockRestore();
    }
  });

  it("asks again after two minutes when an emote list failed to download", () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    useChat.setState((s) => ({ channels: { geckotown: { ...s.channels.geckotown, roomId: "1" } } }));
    const internal = chat as unknown as {
      read: unknown;
      emoteLoadedAt: Map<string, number>;
      globalEmotesLoadedAt: number;
      tick: () => void;
    };
    const loadChannel = vi.spyOn(emoteRegistry, "loadChannel").mockResolvedValue();
    const loadGlobal = vi.spyOn(emoteRegistry, "loadGlobal").mockResolvedValue();
    const retryChannel = vi.spyOn(emoteRegistry, "retryChannel").mockResolvedValue();
    const retryGlobal = vi.spyOn(emoteRegistry, "retryGlobal").mockResolvedValue();
    const channelFailed = vi.spyOn(emoteRegistry, "channelNeedsRetry").mockReturnValue(true);
    const globalFailed = vi.spyOn(emoteRegistry, "globalNeedsRetry").mockReturnValue(false);
    const realRead = internal.read;
    internal.read = { status: "connected" };
    try {
      const start = Date.now();
      internal.globalEmotesLoadedAt = start;
      internal.emoteLoadedAt.set("geckotown", start);
      vi.setSystemTime(start + EMOTE_RETRY_GAP_MS - 1_000);
      internal.tick();
      expect(loadChannel).not.toHaveBeenCalled();

      vi.setSystemTime(start + EMOTE_RETRY_GAP_MS + 1_000);
      internal.tick();
      expect(retryChannel).toHaveBeenCalledTimes(1);
      expect(retryChannel).toHaveBeenLastCalledWith("geckotown");
      // Still failing: not again on the next tick, and the next wait is twice as long.
      internal.tick();
      vi.setSystemTime(start + 3 * EMOTE_RETRY_GAP_MS);
      internal.tick();
      expect(retryChannel).toHaveBeenCalledTimes(1);
      vi.setSystemTime(start + 3 * EMOTE_RETRY_GAP_MS + 2_000);
      internal.tick();
      expect(retryChannel).toHaveBeenCalledTimes(2);

      // A failed global list (for example no network yet at startup) is retried the same way, not 12 hours later.
      channelFailed.mockReturnValue(false);
      globalFailed.mockReturnValue(true);
      internal.tick();
      expect(retryGlobal).toHaveBeenCalledTimes(1);
      internal.tick();
      expect(retryGlobal).toHaveBeenCalledTimes(1);

      // Only the failed source is asked again: no full reload of every list.
      expect(loadChannel).not.toHaveBeenCalled();
      expect(loadGlobal).not.toHaveBeenCalled();
    } finally {
      retryChannel.mockRestore();
      retryGlobal.mockRestore();
      (chat as unknown as { emoteRetries: Map<string, unknown> }).emoteRetries.clear();
      internal.read = realRead;
      internal.emoteLoadedAt.clear();
      internal.globalEmotesLoadedAt = Date.now();
      loadChannel.mockRestore();
      loadGlobal.mockRestore();
      channelFailed.mockRestore();
      globalFailed.mockRestore();
    }
  });

  it("flushes a message still waiting in the paint queue", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    enqueue(line("geckotown", "queued", "queued-1"));
    expect(useChat.getState().channels.geckotown.messages).toHaveLength(0);
    await chat.flushSavedHistory();
    expect(useChat.getState().channels.geckotown.messages.map((message) => message.id)).toEqual(["queued-1"]);
    expect(parseLog(memory.get("zoochattr.chat.geckotown")).map((message) => message.id)).toEqual(["queued-1"]);
  });

  it("replaces a local send when the echo arrives after the tracker expired", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    putMessage("geckotown", {
      ...line("geckotown", "hello", "send-late"),
      self: true,
      pending: "failed",
      login: "me",
      ts: Date.now(),
    });
    const internal = chat as unknown as { session: unknown; onReadMessage: (message: IrcMessage) => void };
    internal.session = {
      login: "me",
      userId: "1",
      clientId: "cid",
      accessToken: "token",
      expiresAt: Date.now() + 60_000,
      scopes: [],
    };
    internal.onReadMessage({
      raw: "",
      tags: { id: "twitch-late", login: "me", "display-name": "Me", "tmi-sent-ts": String(Date.now()) },
      prefix: "me!me@me.tmi.twitch.tv",
      nick: "me",
      command: "PRIVMSG",
      params: ["#geckotown", "hello"],
    });
    await vi.advanceTimersByTimeAsync(100);
    const messages = useChat.getState().channels.geckotown.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBe("twitch-late");
    expect(messages[0]?.pending).toBeUndefined();
    internal.session = null;
  });

  describe("your own message, saved before Twitch sent it back", () => {
    const internal = chat as unknown as ServerInternals & {
      session: unknown;
      write: unknown;
      onReadMessage: (message: IrcMessage | null) => void;
      onWriteMessage: (message: IrcMessage | null) => void;
    };
    const ownLine = (id: string, text: string) =>
      `@id=${id};display-name=Me;tmi-sent-ts=${Date.now()};user-id=1 :me!me@me.tmi.twitch.tv PRIVMSG #geckotown :${text}`;
    const shown = () => useChat.getState().channels.geckotown.messages;

    beforeEach(async () => {
      seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
      internal.session = { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: 1, scopes: [] };
      internal.write = { privmsg: () => true };
      expect(chat.send("geckotown", "good morning").ok).toBe(true);
      // Twitch confirms it on the sending connection, then the 30 s save runs.
      internal.onWriteMessage(parseIrcLine("@mod=0 :tmi.twitch.tv USERSTATE #geckotown"));
      await chat.flushSavedHistory();
      expect(parseLog(memory.get(HISTORY_KEY)).map((message) => message.text)).toEqual(["good morning"]);
    });

    afterEach(() => {
      internal.session = null;
      internal.write = null;
    });

    /** Quits (the last save), then starts again with what is in the log. */
    async function restart(): Promise<void> {
      await chat.flushSavedHistory();
      resetHistoryBookkeeping();
      useChat.setState({ channels: { geckotown: newChannelView("geckotown") } });
      await internal.restoreHistory(["geckotown"]);
    }

    it("is there once after a restart", async () => {
      internal.onReadMessage(parseIrcLine(ownLine("twitch-1", "good morning")));
      expect(shown().map((message) => message.id)).toEqual(["twitch-1"]);
      await restart();
      expect(shown().filter((message) => message.text === "good morning").map((message) => message.id)).toEqual(["twitch-1"]);
    });

    it("is there once when it never came back but the history server has it", async () => {
      await restart();
      useHistoryServer();
      vi.stubGlobal("fetch", async () =>
        serverAnswer([ownLine("twitch-1", "good morning"), serverLine("gap-1", Date.now() + 1_000, "said while closed")]),
      );
      internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
      expect(shown().map((message) => message.text)).toEqual([
        "good morning",
        "Filled in 1 message from your history server.",
        "said while closed",
        "Earlier session — new messages appear below",
      ]);
      expect(shown()[0].id).toBe("twitch-1");

      // Saved with Twitch's id too, and known by it: a late echo doesn't show it again.
      const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
      internal.onReadMessage(parseIrcLine(ownLine("twitch-1", "good morning")));
      expect(debug).toHaveBeenCalled();
      await restart();
      expect(shown().filter((message) => message.text === "good morning").map((message) => message.id)).toEqual(["twitch-1"]);
    });
  });

  it("shows a live PRIVMSG once when Twitch delivers it twice", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    const internal = chat as unknown as { onReadMessage: (message: IrcMessage) => void };
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const privmsg = (id: string | undefined, text: string): IrcMessage => ({
      raw: "",
      tags: { ...(id ? { id } : {}), login: "ada", "display-name": "Ada", "tmi-sent-ts": String(Date.now()) },
      prefix: "ada!ada@ada.tmi.twitch.tv",
      nick: "ada",
      command: "PRIVMSG",
      params: ["#geckotown", text],
    });
    try {
      internal.onReadMessage(privmsg("twice-1", "hello"));
      internal.onReadMessage(privmsg("twice-1", "hello"));
      // No id: never checked, so both show.
      internal.onReadMessage(privmsg(undefined, "no id"));
      internal.onReadMessage(privmsg(undefined, "no id"));
      await vi.advanceTimersByTimeAsync(100);
      const texts = useChat.getState().channels.geckotown.messages.map((message) => message.text);
      expect(texts).toEqual(["hello", "no id", "no id"]);
      expect(debug).toHaveBeenCalledWith("[zoochattr] dropped duplicate", "geckotown", "twice-1", "ada");
    } finally {
      debug.mockRestore();
    }
  });

  it("drops a live line the history server already filled in", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    useHistoryServer();
    vi.stubGlobal("fetch", async () => serverAnswer([serverLine("gap-1", Date.now() - 1_000, "said while closed")]));
    const internal = chat as unknown as ServerInternals & { onReadMessage: (message: IrcMessage) => void };
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    try {
      await internal.restoreHistory(["geckotown"]);
      internal.applyServerHistory(await internal.fetchServerHistory(["geckotown"]));
      internal.onReadMessage({
        raw: "",
        tags: { id: "gap-1", login: "ada", "display-name": "Ada", "tmi-sent-ts": String(Date.now()) },
        prefix: "ada!ada@ada.tmi.twitch.tv",
        nick: "ada",
        command: "PRIVMSG",
        params: ["#geckotown", "said while closed"],
      });
      await vi.advanceTimersByTimeAsync(100);
      const ids = useChat.getState().channels.geckotown.messages.map((message) => message.id);
      expect(ids.filter((id) => id === "gap-1")).toHaveLength(1);
    } finally {
      debug.mockRestore();
    }
  });

  it("remembers people who spoke, newest first, and forgets them when you leave", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    const enqueue = (chat as unknown as { enqueue: (message: ChatMessage) => void }).enqueue.bind(chat);
    enqueue({ ...line("geckotown", "hi", "a"), login: "ada", displayName: "Ada" });
    enqueue({ ...line("geckotown", "yo", "b"), login: "bea", displayName: "Bea" });
    enqueue({ ...line("geckotown", "me", "c"), login: "me", displayName: "Me", self: true });
    enqueue({ ...line(ALL_CHANNELS, "everywhere", "sys"), kind: "system", login: "mod", displayName: "Mod" });
    await vi.advanceTimersByTimeAsync(100);
    expect(chat.activeChatters("geckotown").map((user) => user.login)).toEqual(["bea", "ada"]);
    chat.removeChannel("geckotown");
    expect(chat.activeChatters("geckotown")).toEqual([]);
  });

  it("seeds chatter names from restored history, newest last in the file", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"], remember: true });
    const older = { ...line("geckotown", "old", "disk-ada"), login: "ada", displayName: "Ada" };
    const newer = { ...line("geckotown", "new", "disk-bea"), login: "bea", displayName: "Bea" };
    memory.set("zoochattr.chat.geckotown", `${JSON.stringify(older)}\n${JSON.stringify(newer)}\n`);
    putMessage("geckotown", { ...line("geckotown", "live", "live-cy"), login: "cy", displayName: "Cy" });
    const restore = (chat as unknown as { restoreHistory: (channels: string[]) => Promise<void> }).restoreHistory.bind(chat);
    await restore(["geckotown"]);
    expect(chat.activeChatters("geckotown").map((user) => user.login)).toEqual(["cy", "bea", "ada"]);
  });

  it("drops your own name from tab completion once you are logged in", () => {
    const internal = chat as unknown as {
      chatterLists: Map<string, { login: string; displayName: string }[]>;
      setSession: (session: unknown, remembered?: boolean) => void;
    };
    internal.chatterLists.set("geckotown", [
      { login: "me", displayName: "Me" },
      { login: "ada", displayName: "Ada" },
    ]);
    internal.setSession(
      { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: 1, scopes: [] },
      true,
    );
    expect(chat.activeChatters("geckotown").map((user) => user.login)).toEqual(["ada"]);
    internal.setSession(null);
  });

  it("sends a reply tag and shows who you are answering", async () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    const sent: { channel: string; text: string; reply?: string }[] = [];
    const internal = chat as unknown as {
      session: unknown;
      write: { privmsg: (channel: string, text: string, reply?: string) => boolean };
    };
    internal.session = { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: 1, scopes: [] };
    internal.write = {
      privmsg(channel: string, text: string, reply?: string) {
        sent.push({ channel, text, reply });
        return true;
      },
    };
    const parent = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    expect(chat.send("geckotown", "hello", { id: "send-not-real", login: "ada", displayName: "Ada", text: "yo" }).ok).toBe(false);
    expect(sent).toEqual([]);
    expect(
      chat.send("geckotown", "hello", { id: parent, login: "ada", displayName: "Ada", text: "yo there" }).ok,
    ).toBe(true);
    expect(sent).toEqual([{ channel: "geckotown", text: "hello", reply: parent }]);
    sent.length = 0;
    expect(chat.send("geckotown", "line one\r\nJOIN #other").ok).toBe(true);
    expect(sent).toEqual([{ channel: "geckotown", text: "line one JOIN #other", reply: undefined }]);
    await vi.advanceTimersByTimeAsync(100);
    const row = useChat.getState().channels.geckotown.messages[0];
    expect(row?.reply).toEqual({ login: "ada", displayName: "Ada", text: "yo there" });
    expect(row?.pending).toBe("sending");
    internal.session = null;
    internal.write = undefined as unknown as typeof internal.write;
  });

  describe("a message you send", () => {
    const internal = chat as unknown as {
      session: unknown;
      write: { privmsg: () => boolean } | null;
      enqueue: (message: ChatMessage) => void;
      onReadMessage: (message: IrcMessage) => void;
      onNotice: (message: IrcMessage, fromWrite: boolean) => void;
    };
    const irc = (command: string, channel: string, text: string, tags: Record<string, string>): IrcMessage => ({
      raw: "",
      tags,
      prefix: "me!me@me.tmi.twitch.tv",
      nick: "me",
      command,
      params: [`#${channel}`, text],
    });
    const reject = (channel: string, reason: string) =>
      internal.onNotice(irc("NOTICE", channel, reason, { "msg-id": "msg_ratelimit" }), true);
    /** Whether the red "Not sent" line is on screen with nothing over it. */
    let lineInView = false;
    const toasts = () => toast.getToasts().map((t) => ("title" in t ? [t.title, t.description] : []));

    beforeEach(() => {
      lineInView = false;
      const redLine = {
        getBoundingClientRect: () => ({ left: 0, top: 0, height: 10 }),
        contains: (hit: unknown) => hit === redLine,
      };
      vi.stubGlobal("document", {
        hasFocus: () => true,
        querySelector: () => (lineInView ? redLine : null),
        elementFromPoint: () => (lineInView ? redLine : null),
      });
      vi.stubGlobal("requestAnimationFrame", () => 0);
      toast.dismiss();
      seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown", "lizardlounge"], channels: ["geckotown", "lizardlounge"] });
      internal.session = { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: Date.now() + 60_000, scopes: [] };
      internal.write = { privmsg: () => true };
    });

    afterEach(() => {
      chat.setWindowSeen(true);
      lineInView = true;
      vi.advanceTimersByTime(20_000);
      toast.dismiss();
    });

    it("takes that chat's log back to live; a refused one and everybody else's lines don't", () => {
      const sent = (channel: string) => useChat.getState().channels[channel].sent ?? 0;
      expect(chat.send("geckotown", "hello").ok).toBe(true);
      expect(sent("geckotown")).toBe(1);
      expect(sent("lizardlounge")).toBe(0);
      internal.enqueue(line("geckotown", "somebody else"));
      internal.enqueue({ ...line("geckotown", "me, on my phone"), self: true });
      vi.advanceTimersByTime(100);
      expect(chat.send("geckotown", "/ban someone").ok).toBe(false);
      expect(sent("geckotown")).toBe(1);
      expect(chat.send("geckotown", "hello again").ok).toBe(true);
      expect(sent("geckotown")).toBe(2);
    });

    it("says in a toast that it wasn't sent, where and why, when you can't see its row", () => {
      chat.send("lizardlounge", "hello");
      reject("lizardlounge", "You are sending messages too quickly.");
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toEqual([["Your message to #lizardlounge wasn't sent", "You are sending messages too quickly."]]);
    });

    it("says it too when Twitch never confirms the message", () => {
      chat.send("geckotown", "hello");
      vi.advanceTimersByTime(9_900);
      expect(toasts()).toEqual([]);
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toEqual([
        ["Your message to #geckotown wasn't sent", "Twitch never confirmed this message, so it probably wasn't sent."],
      ]);
    });

    it("needs no toast when you can read the red line under it", () => {
      lineInView = true;
      chat.send("geckotown", "hello");
      reject("geckotown", "Slow down.");
      vi.advanceTimersByTime(3_000);
      lineInView = false;
      vi.advanceTimersByTime(3_000);
      expect(toasts()).toEqual([]);
    });

    it("says it after all when busy chat pushes the red line away before you could read it", () => {
      lineInView = true;
      chat.send("geckotown", "hello");
      reject("geckotown", "Slow down.");
      vi.advanceTimersByTime(600);
      expect(toasts()).toEqual([]);
      lineInView = false;
      vi.advanceTimersByTime(600);
      expect(toasts()).toHaveLength(1);
    });

    it("takes the toast away as soon as the red line comes into view", () => {
      chat.send("geckotown", "hello");
      reject("geckotown", "Slow down.");
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toHaveLength(1);
      lineInView = true;
      vi.advanceTimersByTime(300);
      expect(toasts()).toEqual([]);
      lineInView = false;
      vi.advanceTimersByTime(3_000);
      expect(toasts()).toEqual([]);
    });

    it("takes the toast away when Twitch confirms the message after all", () => {
      chat.send("geckotown", "hello");
      vi.advanceTimersByTime(11_000);
      expect(toasts()).toHaveLength(1);
      internal.onReadMessage(irc("PRIVMSG", "geckotown", "hello", { id: "twitch-1", "tmi-sent-ts": String(Date.now()) }));
      vi.advanceTimersByTime(3_000);
      expect(useChat.getState().channels.geckotown.messages.map((m) => [m.id, m.pending])).toEqual([["twitch-1", undefined]]);
      expect(toasts()).toEqual([]);
    });

    it("waits with the toast while the window is in the tray", () => {
      chat.send("geckotown", "hello");
      chat.setWindowSeen(false);
      reject("geckotown", "Slow down.");
      vi.advanceTimersByTime(60_000);
      expect(toasts()).toEqual([]);
      chat.setWindowSeen(true);
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toEqual([["Your message to #geckotown wasn't sent", "Slow down."]]);
    });

    it("stops looking for the red line once you closed the toast", () => {
      const before = vi.getTimerCount();
      chat.send("geckotown", "hello");
      reject("geckotown", "Slow down.");
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toHaveLength(1);
      toast.dismiss();
      vi.advanceTimersByTime(1_000);
      expect(toasts()).toEqual([]);
      expect(vi.getTimerCount()).toBe(before);
    });
  });

  it("clears a reply aimed at a channel you leave", () => {
    seed({ mode: "focused", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown", "other"] });
    useUi.setState({
      replyTo: {
        channel: "geckotown",
        id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        login: "ada",
        displayName: "Ada",
        text: "hi",
        nonce: 1,
      },
    });
    chat.removeChannel("geckotown");
    expect(useUi.getState().replyTo).toBeNull();
  });
});

describe("follow list states for the channel picker", () => {
  const session = {
    clientId: "cid",
    login: "me",
    userId: "42",
    accessToken: "test-only",
    expiresAt: Date.now() + 3_600_000,
    scopes: ["chat:read", "chat:edit", "user:read:follows"],
  };
  const internal = chat as unknown as {
    session: unknown;
    liveTimer: ReturnType<typeof setInterval> | null;
    followsGeneration: number;
    armFollows: () => void;
  };

  beforeEach(() => {
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
    internal.session = session;
    internal.liveTimer = setInterval(() => undefined, 1_000_000);
    useChat.setState({ follows: {}, followsState: "loading", live: null });
  });

  afterEach(() => {
    if (internal.liveTimer) clearInterval(internal.liveTimer);
    internal.liveTimer = null;
    internal.session = null;
    vi.unstubAllGlobals();
  });

  it("shows an error when the first fetch fails, and Retry loads the list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    chat.retryFollows();
    expect(useChat.getState().followsState).toBe("loading");
    await vi.waitFor(() => expect(useChat.getState().followsState).toBe("error"));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        new Response(
          JSON.stringify({
            data: url.includes("/channels/followed")
              ? [{ broadcaster_id: "1", broadcaster_login: "geckotown", broadcaster_name: "GeckoTown", followed_at: "2026-01-01T00:00:00Z" }]
              : [],
            pagination: {},
          }),
          { status: 200 },
        ),
      ),
    );
    chat.retryFollows();
    await vi.waitFor(() => expect(useChat.getState().followsState).toBe("ok"));
    expect(Object.keys(useChat.getState().follows)).toEqual(["geckotown"]);
  });

  it("keeps a list it already has when a later fetch fails", async () => {
    useChat.setState({ follows: { geckotown: { displayName: "GeckoTown", followedAt: "2026-01-01T00:00:00Z" } }, followsState: "ok" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    chat.retryFollows();
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useChat.getState().followsState).toBe("ok");
    expect(Object.keys(useChat.getState().follows)).toEqual(["geckotown"]);
  });

  it("asks for no live dots during a night in the tray, keeps the login fresh, and catches up when you're back", async () => {
    vi.useFakeTimers();
    seed({ mode: "grid", focused: "geckotown", gridChannels: ["geckotown"], channels: ["geckotown"] });
    const saved = vi.spyOn(platform, "saveSession").mockResolvedValue();
    const hour = 3_600_000;
    const renewed = { access_token: "next", refresh_token: "next", expires_in: 4 * 3600, scope: session.scopes };
    let asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(url.endsWith("/oauth2/token") ? renewed : { data: [], pagination: {} }), { status: 200 });
    });
    try {
      internal.session = { ...session, refreshToken: "first", expiresAt: Date.now() + 4 * hour };
      internal.armFollows();
      await vi.advanceTimersByTimeAsync(1_000);
      asked = [];
      chat.setWindowSeen(false);
      await vi.advanceTimersByTimeAsync(10 * hour);
      expect(asked.filter((url) => !url.endsWith("/oauth2/token"))).toEqual([]);
      expect((internal.session as { expiresAt: number }).expiresAt).toBeGreaterThan(Date.now());

      chat.setWindowSeen(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(asked.some((url) => url.includes("/streams"))).toBe(true);
    } finally {
      chat.setWindowSeen(true);
      saved.mockRestore();
      if (internal.liveTimer) clearInterval(internal.liveTimer);
      vi.useRealTimers();
    }
  });

  it("does nothing while logged out", () => {
    internal.session = null;
    useChat.setState({ followsState: "off" });
    chat.retryFollows();
    expect(useChat.getState().followsState).toBe("off");
  });
});
