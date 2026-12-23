import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/chat/controller";
import { config } from "@/lib/config";
import * as platform from "@/lib/platform";
import type { Session } from "@/lib/twitch/auth";
import { useChat } from "@/store/chat";
import { DEFAULT_SETTINGS } from "@/store/settings";

const HOUR = 60 * 60_000;
const TOKEN_LIFE = 4 * HOUR;

interface Internals {
  booted: boolean;
  session: Session | null;
  refreshing: Promise<Session | null> | null;
  recoveringAuth: boolean;
  read: { restart: (reason: string) => void; stop: () => void; part: (channel: string) => void; joinHistory: number[] };
  startWrite: () => void;
  armFollows: () => void;
  flush: () => void;
  freshSession: () => Promise<Session | null>;
  validateHourly: () => Promise<void>;
  onHelixPollUnauthorized: () => Promise<void>;
  pollAuthRetryAt: number;
  loginSlow: boolean;
  exitFlushListening: boolean;
  settingsUiOnly: boolean;
  renewedAt: number;
  refusedToken: string | null;
}
const internal = chat as unknown as Internals;

/** All tests use the same controller, so each begins with what the app begins with. */
function forgetLogin(): void {
  Object.assign(internal, {
    booted: false,
    session: null,
    refreshing: null,
    recoveringAuth: false,
    pollAuthRetryAt: 0,
    loginSlow: false,
    exitFlushListening: false,
    settingsUiOnly: false,
    renewedAt: 0,
    refusedToken: null,
  } satisfies Partial<Internals>);
}

/**
 * Twitch's login service as it treats an app without a secret: an access token lasts 4 hours, and each refresh
 * token works once. How long an answer takes is set per test, because the order of answers is what went wrong.
 */
class FakeTwitch {
  private issued = 0;
  private readonly access = new Map<string, number>();
  private readonly refresh = new Set<string>();
  refreshes = 0;
  validateMs = 40;
  refreshMs = 100;
  /** The account's name now. */
  name = "me";
  /** Which requests get a 503, by the token they carry. */
  down: (token: string) => boolean = () => false;

  login(): Session {
    const pair = this.issue();
    return {
      clientId: "cid",
      login: "me",
      userId: "42",
      accessToken: pair.access_token,
      refreshToken: pair.refresh_token,
      expiresAt: Date.now() + TOKEN_LIFE,
      scopes: ["chat:read", "chat:edit"],
    };
  }

  private issue() {
    const n = ++this.issued;
    this.access.set(`access-${n}`, Date.now() + TOKEN_LIFE);
    this.refresh.add(`refresh-${n}`);
    return { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: TOKEN_LIFE / 1000, scope: ["chat:read", "chat:edit"] };
  }

  /** Whether chat and the API take this access token now. */
  takes(token: string): boolean {
    return (this.access.get(token) ?? 0) > Date.now();
  }

  /** Every access token stops working. */
  expire(): void {
    this.access.clear();
  }

  /** Still good for another renewal. */
  canRenew(session: Session | null): boolean {
    return !!session?.refreshToken && this.refresh.has(session.refreshToken);
  }

  /** A request the app gives up on still counts here: that's how a refresh token gets lost. */
  readonly fetch = (input: string, init: RequestInit = {}): Promise<Response> =>
    new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      this.serve(input, init).then(resolve, reject);
    });

  private async serve(input: string, init: RequestInit): Promise<Response> {
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (input.endsWith("/oauth2/validate")) {
      const token = (init.headers as Record<string, string>).Authorization.replace("OAuth ", "");
      const left = (this.access.get(token) ?? 0) - Date.now();
      const down = this.down(token);
      await new Promise((resolve) => setTimeout(resolve, this.validateMs));
      if (down) return answer(503, { message: "service unavailable" });
      if (left <= 0) return answer(401, { message: "invalid access token" });
      return answer(200, { client_id: "cid", login: this.name, user_id: "42", scopes: ["chat:read", "chat:edit"], expires_in: Math.floor(left / 1000) });
    }
    if (input.endsWith("/oauth2/token")) {
      this.refreshes++;
      const token = (init.body as URLSearchParams).get("refresh_token") ?? "";
      const down = this.down(token);
      const pair = !down && this.refresh.delete(token) ? this.issue() : null;
      await new Promise((resolve) => setTimeout(resolve, this.refreshMs));
      if (down) return answer(503, { message: "service unavailable" });
      return pair ? answer(200, pair) : answer(400, { status: 400, message: "Invalid refresh token" });
    }
    if (input.startsWith(config.helixBase)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (!this.takes((init.headers as Record<string, string>).Authorization.replace("Bearer ", ""))) {
        return answer(401, { message: "Invalid OAuth token" });
      }
      const names = new URL(input).pathname.endsWith("/users") ? new URL(input).searchParams.getAll("login") : [];
      return answer(200, { data: names.map((login) => ({ id: "1", login, display_name: login, profile_image_url: `${login}.png` })) });
    }
    return answer(200, { data: [] });
  }
}

