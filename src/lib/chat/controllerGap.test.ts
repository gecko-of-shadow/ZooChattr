import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { chat } from "@/lib/chat/controller";
import { isHistoryBoundary, sanitizeHistory } from "@/lib/chat/history";
import { config } from "@/lib/config";
import { emoteRegistry } from "@/lib/emotes/registry";
import { parseIrcLine, type IrcMessage } from "@/lib/irc/parser";
import { mentionChimesPlayed } from "@/lib/notify";
import * as live from "@/lib/tts/live";
import { useChat } from "@/store/chat";
import { DEFAULT_SETTINGS, type Settings } from "@/store/settings";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** How long a line takes from Twitch to here. */
const LATENCY = 50;

const LOST = "Lost the connection to Twitch chat (Connection lost (code 1006)). Reconnecting…";
const BACK = "Reconnected.";
const NOT_FILLED = "Couldn't fill in what was said while ZooChattr was offline.";
const BACK_MISSED = "Reconnected. Anything said while ZooChattr was offline was missed.";

const internal = chat as unknown as {
  session: unknown;
  write: unknown;
  read: { start: () => void; stop: () => void };
  onWriteMessage: (message: IrcMessage | null) => void;
};

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("chat missed while the connection was down", () => {
  /** Whether this PC reaches Twitch. While it doesn't, chat goes on without it. */
  let online: boolean;
  /** How far Twitch's clock is ahead of this PC's. */
  let clockOff: number;
  let sockets: Socket[];
  /** What a history service heard: every line said, whether or not it arrived here. */
  let heard: { channel: string; ts: number; line: string }[];
  let serviceUp: boolean;
  let asked: { at: number; url: URL }[];
  /** Runs while the service writes its answer. */
  let whileAnswering: (() => void) | null;
  let storage: Map<string, string>;

  /** A connection to Twitch's chat server, which lets anyone in, confirms each JOIN and answers each PING. */
  class Socket {
    readyState = 0;
    joined = new Set<string>();
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    onerror: (() => void) | null = null;

    constructor() {
      sockets.push(this);
      setTimeout(() => {
        if (!online) return this.cut();
        this.readyState = 1;
        this.onopen?.();
      }, LATENCY);
    }
    send(data: string): void {
      const [command, name] = data.trim().split(" ");
      if (command === "NICK") this.deliver(`:tmi.twitch.tv 001 ${name} :Welcome, GLHF!`);
      if (command === "PING") this.deliver(`:tmi.twitch.tv PONG tmi.twitch.tv ${name}`);
      if (command !== "JOIN") return;
      this.joined.add(name.slice(1));
      this.deliver(`@room-id=1 :tmi.twitch.tv ROOMSTATE ${name}`);
    }
    deliver(line: string, delay = LATENCY): void {
      setTimeout(() => {
        if (online && this.readyState === 1) this.onmessage?.({ data: `${line}\r\n` });
      }, delay);
    }
    close(): void {
      this.readyState = 3;
    }
    cut(): void {
      this.readyState = 3;
      this.onclose?.({ code: 1006 });
    }
  }

  const twitchNow = () => Date.now() + clockOff;

  /** A chat line as Twitch writes it. */
  function line(text: string, channel: string, login: string): { channel: string; ts: number; line: string } {
    const ts = twitchNow();
    const tags = `id=m${heard.length + 1};display-name=${login};tmi-sent-ts=${ts};user-id=7`;
    return { channel, ts, line: `@${tags} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${channel} :${text}` };
  }

  /** Someone says something. It arrives here only when the channel is joined on a connection that works. */
  function say(text: string, { channel = "geckotown", login = "ada", delay = LATENCY } = {}): void {
    const said = line(text, channel, login);
    heard.push(said);
    const socket = sockets.at(-1);
    if (online && socket?.joined.has(channel)) socket.deliver(said.line, delay);
  }

  /** Opens the channels, with history on and a history server of your own. Nothing is saved yet and nothing was said. */
  async function start(settings: Partial<Settings> = {}, channels = ["geckotown"]): Promise<void> {
    useChat.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        gridChannels: channels,
        mode: "grid",
        focused: channels[0],
        rememberChatHistory: true,
        historyServer: "https://logger.test",
        publicRecentMessages: false,
        ...settings,
      },
      channels: {},
    });
    internal.read.start();
    for (const channel of channels) chat.addChannel(channel, { toGrid: false });
    await pass(SECOND);
    // Only what is asked for after a drop counts here.
    asked.length = 0;
  }

  async function lose(): Promise<void> {
    online = false;
    sockets.at(-1)?.cut();
    await pass(SECOND);
  }

  async function comeBack(): Promise<void> {
    online = true;
    chat.retryNow();
    await pass(SECOND);
  }

  const messages = (channel = "geckotown") => useChat.getState().channels[channel].messages;
  /** Every row in order, "|" for the "Earlier session" divider. */
  const rows = (channel?: string) => messages(channel).map((message) => (isHistoryBoundary(message) ? "|" : message.text));
  const saved = () =>
    (storage.get("zoochattr.chat.geckotown") ?? "")
      .split("\n")
      .filter(Boolean)
      .map((row) => JSON.parse(row) as { id: string });

  beforeEach(() => {
    vi.useFakeTimers();
    online = true;
    clockOff = 0;
    sockets = [];
    heard = [];
    serviceUp = true;
    asked = [];
    whileAnswering = null;
    storage = new Map();
    const store = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    };
    storage.set("zoochattr.historyToken", "secret");
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("sessionStorage", store);
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      asked.push({ at: Date.now(), url });
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (!serviceUp || !online) throw new TypeError("Failed to fetch");
      whileAnswering?.();
      const after = Number(url.searchParams.get("after") ?? 0);
      const before = Number(url.searchParams.get("before") ?? Infinity);
      const channel = url.pathname.split("/").at(-1);
      const lines = heard.filter((said) => said.channel === channel && said.ts > after && said.ts < before).map((said) => said.line);
      return new Response(JSON.stringify({ messages: lines.slice(-Number(url.searchParams.get("limit"))) }));
    });
    vi.spyOn(emoteRegistry, "loadChannel").mockResolvedValue();
    (config as { builtInHistoryServer: string }).builtInHistoryServer = "";
    reset();
  });

  afterEach(() => {
    internal.read.stop();
    for (const channel of Object.keys(useChat.getState().channels)) chat.removeChannel(channel);
    reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The controller is one for all test files: puts back what a run of the app leaves in it. */
  function reset(): void {
    Object.assign(internal, { session: null, write: null, everConnected: false, dropAnnounced: false });
    Object.assign(internal, { twitchTime: 0, gapsAskedAt: 0, hasHistoryToken: false });
    Object.assign(internal.read, { joinHistory: [] });
  }

  it("is filled in between the lines from before and after, under a note, and stays after a restart", async () => {
    await start();
    say("before");
    await pass(SECOND);
    await lose();
    say("missed 1");
    await pass(20 * SECOND);
    say("missed 2");
    await comeBack();
    say("after");
    await pass(10 * SECOND);
    expect(rows()).toEqual(["before", LOST, BACK, "Filled in 2 messages from your history server.", "missed 1", "missed 2", "after"]);

    await chat.flushSavedHistory();
    const ids = saved().map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    const loaded = sanitizeHistory(saved()).filter((message) => message.kind === "chat");
    expect(loaded.map((message) => message.text)).toEqual(["before", "missed 1", "missed 2", "after"]);
  });

  it("shows nothing when nothing was missed, not even for a line that is still on its way", async () => {
    await start();
    say("before");
    await pass(SECOND);
    await lose();
    await pass(2 * SECOND);
    await comeBack();
    say("after");
    // The service heard it already, so it's in the answer before it arrives here.
    whileAnswering = () => say("just now", { delay: 600 });
    await pass(10 * SECOND);
    expect(asked).toHaveLength(1);
    expect(rows()).toEqual(["before", LOST, BACK, "after", "just now"]);
  });

  it("is asked for from just before the last line that arrived, at each drop", async () => {
    await start();
    for (const text of ["morning", "evening"]) {
      say(text);
      await pass(SECOND);
      await lose();
      await comeBack();
      await pass(8 * HOUR);
    }
    const starts = asked.map((request) => Number(request.url.searchParams.get("after")));
    expect(starts).toHaveLength(2);
    starts.forEach((after, index) => {
      expect(after).toBeLessThan(heard[index].ts);
      expect(after).toBeGreaterThan(heard[index].ts - MINUTE);
    });
  });

  it("is filled in after a night asleep", async () => {
    await start();
    say("good night");
    await pass(SECOND);
    // Asleep nothing runs here, and nothing says that the connection is gone.
    online = false;
    for (let hour = 1; hour <= 8; hour++) {
      vi.setSystemTime(Date.now() + HOUR);
      say(`hour ${hour}`);
    }
    vi.setSystemTime(Date.now() + HOUR);
    sockets.at(-1)?.cut();
    await comeBack();
    say("good morning");
    await pass(10 * SECOND);
    const missed = Array.from({ length: 8 }, (_, index) => `hour ${index + 1}`);
    expect(rows()).toEqual(["good night", LOST, BACK, "Filled in 8 messages from your history server.", ...missed, "good morning"]);
  });

  it("is asked for once a connection that keeps dropping holds, from before the first drop", async () => {
    await start();
    say("before");
    await pass(SECOND);
    const rounds = Array.from({ length: 10 }, (_, index) => index + 1);
    for (const round of rounds) {
      await lose();
      say(`missed ${round}`);
      await comeBack();
      say(`live ${round}`);
      await pass(2 * SECOND);
    }
    await lose();
    say("missed at the end");
    await pass(20 * SECOND);
    expect(asked).toEqual([]);
    await comeBack();
    await pass(10 * SECOND);
    expect(asked).toHaveLength(1);
    expect(messages().filter((message) => message.kind === "chat").map((message) => message.text)).toEqual([
      "before",
      ...rounds.flatMap((round) => [`missed ${round}`, `live ${round}`]),
      "missed at the end",
    ]);
  });

  it("is asked for once a minute at most", async () => {
    await start();
    say("before");
    await pass(SECOND);
    for (let round = 1; round <= 12; round++) {
      await lose();
      say(`missed ${round}`);
      await comeBack();
      say(`live ${round}`);
      await pass(10 * SECOND);
    }
    await pass(2 * MINUTE);
    expect(asked.length).toBeGreaterThan(1);
    const pauses = asked.slice(1).map((request, index) => request.at - asked[index].at);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(MINUTE);
    expect(messages().filter((message) => message.kind === "chat").map((message) => message.text)).toEqual([
      "before",
      ...Array.from({ length: 12 }, (_, index) => [`missed ${index + 1}`, `live ${index + 1}`]).flat(),
    ]);
  });

  it("is filled in after Twitch asked for a new connection", async () => {
    await start();
    say("before");
    await pass(SECOND);
    const old = sockets.at(-1);
    old?.deliver(":tmi.twitch.tv RECONNECT");
    await pass(LATENCY + 10);
    say("missed");
    await pass(SECOND);
    expect(sockets.at(-1)).not.toBe(old);
    say("after");
    await pass(10 * SECOND);
    expect(rows()).toEqual(["before", "Filled in 1 message from your history server.", "missed", "after"]);
  });

  it("is never read aloud and never chimes", async () => {
    const aloud: string[] = [];
    vi.spyOn(live, "ttsEngine").mockReturnValue({
      removeLines: () => undefined,
      onLive: (batch: { text: string }[]) => void aloud.push(...batch.map((message) => message.text)),
    } as unknown as ReturnType<typeof live.ttsEngine>);
    await start({ mentionSound: true, mentionSoundCooldown: 0, highlightWords: ["gecko"] });
    const before = mentionChimesPlayed();
    say("a live gecko");
    await pass(SECOND);
    expect(mentionChimesPlayed()).toBe(before + 1);
    await lose();
    say("a missed gecko");
    await comeBack();
    await pass(10 * SECOND);
    expect(rows()).toContain("a missed gecko");
    expect(mentionChimesPlayed()).toBe(before + 1);
    expect(aloud).toContain("a live gecko");
    expect(aloud).not.toContain("a missed gecko");
  });

  it("is asked for once more after a minute, and then the chat says that it's missing", async () => {
    const warned = vi.spyOn(toast, "warning");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await start({ historyServer: "", publicRecentMessages: true });
    say("before");
    await pass(SECOND);
    serviceUp = false;
    await lose();
    say("missed 1");
    await comeBack();
    say("live 1");
    await pass(10 * SECOND);
    expect(asked).toHaveLength(1);
    expect(rows()).toEqual(["before", LOST, BACK, "live 1"]);

    await pass(5 * MINUTE);
    expect(asked).toHaveLength(2);
    expect(rows()).toEqual(["before", LOST, BACK, "live 1", NOT_FILLED]);
    serviceUp = true;
    say("live 2");
    await pass(SECOND);
    expect(asked).toHaveLength(2);
    await lose();
    say("missed 2");
    await comeBack();
    await pass(10 * SECOND);
    expect(rows()).toEqual([
      "before",
      LOST,
      BACK,
      "Filled in 2 messages from recent-messages.",
      "missed 1",
      "live 1",
      NOT_FILLED,
      "live 2",
      LOST,
      BACK,
      "missed 2",
    ]);
    expect(warned).not.toHaveBeenCalled();
  });

  it("is filled in a minute later when the first try fails", async () => {
    await start();
    say("before");
    await pass(SECOND);
    serviceUp = false;
    await lose();
    say("missed");
    await comeBack();
    say("live");
    await pass(10 * SECOND);
    serviceUp = true;
    await pass(2 * MINUTE);
    expect(rows()).toEqual(["before", LOST, BACK, "Filled in 1 message from your history server.", "missed", "live"]);
  });

  it("ends the wait for your own message, so nothing says that it wasn't sent", async () => {
    const failed = vi.spyOn(toast, "error");
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false, querySelector: () => null });
    await start();
    say("before");
    await pass(SECOND);
    internal.session = { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: Date.now() + HOUR, scopes: [] };
    // Twitch gets the message, but both connections drop before it can say so.
    internal.write = { privmsg: (channel: string, text: string) => (heard.push(line(text, channel, "me")), true), retryNow: () => undefined };
    expect(chat.send("geckotown", "hello all").ok).toBe(true);
    chat.setWindowSeen(false);
    await lose();
    await comeBack();
    await pass(20 * SECOND);
    expect(failed).not.toHaveBeenCalled();
    const mine = messages().filter((message) => message.text === "hello all");
    expect(mine).toHaveLength(1);
    expect(mine[0].pending).toBeUndefined();
    // The divider stood under the local copy, which is gone.
    expect(useChat.getState().channels.geckotown.readMarker).toBe(mine[0].id);
    chat.setWindowSeen(true);
    // And the same words from your phone are another message.
    say("from my phone", { login: "me" });
    await pass(SECOND);
    expect(rows()).toContain("from my phone");
  });

  it("counts mentions in chats you can't see", async () => {
    await start({ highlightWords: ["gecko"] });
    say("before");
    await pass(SECOND);
    chat.setWindowSeen(false);
    await lose();
    say("a missed gecko");
    say("missed too");
    await comeBack();
    await pass(10 * SECOND);
    expect(useChat.getState().channels.geckotown).toMatchObject({ unread: 2, mentions: 1 });
    chat.setWindowSeen(true);
  });

  it("gives one warning for all channels when your own history server is down", async () => {
    const warned = vi.spyOn(toast, "warning");
    const channels = ["geckotown", "skinkstation", "iguanaisland"];
    await start({}, channels);
    serviceUp = false;
    await lose();
    await comeBack();
    await pass(10 * SECOND);
    expect(asked).toHaveLength(channels.length);
    expect(warned).toHaveBeenCalled();
    const open = toast.getToasts().filter((entry) => "title" in entry && entry.title === "Couldn't fill in missed chat");
    expect(open).toHaveLength(1);
  });

  it("comes in one channel at a time, so many busy channels don't hold up the window", async () => {
    const channels = ["geckotown", "skinkstation", "iguanaisland"];
    await start({}, channels);
    await lose();
    for (const channel of channels) say("missed", { channel });
    await comeBack();
    const filled = () => channels.filter((channel) => rows(channel).includes("missed")).length;
    const steps = new Set<number>();
    for (let i = 0; i < 100 && filled() < channels.length; i++) {
      await vi.advanceTimersToNextTimerAsync();
      steps.add(filled());
    }
    expect([...steps]).toEqual([0, 1, 2, 3]);
  });

  it("doesn't show your own message twice when you sent it meanwhile", async () => {
    await start();
    say("before");
    await pass(SECOND);
    await lose();
    say("missed 1");
    await pass(SECOND);
    // Messages go out on another connection, which still works.
    internal.session = { login: "me", userId: "1", clientId: "c", accessToken: "t", expiresAt: Date.now() + HOUR, scopes: [] };
    internal.write = {
      privmsg: (channel: string, text: string) => {
        say(text, { channel, login: "me" });
        return true;
      },
      retryNow: () => undefined,
    };
    expect(chat.send("geckotown", "anyone here?").ok).toBe(true);
    internal.onWriteMessage(parseIrcLine("@mod=0 :tmi.twitch.tv USERSTATE #geckotown"));
    await pass(SECOND);
    say("missed 2");
    await comeBack();
    await pass(10 * SECOND);
    const chatRows = messages().filter((message) => message.kind === "chat");
    expect(chatRows.map((message) => message.text)).toEqual(["before", "missed 1", "anyone here?", "missed 2"]);
    expect(rows()).toContain("Filled in 2 messages from your history server.");
  });

  it.each<[string, Partial<Settings>]>([
    ["history", { rememberChatHistory: false }],
    ["your history server", { historyServerOff: true }],
  ])("isn't asked for once you switched %s off, and the chat says that it's missing", async (_, off) => {
    await start();
    chat.updateSettings(off);
    say("before");
    await pass(SECOND);
    await lose();
    say("missed");
    await comeBack();
    await pass(10 * SECOND);
    expect(asked).toEqual([]);
    expect(rows()).toEqual(["before", LOST, BACK_MISSED]);
  });

  it.each([
    ["with a token", "secret", [BACK, "Filled in 1 message from your history server.", "missed"]],
    ["without one, and then the chat says that it's missing", "", [BACK_MISSED]],
  ])("comes from the built-in history server %s", async (_, token, expected) => {
    (config as { builtInHistoryServer: string }).builtInHistoryServer = "https://logger.test";
    storage.set("zoochattr.historyToken", token);
    await start({ historyServer: "" });
    say("before");
    await pass(SECOND);
    await lose();
    say("missed");
    await comeBack();
    await pass(10 * SECOND);
    expect(rows()).toEqual(["before", LOST, ...expected]);
  });

  it("stays away when you cleared the chat meanwhile", async () => {
    await start();
    say("before");
    await pass(SECOND);
    await lose();
    say("missed 1");
    await pass(SECOND);
    await chat.clearSavedHistory();
    await pass(SECOND);
    say("missed 2");
    await comeBack();
    await pass(10 * SECOND);
    expect(rows()).toEqual([BACK, "Filled in 1 message from your history server.", "missed 2"]);
  });

  it("isn't asked for in a channel you left", async () => {
    await start({}, ["geckotown", "skinkstation"]);
    await lose();
    say("missed", { channel: "skinkstation" });
    await comeBack();
    chat.removeChannel("geckotown");
    await pass(10 * SECOND);
    const askedFor = () => asked.map((request) => request.url.pathname.split("/").at(-1));
    expect(askedFor()).toEqual(["skinkstation"]);
    expect(rows("skinkstation")).toContain("missed");
    // Opened again it's filled in as ever, which is once.
    chat.addChannel("geckotown", { toGrid: false });
    await pass(2 * MINUTE);
    expect(askedFor()).toEqual(["skinkstation", "geckotown"]);
  });

  it("says that older ones are missing only when they are", async () => {
    await start({ historyServer: "", publicRecentMessages: true });
    // The public service sends its newest 800 lines. Here they reach back past the drop.
    for (let i = 1; i <= 900; i++) say(`before ${i}`);
    await pass(SECOND);
    await lose();
    say("missed");
    await comeBack();
    await pass(10 * SECOND);
    expect(rows().slice(-2)).toEqual(["Filled in 1 message from recent-messages.", "missed"]);

    // And here they don't.
    await pass(2 * MINUTE);
    await lose();
    for (let i = 1; i <= 900; i++) say(`missed ${i}`);
    await comeBack();
    await pass(10 * SECOND);
    expect(rows().at(-801)).toBe("Filled in the newest 800 messages from recent-messages. Older ones from that gap are still missing.");
  });

  it.each([
    ["ahead", -2 * HOUR],
    ["behind", 2 * HOUR],
  ])("is in its place when the PC clock is %s", async (_, off) => {
    clockOff = off;
    await start();
    say("before");
    await pass(SECOND);
    await lose();
    say("missed 1");
    await comeBack();
    say("live 1");
    await pass(SECOND);
    await lose();
    say("missed 2");
    await comeBack();
    say("live 2");
    await pass(10 * SECOND);
    expect(rows()).toEqual([
      "before",
      LOST,
      BACK,
      "Filled in 2 messages from your history server.",
      "missed 1",
      "live 1",
      LOST,
      BACK,
      "missed 2",
      "live 2",
    ]);
  });
});
