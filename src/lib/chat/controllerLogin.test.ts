import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/chat/controller";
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
  read: { restart: (reason: string) => void; stop: () => void };
  startWrite: () => void;
  armFollows: () => void;
  flush: () => void;
  freshSession: () => Promise<Session | null>;
  validateHourly: () => Promise<void>;
  onHelixPollUnauthorized: () => Promise<void>;
  pollAuthRetryAt: number;
}
const internal = chat as unknown as Internals;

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

  /** Still good for another renewal. */
  canRenew(session: Session | null): boolean {
    return !!session?.refreshToken && this.refresh.has(session.refreshToken);
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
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
      const pair = this.refresh.delete(token) ? this.issue() : null;
      await new Promise((resolve) => setTimeout(resolve, this.refreshMs));
      return pair ? answer(200, pair) : answer(400, { status: 400, message: "Invalid refresh token" });
    }
    return answer(200, { data: [] });
  };
}

const CHANNEL = "geckotown";

/** Twitch chat as far as logging in, reading and sending go. The token says who you are, not the name sent with it. */
class FakeChat {
  /** Every login tried, with its token (null: anonymous). */
  readonly logins: { at: number; token: string | null }[] = [];
  readonly sockets = new Set<FakeSocket>();
  private lines = 0;

  constructor(private readonly twitch: FakeTwitch) {}

  receive(from: FakeSocket, line: string): void {
    const [command, target = ""] = line.split(" ");
    if (command === "PASS") from.token = target.startsWith("oauth:") ? target.slice(6) : null;
    if (command === "NICK") {
      this.logins.push({ at: Date.now(), token: from.token });
      const taken = from.token === null || this.twitch.takes(from.token);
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
    const line = `@id=line-${++this.lines} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${CHANNEL} :${text}`;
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

  private later(run: () => void): void {
    setTimeout(() => {
      if (this.readyState !== 3) run();
    }, 30);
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
    internal.refreshing = null;
    internal.recoveringAuth = false;
    internal.pollAuthRetryAt = 0;
    useChat.setState({ settings: { ...DEFAULT_SETTINGS, channels: [] }, channels: {} });
  });

  afterEach(() => {
    internal.session = null;
    internal.refreshing = null;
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
  });
});

describe("starting with a saved login", () => {
  let twitch: FakeTwitch;
  let server: FakeChat;
  let stored: Session | null;

  /** The real start-up and the real chat connections, then two seconds of running. */
  async function startApp(saved: Session): Promise<void> {
    stored = saved;
    void chat.boot();
    await vi.advanceTimersByTimeAsync(2_000);
  }

  const shown = (text: string) => useChat.getState().channels[CHANNEL].messages.filter((m) => m.text === text);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { addEventListener: () => undefined });
    vi.stubGlobal("document", { hasFocus: () => true, addEventListener: () => undefined, hidden: false });
    twitch = new FakeTwitch();
    server = new FakeChat(twitch);
    vi.stubGlobal("fetch", vi.fn(twitch.fetch));
    vi.stubGlobal("WebSocket", function connect() {
      return new FakeSocket(server);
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
    internal.booted = false;
  });

  afterEach(async () => {
    // Stops everything this test started. The other tests use the same controller.
    await chat.logout();
    internal.read.stop();
    internal.flush();
    internal.refreshing = null;
    internal.booted = false;
    useChat.setState({ auth: { status: "anonymous" }, settings: DEFAULT_SETTINGS, channels: {}, ready: false });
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
});