const CHANNEL = "geckotown";

/** Twitch chat as far as logging in, reading and sending go. The token says who you are, not the name sent with it. */
class FakeChat {
  /** Every login tried, with its token (null: anonymous). */
  readonly logins: { at: number; token: string | null }[] = [];
  readonly sockets = new Set<FakeSocket>();
  /** A fault at Twitch: it refuses good logins too, or even reading without one. */
  refusing: "nobody" | "logins" | "everyone" = "nobody";
  /** Shared by all tests: Twitch never uses an id twice, and the app drops a line it has seen. */
  private static lines = 0;

  constructor(private readonly twitch: FakeTwitch) {}

  receive(from: FakeSocket, line: string): void {
    const [command, target = ""] = line.split(" ");
    if (command === "PASS") from.token = target.startsWith("oauth:") ? target.slice(6) : null;
    if (command === "NICK") {
      this.logins.push({ at: Date.now(), token: from.token });
      const good = from.token === null || (this.refusing !== "logins" && this.twitch.takes(from.token));
      const taken = good && this.refusing !== "everyone";
      from.say(taken ? ":tmi.twitch.tv 001 you :Welcome, GLHF!" : ":tmi.twitch.tv NOTICE * :Login authentication failed");
    }
    if (command === "JOIN") {
      from.channels.add(target);
      from.say(`@room-id=1 :tmi.twitch.tv ROOMSTATE ${target}`);
    }
    if (command === "PING") from.say(":tmi.twitch.tv PONG tmi.twitch.tv :zoochattr");
    if (command === "PRIVMSG") {
      from.say(`@display-name=${this.twitch.name} :tmi.twitch.tv USERSTATE ${target}`);
      this.say(this.twitch.name, line.slice(line.indexOf(":") + 1), from);
    }
  }

  /** Somebody's line, for every connection in the channel but the one it came from. */
  say(login: string, text: string, from?: FakeSocket): void {
    const line = `@id=line-${++FakeChat.lines} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${CHANNEL} :${text}`;
    for (const socket of this.sockets) if (socket !== from && socket.channels.has(`#${CHANNEL}`)) socket.say(line);
  }
}

/** The app's end of one connection to it. Everything takes 30 ms to arrive. */
class FakeSocket {
  readyState = 0;
  token: string | null = null;
  readonly channels = new Set<string>();
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(private readonly server: FakeChat) {
    server.sockets.add(this);
    this.later(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: string): void {
    this.later(() => this.server.receive(this, data.trim()));
  }

  say(line: string): void {
    this.later(() => this.onmessage?.({ data: `${line}\r\n` }));
  }

  close(): void {
    this.readyState = 3;
    this.server.sockets.delete(this);
  }

  /** The connection breaks. */
  drop(): void {
    this.close();
    this.onclose?.({ code: 1006 });
  }

  private later(run: () => void): void {
    setTimeout(() => {
      if (this.readyState !== 3) run();
    }, 30);
  }
}

/** Tauri's events, for the app's real listeners: what a window sends, it hears too. */
class FakeEvents {
  private readonly heard = new Map<string, ((event: object) => void)[]>();

  readonly internals = {
    transformCallback: (callback: unknown) => callback,
    invoke: async (command: string, args: { event: string; handler: (event: object) => void }) => {
      if (command === "plugin:event|listen") this.heard.set(args.event, [...(this.heard.get(args.event) ?? []), args.handler]);
      if (command === "plugin:event|emit") this.send(args.event);
    },
  };

  send(event: string): void {
    for (const handler of this.heard.get(event) ?? []) handler({ event });
  }
}

describe("staying logged in", () => {
  let twitch: FakeTwitch;
  /** What the credential store holds. */
  let stored: Session | null;
  /** How long the credential store takes for each call. */
  let storeMs: number;
  const storeTime = () => (storeMs ? new Promise((resolve) => setTimeout(resolve, storeMs)) : null);

  function logIn(session: Session): void {
    internal.session = session;
    stored = session;
    useChat.setState({ auth: { status: "logged_in", login: session.login, userId: session.userId, remembered: true } });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
    twitch = new FakeTwitch();
    storeMs = 0;
    vi.stubGlobal("fetch", vi.fn(twitch.fetch));
    vi.spyOn(platform, "saveSession").mockImplementation(async (session) => {
      stored = session;
      await storeTime();
    });
    vi.spyOn(platform, "clearSession").mockImplementation(async () => {
      stored = null;
      await storeTime();
    });
    vi.spyOn(internal.read, "restart").mockImplementation(() => undefined);
    vi.spyOn(internal, "startWrite").mockImplementation(() => undefined);
    vi.spyOn(internal, "armFollows").mockImplementation(() => undefined);
    forgetLogin();
    useChat.setState({ settings: { ...DEFAULT_SETTINGS, channels: [] }, channels: {} });
  });

  afterEach(() => {
    forgetLogin();
    useChat.setState({ auth: { status: "anonymous" } });
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a renewed login when the hourly check answers in the middle of the renewal", async () => {
    logIn({ ...twitch.login(), expiresAt: Date.now() + 2 * 60_000 });
    void internal.freshSession();
    void internal.validateHourly();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session?.accessToken).toBe("access-2");
    expect(stored?.refreshToken).toBe("refresh-2");
    expect(twitch.canRenew(internal.session)).toBe(true);
  });

  it("ignores an hourly check that answers after the login was renewed", async () => {
    logIn({ ...twitch.login(), expiresAt: Date.now() + 2 * 60_000 });
    twitch.validateMs = 3_000;
    void internal.validateHourly();
    twitch.validateMs = 40;
    // The check above already read its delay, so only the renewal's own check is quick.
    void internal.freshSession();
    await vi.advanceTimersByTimeAsync(1_000);
    const renewed = internal.session;
    expect(renewed?.accessToken).toBe("access-2");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toBe(renewed);
    expect(twitch.refreshes).toBe(1);
  });

  it("still takes the new expiry time from a normal hourly check", async () => {
    logIn({ ...twitch.login(), expiresAt: Date.now() + 1 });
    void internal.validateHourly();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(internal.session?.accessToken).toBe("access-1");
    expect((internal.session?.expiresAt ?? 0) - Date.now()).toBeGreaterThan(TOKEN_LIFE - HOUR);
  });

  it("saves the renewed login at once, without waiting for a check", async () => {
    logIn({ ...twitch.login(), expiresAt: Date.now() + 2 * 60_000 });
    twitch.validateMs = 60_000;
    void internal.freshSession();
    await vi.advanceTimersByTimeAsync(twitch.refreshMs + 1);
    expect(internal.session).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2", login: "me", userId: "42" });
    expect(stored?.refreshToken).toBe("refresh-2");
  });

  it("takes a changed name from the hourly check", async () => {
    logIn({ ...twitch.login(), login: "old_name" });
    void internal.validateHourly();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(internal.session?.login).toBe("me");
    expect(useChat.getState().auth).toMatchObject({ status: "logged_in", login: "me", remembered: true });
  });

  it.each([
    ["succeeds", "refresh-1"],
    ["is refused", "spent"],
  ])("a new login stays when the renewal of the old one %s while it's being saved", async (_, refreshToken) => {
    logIn({ ...twitch.login(), refreshToken, expiresAt: Date.now() + 2 * 60_000 });
    void internal.freshSession();
    await vi.advanceTimersByTimeAsync(twitch.refreshMs - 10);
    storeMs = 20;
    const next = { ...twitch.login(), login: "other", userId: "43" };
    void chat.completeLogin(next);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toEqual(next);
    expect(stored).toEqual(next);
    expect(useChat.getState().auth).toMatchObject({ status: "logged_in", login: "other" });
  });

  it("logging out while the new login is being saved stays logged out", async () => {
    storeMs = 20;
    void chat.completeLogin(twitch.login());
    await vi.advanceTimersByTimeAsync(10);
    void chat.logout();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toBeNull();
    expect(stored).toBeNull();
    expect(useChat.getState().auth.status).toBe("anonymous");
  });

  it("logging out while a refused live check renews the login reconnects the chat once", async () => {
    logIn(twitch.login());
    void internal.onHelixPollUnauthorized();
    await vi.advanceTimersByTimeAsync(10);
    void chat.logout();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(internal.read.restart).mock.calls).toEqual([["Switching to anonymous reading"]]);
  });

  it("a refused renewal of the old login doesn't log out the new one", async () => {
    logIn({ ...twitch.login(), refreshToken: "spent", expiresAt: Date.now() + 2 * 60_000 });
    twitch.refreshMs = 2_000;
    const renewal = internal.freshSession();
    await vi.advanceTimersByTimeAsync(500);
    const next = twitch.login();
    await chat.completeLogin(next);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(renewal).resolves.toBe(next);
    expect(internal.session).toBe(next);
    expect(stored).toBe(next);
    expect(useChat.getState().auth.status).toBe("logged_in");
  });

  it("logging out during a renewal stays logged out", async () => {
    logIn({ ...twitch.login(), expiresAt: Date.now() + 2 * 60_000 });
    void internal.freshSession();
    await vi.advanceTimersByTimeAsync(10);
    await chat.logout();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toBeNull();
    expect(stored).toBeNull();
    expect(useChat.getState().auth.status).toBe("anonymous");
  });

  it("still logs out when Twitch refuses the login for good", async () => {
    logIn({ ...twitch.login(), refreshToken: "revoked", expiresAt: Date.now() + 2 * 60_000 });
    void internal.freshSession();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toBeNull();
    expect(stored).toBeNull();
  });

  it("is still logged in after two weeks, whenever the app was started", async () => {
    // The hourly check and the 90-second live check, as boot() starts them. Only the minutes around a renewal
    // matter, so the live check is skipped while the token has more than 10 minutes left.
    const loggedOut: number[] = [];
    for (let start = 0; start < 20; start++) {
      const session = twitch.login();
      await vi.advanceTimersByTimeAsync(start * 53_000);
      logIn({ ...session, expiresAt: Date.now() + TOKEN_LIFE - start * 53_000 });
      twitch.refreshMs = 100 + start * 37;
      const live = setInterval(() => {
        if (internal.session && internal.session.expiresAt - Date.now() < 10 * 60_000) void internal.freshSession();
      }, 90_000);
      const hourly = setInterval(() => void internal.validateHourly(), HOUR);
      await vi.advanceTimersByTimeAsync(14 * 24 * HOUR);
      clearInterval(live);
      clearInterval(hourly);
      if (!internal.session || !twitch.canRenew(internal.session)) loggedOut.push(start);
    }
    expect(loggedOut).toEqual([]);
  }, 30_000);
});

describe("starting with a saved login", () => {
  let twitch: FakeTwitch;
  let server: FakeChat;
  let events: FakeEvents;
  let stored: Session | null;

  /** The real start-up and the real chat connections, then two seconds of running. */
  async function startApp(saved: Session): Promise<void> {
    stored = saved;
    void chat.boot();
    await vi.advanceTimersByTimeAsync(2_000);
  }

  /** Quits as Rust does: it asks the page first, and ends the app after 2 seconds whatever the page does. */
  async function quit(): Promise<{ after: number; saved: Session | null }> {
    await vi.dynamicImportSettled();
    const asked = Date.now();
    const ends: { after: number; saved: Session | null }[] = [];
    const end = async () => void ends.push({ after: Date.now() - asked, saved: stored });
    vi.spyOn(platform, "finishExit").mockImplementation(end);
    events.send("flush-history");
    await vi.advanceTimersByTimeAsync(2_000);
    await end();
    return ends[0];
  }

  const shown = (text: string) => useChat.getState().channels[CHANNEL].messages.filter((m) => m.text === text);

  /** Both connections break, and reading is the first to try again (the delay is random otherwise). */
  function breakConnections(): void {
    vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    for (const socket of [...server.sockets]) socket.drop();
  }

  /** A line of chat every second. Returns how many of them the app showed. */
  async function chatFor(seconds: number): Promise<number> {
    let count = 0;
    for (let i = 0; i < seconds; i++) {
      const text = `said at ${Date.now()}`;
      server.say("ada", text);
      await vi.advanceTimersByTimeAsync(1_000);
      count += shown(text).length;
    }
    return count;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    events = new FakeEvents();
    vi.stubGlobal("window", { addEventListener: () => undefined, __TAURI_INTERNALS__: events.internals });
    vi.spyOn(platform, "isTauri", "get").mockReturnValue(true);
    vi.stubGlobal("document", { hasFocus: () => true, addEventListener: () => undefined, hidden: false });
    twitch = new FakeTwitch();
    server = new FakeChat(twitch);
    vi.stubGlobal("fetch", vi.fn(twitch.fetch));
    vi.stubGlobal("WebSocket", function connect() {
      return new FakeSocket(server);
    });
    // The app's own time limits, on the fake clock.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return limit.signal;
    });
    vi.spyOn(platform, "loadSettings").mockResolvedValue({
      ...DEFAULT_SETTINGS,
      channels: [CHANNEL],
      rememberChatHistory: false,
      publicRecentMessages: false,
    });
    vi.spyOn(platform, "saveSettings").mockResolvedValue(undefined);
    vi.spyOn(platform, "loadSession").mockImplementation(async () => stored);
    vi.spyOn(platform, "saveSession").mockImplementation(async (session) => {
      stored = session;
    });
    vi.spyOn(platform, "clearSession").mockImplementation(async () => {
      stored = null;
    });
    forgetLogin();
  });

  afterEach(async () => {
    // Stops everything this test started. The other tests use the same controller.
    await chat.logout();
    internal.read.stop();
    for (const channel of Object.keys(useChat.getState().channels)) internal.read.part(channel);
    internal.read.joinHistory = [];
    internal.flush();
    forgetLogin();
    useChat.setState({ auth: { status: "anonymous" }, settings: DEFAULT_SETTINGS, channels: {}, ready: false, appInfo: null });
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows your own lines once when you renamed your account while the PC was off", async () => {
    const saved = { ...twitch.login(), login: "old_name" };
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    await startApp(saved);
    expect(chat.send(CHANNEL, "hello")).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(shown("hello")).toEqual([expect.objectContaining({ login: "me", self: true })]);
    expect(useChat.getState().auth).toMatchObject({ status: "logged_in", login: "me" });
  });

  it("keeps the renewed login when Twitch doesn't say the name after it", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = (token) => token === "access-2";
    await startApp(saved);
    expect(internal.session).toMatchObject({ accessToken: "access-2", login: "me" });
    expect(stored?.refreshToken).toBe("refresh-2");
    expect(chat.send(CHANNEL, "hello")).toEqual({ ok: true });
  });

  it("shows chat while Twitch's login service is down, and logs in once when it's back", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    const seen = new Set<string>();
    const stop = useChat.subscribe(({ read }) => seen.add(read.status));
    await startApp(saved);
    expect(await chatFor(59 * 60)).toBe(59 * 60);
    twitch.refreshes = 0;
    server.logins.length = 0;
    expect(await chatFor(60)).toBe(60);
    expect(twitch.refreshes).toBeLessThanOrEqual(10);
    expect(server.logins.length).toBeLessThanOrEqual(5);
    // The banner says "Twitch rejected the login" for auth_failed, and chat never stopped.
    stop();
    expect([...seen]).not.toContain("auth_failed");
    expect([...seen]).not.toContain("reconnecting");
    expect(stored).toEqual(saved);

    twitch.down = () => false;
    server.logins.length = 0;
    expect(await chatFor(20)).toBe(20);
    expect(server.logins).toEqual([expect.objectContaining({ token: "access-2" })]);
    expect(chat.send(CHANNEL, "back")).toEqual({ ok: true });
    expect(twitch.canRenew(stored)).toBe(true);
  }, 30_000);

  it("reconnects chat only once when the login service takes seconds to fail", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    twitch.refreshMs = 3_000;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await chatFor(30)).toBe(30);
    expect(server.logins.filter((login) => login.token === null)).toHaveLength(1);
  });

  it("tries again once, however many requests Twitch refused meanwhile", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    await startApp(saved);
    // Each new channel asks for a picture and badges.
    for (let i = 0; i < 10; i++) {
      chat.addChannel(`channel_${i}`);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    server.logins.length = 0;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(server.logins.length).toBeLessThanOrEqual(2);
  });

  it("goes on reading at once when a login is refused before its time and can't be renewed", async () => {
    await startApp(twitch.login());
    twitch.down = () => true;
    server.refusing = "logins";
    breakConnections();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await chatFor(30)).toBe(30);
  });

  it("loads the pictures and badges that Twitch refused during the outage", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    await startApp(saved);
    expect(useChat.getState().channels[CHANNEL].avatarUrl).toBeUndefined();
    const badges = useChat.getState().badgeVersion;
    twitch.down = () => false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(useChat.getState().channels[CHANNEL].avatarUrl).toBe(`${CHANNEL}.png`);
    // The global ones and the channel's own.
    expect(useChat.getState().badgeVersion).toBe(badges + 2);
  });

  it("doesn't blame the renewed login for a late refusal of the old one", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    // The start goes on without the renewal after 8 s, and asks for pictures with the old token just before it's there.
    twitch.refreshMs = 8_050;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(useChat.getState().channels[CHANNEL].avatarUrl).toBe(`${CHANNEL}.png`);
    expect(internal.refusedToken).not.toBe(internal.session?.accessToken);
  });

  it("keeps a connection that still works when the login can't be renewed", async () => {
    await startApp(twitch.login());
    twitch.down = () => true;
    await vi.advanceTimersByTimeAsync(TOKEN_LIFE);
    // Adding a channel asks Twitch for its picture, which is refused by now.
    chat.addChannel("another");
    expect(await chatFor(60)).toBe(60);
    expect(chat.send(CHANNEL, "still here")).toEqual({ ok: true });
    expect(server.logins).toHaveLength(2);
  });

  it("waits between tries when Twitch chat refuses a login that was just renewed", async () => {
    server.refusing = "logins";
    await startApp(twitch.login());
    expect(await chatFor(58)).toBe(58);
    expect(twitch.refreshes).toBe(1);
    expect(server.logins.length).toBeLessThanOrEqual(10);
    // A longer fault costs one renewal a minute, not one per refusal.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(twitch.refreshes).toBeLessThanOrEqual(10);
    expect(server.logins.length).toBeLessThanOrEqual(70);

    server.refusing = "nobody";
    expect(await chatFor(20)).toBe(20);
    expect(chat.send(CHANNEL, "back")).toEqual({ ok: true });
    expect(twitch.canRenew(stored)).toBe(true);
  });

  it("waits between tries when Twitch chat refuses even reading without a login", async () => {
    server.refusing = "everyone";
    await startApp(twitch.login());
    await vi.advanceTimersByTimeAsync(58_000);
    expect(twitch.refreshes).toBe(1);
    expect(server.logins.length).toBeLessThanOrEqual(15);
    server.refusing = "nobody";
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await chatFor(10)).toBe(10);
    expect(chat.send(CHANNEL, "back")).toEqual({ ok: true });
  });

  it("comes back by itself when reading is refused after you log out in the middle of a renewal", async () => {
    await startApp(twitch.login());
    twitch.refreshMs = 20_000;
    server.refusing = "everyone";
    breakConnections();
    await vi.advanceTimersByTimeAsync(5_000);
    void chat.logout();
    await vi.advanceTimersByTimeAsync(1_000);
    server.refusing = "nobody";
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await chatFor(30)).toBe(30);
    expect(useChat.getState().auth.status).toBe("anonymous");
  });

  it.each([
    ["logging out", () => chat.logout(), 1],
    ["logging in again", () => chat.completeLogin(twitch.login()), 2],
  ])("%s during an outage ends the retries", async (_, act, logins) => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    await startApp(saved);
    server.logins.length = 0;
    void act();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await chatFor(60)).toBe(60);
    expect(server.logins).toHaveLength(logins);
  });

  it.each([11_000, 25_000, 44_000])("keeps a login whose renewal takes %i ms", async (ms) => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.refreshMs = ms;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(internal.session).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2" });
    expect(stored?.refreshToken).toBe("refresh-2");
    expect(twitch.refreshes).toBe(1);
    expect(chat.send(CHANNEL, "hello")).toEqual({ ok: true });
  });

  it("shows chat within ten seconds of the start while the renewal takes longer", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.refreshMs = 25_000;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await chatFor(50)).toBe(50);
  });

  it("takes a new name from a check that answers long after the start", async () => {
    const saved = { ...twitch.login(), login: "old_name" };
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.refreshMs = 20_000;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(useChat.getState().auth).toMatchObject({ status: "logged_in", login: "me", remembered: true });
  });

  it("shows chat within ten seconds when Twitch's login service doesn't answer at all", async () => {
    const saved = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.validateMs = twitch.refreshMs = HOUR;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await chatFor(10 * 60)).toBe(10 * 60);
    expect(internal.session).toEqual(saved);
    expect(stored).toEqual(saved);
  });

  it.each([
    ["Twitch refuses the token before its time", 0, true],
    ["the token is about to run out", TOKEN_LIFE - 3 * 60_000, false],
    ["the token is about to run out and Twitch refuses it already", TOKEN_LIFE - 3 * 60_000, true],
  ])("is back within ten seconds after a break with a slow renewal: %s", async (_, after, refused) => {
    await startApp(twitch.login());
    // As after a sleep: the live check had no chance to renew the login ahead of time.
    clearInterval((chat as unknown as { liveTimer: ReturnType<typeof setInterval> }).liveTimer);
    await vi.advanceTimersByTimeAsync(after);
    twitch.refreshMs = 40_000;
    if (refused) twitch.expire();
    breakConnections();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await chatFor(40)).toBe(40);
    expect(twitch.refreshes).toBe(1);
    expect(chat.send(CHANNEL, "hello")).toEqual({ ok: true });
  });

  it.each([
    ["expired", 10 * HOUR, "Your Twitch login expired"],
    ["was revoked before its time", 0, "Twitch rejected your saved login"],
  ])("logs out when a login that %s is refused after a slow renewal", async (_, after, title) => {
    const saved = { ...twitch.login(), refreshToken: "revoked" };
    await vi.advanceTimersByTimeAsync(after);
    twitch.expire();
    twitch.refreshMs = 20_000;
    const warning = vi.spyOn(toast, "warning");
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await chatFor(8)).toBe(8);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toBeNull();
    expect(stored).toBeNull();
    expect(useChat.getState()).toMatchObject({ auth: { status: "anonymous" }, write: null });
    expect(warning.mock.calls.map(([text]) => text)).toEqual([
      `${title}, so ZooChattr switched to anonymous reading. Log in again to chat.`,
    ]);
    expect(await chatFor(20)).toBe(20);
  });

  it.each([
    ["answered", "refresh-1"],
    ["refused", "revoked"],
  ])("a new login stays when the slow renewal of the old one is %s", async (_, refreshToken) => {
    const saved = { ...twitch.login(), refreshToken };
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.refreshMs = 30_000;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(15_000);
    const next = twitch.login();
    await chat.completeLogin(next);
    expect(await chatFor(30)).toBeGreaterThan(28);
    expect(internal.session?.accessToken).toBe(next.accessToken);
    expect(stored).toEqual(next);
    expect(chat.send(CHANNEL, "hello")).toEqual({ ok: true });
  });

  it("a new login stays when the check of the old one answers after it", async () => {
    const saved = twitch.login();
    twitch.validateMs = 9_500;
    await startApp(saved);
    await vi.advanceTimersByTimeAsync(7_000);
    const next = twitch.login();
    await chat.completeLogin(next);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session).toEqual(next);
    expect(stored).toEqual(next);
  });

  it("keeps the login in use when an older one is still stored", async () => {
    const old = twitch.login();
    await startApp(twitch.login());
    stored = old;
    void chat.pullSessionFromDisk();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(internal.session?.accessToken).toBe("access-2");
  });

  it("saves the renewed login before the app ends when you quit in the middle of the renewal", async () => {
    await startApp(twitch.login());
    twitch.refreshMs = 1_500;
    await vi.advanceTimersByTimeAsync(TOKEN_LIFE - 5 * 60_000);
    for (let i = 0; i < 1_000 && !internal.refreshing; i++) await vi.advanceTimersByTimeAsync(100);
    expect(twitch.refreshes).toBe(1);
    const { saved } = await quit();
    expect(saved?.refreshToken).toBe("refresh-2");
    expect(twitch.canRenew(saved)).toBe(true);
  });

  it("saves the renewed login before the app ends when you quit during a slow start", async () => {
    const expired = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.refreshMs = 9_500;
    await startApp(expired);
    await vi.advanceTimersByTimeAsync(6_500);
    const { saved } = await quit();
    expect(saved?.refreshToken).toBe("refresh-2");
    expect(twitch.canRenew(saved)).toBe(true);
  });

  it("quits at once when no login is being renewed", async () => {
    await startApp(twitch.login());
    expect(await quit()).toMatchObject({ after: 0 });
  });

  it("quits as soon as a renewal has failed", async () => {
    const expired = twitch.login();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    twitch.down = () => true;
    twitch.refreshMs = 1_000;
    await startApp(expired);
    for (let i = 0; i < 1_000 && !internal.refreshing; i++) await vi.advanceTimersByTimeAsync(100);
    const { after, saved } = await quit();
    expect(after).toBeLessThanOrEqual(1_000);
    expect(saved).toEqual(expired);
  });

  /** The event that tells every window the login is gone, with the listener App.tsx has for it. Returns how many came. */
  async function countLogouts(): Promise<() => number> {
    let count = 0;
    await listen("session-changed", () => {
      count++;
      void chat.pullSessionFromDisk();
    });
    return () => count;
  }

  it("stays logged out when the saved login can't be deleted, and says that it's still there", async () => {
    await startApp(twitch.login());
    const logouts = await countLogouts();
    // As it reads on Windows, where a command that fails rejects with plain text.
    useChat.setState((s) => ({ appInfo: s.appInfo && { ...s.appInfo, tokenStore: "Windows Credential Manager" } }));
    vi.mocked(platform.clearSession).mockRejectedValue("Access is denied");
    const warning = vi.spyOn(toast, "warning");
    void chat.logout();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(useChat.getState()).toMatchObject({ auth: { status: "anonymous" }, write: null });
    expect(internal.session).toBeNull();
    expect(logouts()).toBe(0);
    expect(warning.mock.calls).toEqual([
      [
        "Logged out, but your saved login couldn't be removed",
        {
          description:
            "Windows Credential Manager said: Access is denied. ZooChattr may log you in again at the next start. If it does, log out again.",
        },
      ],
    ]);
  });

  it("tells the other window when the saved login is deleted", async () => {
    await startApp(twitch.login());
    const logouts = await countLogouts();
    const warning = vi.spyOn(toast, "warning");
    void chat.logout();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stored).toBeNull();
    expect(logouts()).toBe(1);
    expect(useChat.getState().auth.status).toBe("anonymous");
    expect(warning).not.toHaveBeenCalled();
  });

  it("the settings window doesn't claim a logout that didn't happen", async () => {
    stored = twitch.login();
    Object.assign(internal, { settingsUiOnly: true });
    useChat.setState({ appInfo: null, auth: { status: "logged_in", login: "me", userId: "42", remembered: true } });
    const logouts = await countLogouts();
    vi.mocked(platform.clearSession).mockRejectedValueOnce("Access is denied");
    const failed = vi.spyOn(toast, "error");
    await chat.logout();
    await vi.dynamicImportSettled();
    expect(useChat.getState().auth.status).toBe("logged_in");
    expect(logouts()).toBe(0);
    expect(failed).toHaveBeenCalledWith("Couldn't log out", {
      description: "The credential store said: Access is denied. You're still logged in. Try again.",
    });

    await chat.logout();
    await vi.dynamicImportSettled();
    expect(useChat.getState().auth.status).toBe("anonymous");
    expect(logouts()).toBe(1);
  });
});
