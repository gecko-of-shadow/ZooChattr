import { toast } from "sonner";
import { config } from "@/lib/config";
import { rememberUsers, type ActiveUser } from "@/lib/chat/activeUsers";
import { historyBoundary, isHistoryBoundary, sanitizeHistory, trimLiveBuffer } from "@/lib/chat/history";
import { isUsableTime } from "@/lib/chat/messageTime";
import { forgetNotSent, sayNotSent } from "@/lib/chat/notSent";
import {
  GAP_OVERLAP_MS,
  HistoryServerError,
  OVERLAP_MS,
  activeHistoryServer,
  fetchServerLines,
  fillNote,
  mergeServerMessages,
  newestTwitchTime,
  PUBLIC_RECENT_MESSAGES,
  serverMessages,
  type FillResult,
  type FillSource,
} from "@/lib/chat/remoteHistory";
import { channelOnScreen, readMarkerAfterFocus } from "@/lib/chat/visibility";
import { FRESH_FOR } from "@/lib/emotes/cache";
import { emoteRegistry, type EmotePrefs } from "@/lib/emotes/registry";
import { mentionChimesPlayed, mentionDue, playMentionChime } from "@/lib/notify";
import { IrcConnection, type ConnectionDetail, type ConnectionStatus } from "@/lib/irc/connection";
import { channelFromParam, type IrcMessage } from "@/lib/irc/parser";
import * as platform from "@/lib/platform";
import { chatWords } from "@/lib/spell/chatWords";
import { startTts, ttsEngine } from "@/lib/tts/live";
import { addUsage, KEY_CHECK_TEXT, sentCharacters, usageMonth } from "@/lib/tts/usage";
import { fetchLatestRelease, inVerifyMode, installUpdate, isNewerVersion, setVerifyMode } from "@/lib/updates";
import { refreshSession, revokeToken, validateToken, withAnswer, type Session } from "@/lib/twitch/auth";
import {
  HelixUnauthorizedError,
  fetchChannelBadges,
  fetchFollowedChannels,
  fetchGlobalBadges,
  fetchLiveStreams,
  fetchUsers,
  publicBadge,
  type BadgeImage,
  type BadgeMap,
} from "@/lib/twitch/helix";
import {
  localId,
  flagMentions,
  noticeToChat,
  normalizeChannelName,
  parseRoomState,
  parseUserState,
  privmsgToChat,
  systemMessage,
  usernoticeToChat,
} from "@/lib/twitch/messages";
import type { Badge, ChatMessage } from "@/lib/twitch/types";
import { newChannelView, useChat, type ChannelView } from "@/store/chat";
import {
  DEFAULT_SETTINGS,
  MAX_WORDS,
  NOT_SAVED_NOTE,
  fitGridToView,
  focusOnGrid,
  isFeatureOn,
  restoreSummary,
  sanitizeSettings,
  type Settings,
  type ViewMode,
} from "@/store/settings";
import { moveItem, replaceGridSlot, swapItems } from "@/lib/view/reorder";
import { clearPaneOf, EMPTY_PANE, fillFreePane, paneChannels, placeInPane, trimPanes } from "@/lib/view/panes";
import { viewForSlots, type ViewSize } from "@/lib/gridLayout";
import { prefersDarkNow, resolveSkin, THEMES } from "@/lib/themes";
import { clearReplyTarget, useUi } from "@/store/ui";
import { replyParentMsgId, replySnippet } from "@/lib/twitch/reply";
import { FOLLOWS_REFRESH_MS, LIVE_POLL_MS, hasFollowsScope, sameLive, type FollowView } from "@/lib/follows";

/** System lines addressed to this pseudo-channel show up in every view. */
export const ALL_CHANNELS = "*";

const JOIN_TIMEOUT_MS = 45_000;
const EMOTE_RELOAD_GAP_MS = 5 * 60_000;
/** How soon a failed emote-list download is tried again while the app stays open. */
export const EMOTE_RETRY_GAP_MS = 2 * 60_000;
const EMOTE_RETRY_MAX_GAP_MS = 30 * 60_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
/** How long showing chat waits for a login that's being checked or renewed. A check itself gives up after 10 s. */
const LOGIN_WAIT_MS = 8_000;
/** How soon a login that Twitch won't take, or that can't be renewed now, is tried again. */
const LOGIN_RETRY_MS = 15_000;
/** A login refused this soon after a renewal isn't renewed again: the next token would fare no better. */
const RENEW_GAP_MS = 60_000;
/** How often a busy channel appends the lines still only in memory. */
export const HISTORY_FLUSH_MS = 30_000;
/** Saves of one channel that have to fail in a row before it's said. One is tried every 30 seconds. */
const SAVE_FAILURES_SAID = 3;
const SAVE_TOAST = "chat-not-saved";
/** How often lines older than 48 hours are dropped from the saved logs while the app stays open. */
export const HISTORY_TRIM_MS = 6 * 60 * 60_000;
/** A PC clock further than this past Twitch's newest line may be wrong, so nothing is dropped by it. */
const TRIM_CLOCK_MARGIN_MS = 24 * 60 * 60_000;
/** How long after the rejoin chat missed during a drop is asked for. The history service has the last lines by then. */
const GAP_FILL_DELAY_MS = 5_000;
/** A connection that keeps dropping doesn't ask more often than this. */
const GAP_FILL_EVERY_MS = 60_000;
/** A line said just now can be in the answer before it arrives here. Given this long, it isn't taken for missed. */
const GAP_SETTLE_MS = 1_000;
/** How long the month's count of spoken characters may wait for its save. It changes with every line read. */
export const TTS_USAGE_SAVE_MS = 60_000;
const UPDATE_CHECK_GAP_MS = 6 * 60 * 60_000;
/** Twitch message ids remembered per channel to drop a live line that already came in. */
const SEEN_IDS_PER_CHANNEL = 2000;

interface PendingSend {
  id: string;
  channel: string;
  text: string;
  state: "sending" | "sent";
  timer: ReturnType<typeof setTimeout>;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** The lines of a channel being left, and which of them are in its log already. */
interface LeftLines {
  messages: ChatMessage[];
  saved: WeakSet<ChatMessage>;
}

/**
 * What came back for one channel: lines (null when nothing could be asked), where they came from, and why
 * your own history server failed, if it did (the public service may still have filled in).
 */
interface ServerFill {
  channel: string;
  result: FillResult | null;
  source: FillSource;
  error?: unknown;
}

/** What a moderator's removal goes by. The chat list and the speech queue both know these. */
type RemovableLine = Pick<ChatMessage, "id" | "channel" | "login">;

const get = useChat.getState;
const set = useChat.setState;
const NO_CHATTERS: ActiveUser[] = [];
const SETTINGS_PROBLEM_TOAST = "settings-problem";

function anonymousNick(): string {
  return `justinfan${Math.floor(10_000 + Math.random() * 89_999)}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether two copies of a line would be saved the same. Only these fields change after a line arrives. */
function savedTheSame(a: ChatMessage, b: ChatMessage): boolean {
  return !!a.deleted === !!b.deleted && a.ts === b.ts && a.text === b.text;
}

function emotePrefsFrom(settings: Settings): EmotePrefs {
  const off: EmotePrefs["off"] = {};
  for (const [channel, list] of Object.entries(settings.channelOverrides)) {
    if (list.length) off[channel] = new Set(list);
  }
  return {
    providers: settings.emoteProviders,
    overlays: settings.overlayEmotes,
    blocked: new Set(settings.blockedEmotes),
    remember: settings.rememberEmotes,
    off,
  };
}

class ChatController {
  private session: Session | null = null;
  private readonly read: IrcConnection;
  private write: IrcConnection | null = null;
  private queue: ChatMessage[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private saving = false;
  /** Settles when the running save, and whatever it still has to write, is done. */
  private savingDone: Promise<void> = Promise.resolve();
  private saveDirty = false;
  private savesBlocked = false;
  private saveErrorShown = false;
  private ttsUsageTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSends: PendingSend[] = [];
  private sentLog: number[] = [];
  /** Recent chatters per channel, newest first. Not in the store, so a new line does not redraw the message box. */
  private chatterLists = new Map<string, ActiveUser[]>();
  /** Recent Twitch message ids per channel, oldest first (live, saved and history-server lines). */
  private seenIds = new Map<string, Set<string>>();
  private globalBadges: BadgeMap = new Map();
  private channelBadges = new Map<string, BadgeMap>();
  private emoteLoadedAt = new Map<string, number>();
  private globalEmotesLoadedAt = Date.now();
  /** Retries of failed emote-list downloads so far, per channel (ALL_CHANNELS = the global lists). */
  private emoteRetries = new Map<string, { tries: number; at: number }>();
  private refreshing: Promise<Session | null> | null = null;
  private recoveringAuth = false;
  /** Twitch took too long over the login: until it answers, nothing that shows chat waits for it. */
  private loginSlow = false;
  private renewedAt = 0;
  /** The token Twitch refused last. Reading goes on without a login until there's another token. */
  private refusedToken: string | null = null;
  /** The token the read connection logged in with. Null: it reads without a login. */
  private readToken: string | null = null;
  private loginRetry: ReturnType<typeof setTimeout> | null = null;
  private everConnected = false;
  private dropAnnounced = false;
  /** Channels that missed chat while the connection was down: the time of the newest line from before that. */
  private gaps = new Map<string, number>();
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private gapsAskedAt = 0;
  /** Channels whose gap got no answer once. The second time, the chat says that lines are missing. */
  private gapsFailed = new Set<string>();
  /** Whether there was a read token for your history server when it was last needed. */
  private hasHistoryToken = false;
  private booted = false;
  /** Settings popout window: preferences UI only — no IRC / chat joins. */
  private settingsUiOnly = false;
  private lastAttention = 0;
  /** When the last live mention chime started. 0 means none yet. Preview does not set this. */
  private lastMentionSoundAt = 0;
  /** Channels whose in-memory lines are ahead of the log file. */
  private historyUnsaved = new Set<string>();
  /** Channels whose last save failed, and how many times in a row. */
  private saveFailures = new Map<string, number>();
  private saveWarned = false;
  /**
   * Lines already in each channel's log file. Held weakly, so a line that scrolls out of memory is forgotten here
   * too. A line that changes (a deletion) becomes a new object, so the new version is saved again.
   */
  private historyOnDisk = new Map<string, WeakSet<ChatMessage>>();
  private historyFlushTimer: ReturnType<typeof setInterval> | null = null;
  /** 0: not yet since the start, so the first flush also trims. */
  private historyTrimmedAt = 0;
  /** Newest time Twitch put on a live line in this run. 0: none yet. */
  private twitchTime = 0;
  private historyWriting = new Map<string, Promise<void>>();
  private exitFlushListening = false;
  private updateCheckTimer: ReturnType<typeof setInterval> | null = null;
  /** False while the window is in the tray or minimized. No chat is on screen then. */
  private windowSeen = true;
  /** Chats that were on screen when the window went away: their divider stays when you open one alone. */
  private leftWithWindow = new Set<string>();
  /** Live dots / follows refresh; paused while the window is hidden. */
  private liveTimer: ReturnType<typeof setInterval> | null = null;
  private livePollSoon: ReturnType<typeof setTimeout> | null = null;
  private liveCheckedAt = 0;
  private followsFetchedAt = 0;
  /** Bumped on each login change; answers from before it are dropped. */
  private followsGeneration = 0;
  /** Whose follows are in the store (to clear them when another account logs in). */
  private followsUser: string | null = null;
  private pollAuthRetryAt = 0;

  constructor() {
    this.read = new IrcConnection({
      url: config.ircUrl,
      name: "read",
      getCredentials: async () => {
        this.readToken = null;
        const session = this.session ? await this.loginInTime(this.freshSession()) : null;
        // Chat can be read without a login, so one that Twitch won't take now must not get in the way.
        if (!session || session.expiresAt <= Date.now() || session.accessToken === this.refusedToken) {
          return { nick: anonymousNick() };
        }
        this.readToken = session.accessToken;
        return { nick: session.login, pass: `oauth:${session.accessToken}` };
      },
      onMessage: (message) => this.onReadMessage(message),
      onStatus: (status, detail) => this.onReadStatus(status, detail),
    });

    emoteRegistry.subscribe((channel) => {
      if (channel === null) set((s) => ({ globalEmoteVersion: s.globalEmoteVersion + 1 }));
      else set((s) => ({ emoteVersions: { ...s.emoteVersions, [channel]: (s.emoteVersions[channel] ?? 0) + 1 } }));
    });
  }

  // ---------------------------------------------------------------- lifecycle

  async boot(): Promise<void> {
    if (this.booted) return;
    this.booted = true;

    const [saved, appInfo] = await Promise.all([this.readSavedSettings(), platform.getAppInfo().catch(() => null)]);
    const rawSettings = saved.raw;
    const settings = sanitizeSettings(rawSettings);
    if (appInfo?.verify) setVerifyMode(true);
    void platform.setCloseToTray(settings.closeToTray).catch(() => undefined);
    // Verify mode must not delete or create the owner's Startup shortcut. Default startOnLogin is false.
    // Blocked means these are defaults, not the user's choice: leave the Startup shortcut as it is.
    if (!inVerifyMode() && !this.savesBlocked) void platform.setLaunchAtLogin(settings.startOnLogin).catch(() => undefined);
    emoteRegistry.setPrefs(emotePrefsFrom(settings));
    startTts({
      speak: (text, voice, rate) => this.speak(text, voice, rate),
      saveChatterVoices: (chatterVoices) => this.updateSettings((s) => ({ tts: { ...s.tts, chatterVoices } })),
      pause: () => this.updateSettings((s) => ({ tts: { ...s.tts, enabled: false } })),
    });
    set({
      settings,
      appInfo,
      channels: Object.fromEntries(settings.channels.map((c) => [c, newChannelView(c)])),
      ready: true,
      settingsLoaded: rawSettings !== null,
    });
    this.showSettingsProblem(saved.failure);

    if (settings.rememberChatHistory) {
      await this.restoreHistory(settings.channels);
      this.armHistoryFlush();
    }
    // Ask the history server about the gap while the saved login is checked.
    const fromServer = this.fetchServerHistory(settings.channels);

    const stored = await platform.loadSession().catch((err) => {
      toast.error("Couldn't read your saved Twitch login", { description: errorText(err) });
      return null;
    });
    if (stored) {
      const session = await this.loginInTime(this.revalidate(stored));
      if (session) this.setSession(session, true);
      else {
        this.setSession(null);
        toast.warning("Your Twitch login expired", { description: "You're reading anonymously. Log in again to chat." });
      }
    } else {
      this.setSession(null);
    }

    this.read.start();
    if (this.session) this.startWrite();
    void this.joinAfterFill(settings.channels, fromServer);

    void emoteRegistry.loadGlobal();
    if (this.session) {
      void this.loadGlobalBadges();
      void this.loadProfiles(settings.channels);
    }
    this.armFollows();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.onVisible();
    });

    window.addEventListener("online", () => {
      this.read.retryNow();
      this.write?.retryNow();
    });
    window.addEventListener("beforeunload", () => {
      void this.saveBeforeExit();
    });
    window.addEventListener("pagehide", () => {
      void this.saveBeforeExit();
    });
    void this.listenForExitFlush();
    setInterval(() => this.tick(), 5_000);
    setInterval(() => void this.validateHourly(), 60 * 60_000);
    this.armUpdateChecks(inVerifyMode() ? false : settings.autoCheckUpdates);
  }

  /** Preferences-only boot for the Settings popout (no second IRC connection). */
  async bootSettingsUi(): Promise<void> {
    if (this.booted) return;
    this.booted = true;
    this.settingsUiOnly = true;

    const [saved, appInfo, display] = await Promise.all([
      this.readSavedSettings(),
      platform.getAppInfo().catch(() => null),
      // Login name only — never pull tokens into the Settings webview.
      platform.loadAuthDisplay().catch(() => null),
    ]);
    const rawSettings = saved.raw;
    const settings = sanitizeSettings(rawSettings);
    if (appInfo?.verify) setVerifyMode(true);
    emoteRegistry.setPrefs(emotePrefsFrom(settings));
    set({
      settings,
      appInfo,
      channels: {},
      ready: true,
      settingsLoaded: rawSettings !== null,
      auth: display?.login
        ? { status: "logged_in", login: display.login, userId: display.userId, remembered: display.remembered }
        : { status: "anonymous" },
    });
    this.session = null;
    this.showSettingsProblem(saved.failure);
  }

  /**
   * A window that couldn't read settings.json holds defaults, so saving must stay off until a read
   * works. The one exception: the main window, once the damaged file is moved aside, has nothing left
   * to overwrite and can start fresh. The Settings window never can: the main window holds the real settings.
   */
  private async readSavedSettings(): Promise<{ raw: unknown | null; failure: platform.SettingsLoadFailure | null }> {
    try {
      return { raw: await platform.loadSettings(), failure: null };
    } catch (err) {
      const failure = platform.settingsLoadFailure(err);
      this.savesBlocked = !failure.keptCopy || this.settingsUiOnly;
      return { raw: null, failure };
    }
  }

  /** Stays up until dismissed. Waits a tick so the Settings window's Toaster, which appears with `ready`, can catch it. */
  private showSettingsProblem(failure: platform.SettingsLoadFailure | null): void {
    if (!failure) return;
    const blocked = this.savesBlocked;
    const options = { id: SETTINGS_PROBLEM_TOAST, duration: Number.POSITIVE_INFINITY, closeButton: true };
    setTimeout(() => {
      if (!failure.keptCopy) {
        toast.error("Couldn't read your saved settings", {
          ...options,
          description: `ZooChattr won't save any changes for now, so your saved settings stay safe. Restart ZooChattr to try again. (${failure.message})`,
        });
      } else if (blocked) {
        toast.error("Your saved settings were damaged", {
          ...options,
          description: `The damaged file was kept as ${failure.keptCopy}. Changes made in this window won't be saved.`,
        });
      } else {
        toast.error("Your saved settings were damaged", {
          ...options,
          description: `ZooChattr started fresh with default settings and no channels. The damaged file was kept as ${failure.keptCopy}.`,
        });
      }
    }, 0);
  }

  /** Main window: reload preferences (and join any channels Settings added) after the popout saves. */
  async pullSettingsFromDisk(): Promise<void> {
    if (this.settingsUiOnly) return;
    const raw = await platform.loadSettings().catch(() => null);
    if (!raw) return;
    if (this.savesBlocked) {
      // A read worked at last. Whatever was waiting to save came from the defaults, so drop it.
      this.savesBlocked = false;
      this.saveDirty = false;
      toast.dismiss(SETTINGS_PROBLEM_TOAST);
    }
    const next = sanitizeSettings(raw);
    const before = get().settings;
    set({ settings: next });
    emoteRegistry.setPrefs(emotePrefsFrom(next));
    if (next.closeToTray !== before.closeToTray) void platform.setCloseToTray(next.closeToTray).catch(() => undefined);
    if (next.startOnLogin !== before.startOnLogin && !inVerifyMode()) {
      void platform.setLaunchAtLogin(next.startOnLogin).catch(() => undefined);
    }
    if (next.autoCheckUpdates !== before.autoCheckUpdates) this.armUpdateChecks(next.autoCheckUpdates);
    for (const name of next.channels) {
      if (get().channels[name]) continue;
      set((s) => ({ channels: { ...s.channels, [name]: newChannelView(name) } }));
      this.openChannel(name);
      if (this.session) void this.loadProfiles([name]);
    }
  }

  /** Main window: refresh login state after Settings logs out. */
  async pullSessionFromDisk(): Promise<void> {
    if (this.settingsUiOnly) return;
    const stored = await platform.loadSession().catch(() => null);
    if (!stored) {
      if (this.session) await this.logout("Logged out from Settings.");
      return;
    }
    // A login in use that differs is the newer one: renewed or just logged in, but not saved.
    if (this.session) return;
    const session = await this.revalidate(stored);
    this.setSession(session, true);
    if (session) {
      this.startWrite();
      this.armFollows();
    }
  }

  private async broadcastSettingsChanged(): Promise<void> {
    if (!platform.isTauri) return;
    try {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("settings-changed");
    } catch {
      // Ignore — main window will pick up on next open.
    }
  }

  private async broadcastSessionChanged(): Promise<void> {
    if (!platform.isTauri) return;
    try {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("session-changed");
    } catch {
      // Ignore.
    }
  }

  // ---------------------------------------------------------------- auth

  get clientId(): string {
    return get().settings.clientId || config.builtInClientId;
  }

  private setSession(session: Session | null, remembered = true): void {
    this.session = session;
    if (session) this.dropSelfFromChatters(session.login);
    set({
      auth: session
        ? { status: "logged_in", login: session.login, userId: session.userId, remembered }
        : { status: "anonymous" },
    });
  }

  private async persistSession(session: Session): Promise<boolean> {
    try {
      await platform.saveSession(session);
      return true;
    } catch (err) {
      toast.warning("Logged in, but your login couldn't be saved", {
        description: `${get().appInfo?.tokenStore ?? "The credential store"} said: ${errorText(err)}. You'll need to log in again next launch.`,
      });
      return false;
    }
  }

  /** Takes a stored login into use and checks it; renews it if Twitch says it expired. Keeps it when offline. */
  private async revalidate(stored: Session): Promise<Session | null> {
    // In use from the start, so its renewal is the one everybody waits for, and a late answer is still saved and used.
    this.session = stored;
    try {
      const info = await validateToken(stored.accessToken);
      if (this.session?.accessToken !== stored.accessToken) return this.session;
      if (info) {
        this.setSession(withAnswer(stored, info));
      } else if (await this.refreshOnce()) {
        // Saved first, then asked: the account may have been renamed since, and the renewal doesn't say so.
        await this.validateHourly();
      } else {
        await platform.clearSession().catch(() => undefined);
        return null;
      }
    } catch {
      // Offline, or the login service is down.
    }
    return this.session;
  }

  /**
   * The login once `work` is done with it, or as it is after 8 seconds: chat can be read without one, so showing chat
   * doesn't wait longer. The work itself goes on, and a late answer is still saved and used.
   */
  private async loginInTime(work: Promise<Session | null>): Promise<Session | null> {
    if (this.loginSlow) return this.session;
    const late = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), LOGIN_WAIT_MS));
    const session = await Promise.race([work, late]);
    if (session !== "late") return session;
    this.loginSlow = true;
    void work.finally(() => {
      this.loginSlow = false;
    });
    return this.session;
  }

  /**
   * Renews the login, once at a time. Null when Twitch refused it. If you logged in or out while Twitch was
   * answering, the answer is about the login before: it's dropped, and the login now in use (or null) comes back.
   */
  private refreshOnce(): Promise<Session | null> {
    if (!this.session) return Promise.resolve(null);
    if (!this.refreshing) {
      const { accessToken } = this.session;
      // Compared by token, not by object: the hourly check puts the same login in a new object, and taking that for
      // another login would throw the renewed one away after its one-time refresh token was spent.
      const replaced = () => this.session?.accessToken !== accessToken;
      this.refreshing = refreshSession(this.session)
        .then(async (next) => {
          if (replaced()) return this.session;
          if (!next) return null;
          const remembered = await this.persistSession(next);
          if (replaced()) return this.session;
          this.renewedAt = Date.now();
          this.setSession(next, remembered);
          // Badges and pictures were refused along with it: ask for them again.
          if (this.refusedToken === accessToken) this.loadBadgesAndProfiles();
          return next;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  /** The current session with a token that's good for at least a few more minutes. */
  private async freshSession(): Promise<Session | null> {
    if (!this.session) return null;
    if (this.session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return this.session;
    try {
      const next = await this.refreshOnce();
      if (next) return next;
      await this.logout("Your Twitch login expired, so ZooChattr switched to anonymous reading. Log in again to chat.");
      return null;
    } catch {
      return this.session;
    }
  }

  /**
   * Twitch refused the login: renews it. While that's no help (the login service is down, or chat refuses a login that
   * was only just renewed), reading goes on without it and the login is tried again every 15 seconds.
   */
  private async recoverAuth(): Promise<void> {
    if (this.recoveringAuth) {
      // The renewal under way may end without reconnecting, if you log out meanwhile. When it helps, it ends this timer.
      this.retryLogin("Retrying login", LOGIN_RETRY_MS);
      return;
    }
    if (!this.session) {
      this.retryLogin("Retrying anonymously", 5_000);
      return;
    }
    const { accessToken } = this.session;
    this.refusedToken = accessToken;
    this.recoveringAuth = true;
    // Only a read connection that tried this token. One that Twitch refuses without a login waits for the timer.
    const readWithout = () => {
      if (this.readToken === accessToken && this.read.status !== "connected") {
        this.read.restart("Reading without your login for now");
      }
    };
    const slow = setTimeout(readWithout, this.loginSlow ? 0 : LOGIN_WAIT_MS);
    try {
      // The distance either way, so a clock that was set back can't hold off renewals.
      const justRenewed = Math.abs(Date.now() - this.renewedAt) < RENEW_GAP_MS;
      const next = justRenewed ? undefined : await this.refreshOnce().catch(() => undefined);
      if (next) {
        this.cancelLoginRetry();
        this.reconnect("Logged back in");
      } else if (next === null) {
        await this.logout("Twitch rejected your saved login, so ZooChattr switched to anonymous reading. Log in again to chat.");
      } else {
        readWithout();
        this.retryLogin("Retrying login", LOGIN_RETRY_MS);
      }
    } finally {
      clearTimeout(slow);
      this.recoveringAuth = false;
    }
  }

  /** One timer for all refusals together, or every one of them would start tries of its own. */
  private retryLogin(reason: string, ms: number): void {
    this.loginRetry ??= setTimeout(() => {
      this.loginRetry = null;
      this.reconnect(reason);
    }, ms);
  }

  private cancelLoginRetry(): void {
    if (this.loginRetry) clearTimeout(this.loginRetry);
    this.loginRetry = null;
  }

  /** Connects what isn't connected. What works stays: a connection outlives its token, and dropping it loses lines. */
  private reconnect(reason: string): void {
    for (const connection of [this.read, this.write]) {
      if (connection && connection.status !== "connected") connection.restart(reason);
    }
  }

  private async validateHourly(): Promise<void> {
    if (!this.session) return;
    const { accessToken } = this.session;
    try {
      const info = await validateToken(accessToken);
      const session = this.session;
      // Renewed or logged out while Twitch was answering: the answer is about a token no longer in use.
      if (session?.accessToken !== accessToken) return;
      if (!info) await this.recoverAuth();
      else {
        const { auth } = get();
        this.setSession(withAnswer(session, info), auth.status === "logged_in" && auth.remembered);
      }
    } catch {
      // Offline; try again next hour.
    }
  }

  async completeLogin(session: Session): Promise<void> {
    // In use before it's saved: a renewal of the login before it may answer meanwhile, and must see it was replaced.
    this.setSession(session);
    const remembered = await this.persistSession(session);
    if (this.session?.accessToken !== session.accessToken) return;
    this.setSession(this.session, remembered);
    this.cancelLoginRetry();
    this.read.restart("Logging in");
    this.startWrite();
    this.loadBadgesAndProfiles();
    this.armFollows();
    toast.success(`Logged in as ${session.login}`, { description: "Your messages go out as you now." });
  }

  async logout(reason?: string): Promise<void> {
    const session = this.session;
    if (this.settingsUiOnly) {
      // Settings never holds tokens — clear the keyring and tell main to drop its session.
      if (get().auth.status !== "logged_in" && !session) return;
      const failure = await this.deleteSavedLogin();
      if (failure) {
        toast.error("Couldn't log out", { description: `${failure} You're still logged in. Try again.` });
        return;
      }
      this.setSession(null);
      if (reason) toast.warning(reason);
      else toast("Logged out", { description: "Still reading chat anonymously." });
      return;
    }
    if (!session) return;
    this.setSession(null);
    this.cancelLoginRetry();
    this.armFollows();
    this.stopWrite();
    for (const pending of this.pendingSends) clearTimeout(pending.timer);
    this.pendingSends = [];
    this.globalBadges = new Map();
    this.channelBadges.clear();
    set((s) => ({
      badgeVersion: s.badgeVersion + 1,
      channels: Object.fromEntries(Object.entries(s.channels).map(([k, c]) => [k, { ...c, me: undefined }])),
    }));
    this.read.restart("Switching to anonymous reading");
    const failure = await this.deleteSavedLogin();
    if (reason) toast.warning(reason);
    else {
      void revokeToken(session.clientId, session.accessToken);
      if (!failure) toast("Logged out", { description: "Still reading chat anonymously." });
      else {
        toast.warning("Logged out, but your saved login couldn't be removed", {
          description: `${failure} ZooChattr may log you in again at the next start. If it does, log out again.`,
        });
      }
    }
  }

  /** Null when it's gone, else what the credential store said. */
  private async deleteSavedLogin(): Promise<string | null> {
    try {
      await platform.clearSession();
    } catch (err) {
      return `${get().appInfo?.tokenStore ?? "The credential store"} said: ${errorText(err)}.`;
    }
    // Only now: a window that hears this and still finds the saved login would log in with it again.
    void this.broadcastSessionChanged();
    return null;
  }

  // ---------------------------------------------------------------- connections

  private startWrite(): void {
    this.stopWrite();
    const write = new IrcConnection({
      url: config.ircUrl,
      name: "write",
      joinChannels: false,
      getCredentials: async () => {
        const session = await this.freshSession();
        if (!session) throw new Error("Not logged in");
        return { nick: session.login, pass: `oauth:${session.accessToken}` };
      },
      onMessage: (message) => this.onWriteMessage(message),
      onStatus: (status, detail) => {
        if (this.write !== write) return;
        set({ write: { status, detail, since: Date.now() } });
        if (status === "auth_failed") void this.recoverAuth();
      },
    });
    this.write = write;
    write.start();
  }

  private stopWrite(): void {
    const write = this.write;
    this.write = null;
    write?.stop();
    set({ write: null });
  }

  retryNow(): void {
    this.read.retryNow();
    this.write?.retryNow();
  }

  private onReadStatus(status: ConnectionStatus, detail: ConnectionDetail): void {
    set({ read: { status, detail, since: Date.now() } });
    if (status === "connected") {
      if (this.everConnected) this.noteGaps();
      const now = Date.now();
      set((s) => ({
        channels: Object.fromEntries(
          Object.entries(s.channels).map(([k, c]) => [k, { ...c, status: "joining" as const, joinRequestedAt: now }]),
        ),
      }));
      if (this.dropAnnounced) {
        // What was said meanwhile comes in a few seconds when there is a service to ask.
        const { settings } = get();
        const hasService = settings.publicRecentMessages || (this.hasHistoryToken && !!activeHistoryServer(settings));
        const missed = settings.rememberChatHistory && hasService ? "" : " Anything said while ZooChattr was offline was missed.";
        this.enqueue(systemMessage(ALL_CHANNELS, `Reconnected.${missed}`, "success"));
        this.dropAnnounced = false;
      }
      this.everConnected = true;
    } else if (status === "reconnecting" && this.everConnected && !this.dropAnnounced) {
      this.dropAnnounced = true;
      this.enqueue(
        systemMessage(ALL_CHANNELS, `Lost the connection to Twitch chat (${detail.reason ?? "network error"}). Reconnecting…`, "warn"),
      );
    } else if (status === "auth_failed") {
      void this.recoverAuth();
    }
  }

  private onReadMessage(message: IrcMessage): void {
    // The tag itself: a line without one gets the PC clock's time, and that clock is what this is there to check.
    const sentAt = Number(message.tags["tmi-sent-ts"]);
    if (isUsableTime(sentAt) && sentAt > this.twitchTime) {
      this.twitchTime = sentAt;
      // Chat cleared "after" a line that comes in now: the PC clock ran ahead then. Left like that, it would keep new
      // chat from being filled in until that time comes.
      if (sentAt + OVERLAP_MS < get().settings.historyClearedAt) this.updateSettings({ historyClearedAt: sentAt });
    }
    const self = this.session?.login;
    switch (message.command) {
      case "PRIVMSG": {
        const chat = privmsgToChat(message, self);
        if (this.alreadyShown(chat, message.tags.id)) return;
        if (chat.self && this.resolvePending(chat)) return;
        this.enqueue(this.withHighlight(chat));
        return;
      }
      case "USERNOTICE": {
        const chat = usernoticeToChat(message, self);
        if (this.alreadyShown(chat, message.tags.id)) return;
        this.enqueue(this.withHighlight(chat));
        return;
      }
      case "ROOMSTATE":
        this.onRoomState(message);
        return;
      case "USERSTATE":
        this.onUserState(message);
        return;
      case "NOTICE":
        this.onNotice(message, false);
        return;
      case "CLEARCHAT":
        this.onClearChat(message);
        return;
      case "CLEARMSG":
        this.onClearMsg(message);
        return;
    }
  }

  /** Replies to you and extra highlight words count like a name mention (never your own messages). */
  private withHighlight(message: ChatMessage): ChatMessage {
    const settings = get().settings;
    const words = isFeatureOn(settings, message.channel, "highlightWords") ? settings.highlightWords : null;
    return flagMentions(message, this.session?.login, words);
  }

  private onWriteMessage(message: IrcMessage): void {
    if (message.command === "USERSTATE") {
      this.onUserState(message);
      this.markPendingSent(channelFromParam(message.params[0]));
    } else if (message.command === "NOTICE") {
      this.onNotice(message, true);
    }
  }

  private onRoomState(message: IrcMessage): void {
    const channel = channelFromParam(message.params[0]);
    const current = get().channels[channel];
    if (!current) return;
    const state = parseRoomState(message);
    const roomChanged = !!state.roomId && state.roomId !== current.roomId;
    const nowJoined = !!state.roomId && current.status !== "joined";
    this.patchChannel(channel, (c) => ({
      ...c,
      roomState: { ...c.roomState, ...state },
      roomId: state.roomId ?? c.roomId,
      status: state.roomId ? "joined" : c.status,
      error: state.roomId ? undefined : c.error,
    }));
    if (nowJoined && this.gaps.has(channel)) this.armGapFill();
    if (state.roomId && (nowJoined || roomChanged)) {
      const lastLoad = this.emoteLoadedAt.get(channel) ?? 0;
      // Retry right away when a previous download failed (don't remember a blip as "no emotes").
      const retry = emoteRegistry.channelNeedsRetry(channel);
      if (roomChanged || retry || Date.now() - lastLoad > EMOTE_RELOAD_GAP_MS) {
        this.emoteLoadedAt.set(channel, Date.now());
        void emoteRegistry.loadChannel(channel, state.roomId, retry);
      }
      if (this.session && (roomChanged || !this.channelBadges.has(channel))) {
        void this.loadChannelBadges(channel, state.roomId);
      }
    }
  }

  private onUserState(message: IrcMessage): void {
    const channel = channelFromParam(message.params[0]);
    if (!get().channels[channel]) return;
    const me = parseUserState(message);
    this.patchChannel(channel, (c) => ({ ...c, me }));
  }

  private onNotice(message: IrcMessage, fromWrite: boolean): void {
    const channel = channelFromParam(message.params[0]);
    const text = message.params[1] ?? "";
    const msgId = message.tags["msg-id"] ?? "";
    if (!channel || channel === "*" || !get().channels[channel]) return;
    if (msgId === "msg_channel_suspended") {
      this.patchChannel(channel, (c) => ({ ...c, status: "error", error: text || "This channel is suspended." }));
    }
    if (fromWrite && this.failPending(channel, text)) return;
    const notice = noticeToChat(message);
    if (notice) this.enqueue(notice);
  }

  private onClearChat(message: IrcMessage): void {
    const channel = channelFromParam(message.params[0]);
    const target = message.params[1]?.toLowerCase();
    if (!get().channels[channel]) return;
    if (!target) {
      this.stopReading((m) => m.channel === channel);
      this.enqueue(systemMessage(channel, "A moderator cleared the chat."));
      return;
    }
    this.markDeleted(channel, (m) => m.login === target);
  }

  private onClearMsg(message: IrcMessage): void {
    const channel = channelFromParam(message.params[0]);
    const targetId = message.tags["target-msg-id"];
    if (targetId) this.markDeleted(channel, (m) => m.id === targetId, true);
  }

  // ---------------------------------------------------------------- sending

  send(channel: string, raw: string, reply?: { id: string; login: string; displayName: string; text: string }): ActionResult {
    // Line breaks (a paste, an inserted snippet) become spaces: IRC sends one line per message.
    const text = raw.replace(/[\r\n\0]+/g, " ").trim();
    if (!text) return { ok: false };
    if (!this.session || !this.write) return { ok: false, error: "Log in with Twitch to chat. Reading works without it." };
    const view = get().channels[channel];
    if (!view) return { ok: false, error: "Join that channel first." };
    if (Array.from(text).length > 500) return { ok: false, error: "Twitch messages max out at 500 characters." };

    let wire = text;
    let shown = text;
    let kind: ChatMessage["kind"] = "chat";
    if (text.startsWith("/")) {
      const command = text.split(/\s/, 1)[0].toLowerCase();
      if (command !== "/me") {
        return {
          ok: false,
          error: `${command} isn't available here. Twitch retired chat commands over IRC; only /me still works.`,
        };
      }
      shown = text.slice(3).trim();
      if (!shown) return { ok: false, error: "Add a message after /me." };
      wire = `\u0001ACTION ${shown}\u0001`;
      kind = "action";
    }

    const parentId = reply ? replyParentMsgId(reply.id) : null;
    if (reply && !parentId) return { ok: false, error: "That message can't be replied to." };

    const limit = view.me?.mod ? 100 : 20;
    const now = Date.now();
    this.sentLog = this.sentLog.filter((t) => now - t < 30_000);
    if (this.sentLog.length >= limit) {
      return { ok: false, error: `Easy there: Twitch allows ${limit} messages every 30 seconds.` };
    }
    if (!this.write.privmsg(channel, wire, parentId ?? undefined)) {
      return { ok: false, error: "Not connected to Twitch chat right now. Your message wasn't sent." };
    }
    this.sentLog.push(now);

    const id = localId("send");
    const me = view.me;
    this.enqueue({
      id,
      channel,
      kind,
      ts: now,
      login: this.session.login,
      userId: this.session.userId,
      displayName: me?.displayName ?? this.session.login,
      color: me?.color,
      badges: me?.badges ?? [],
      text: shown,
      twitchEmotes: [],
      self: true,
      pending: "sending",
      reply:
        reply && parentId
          ? { login: reply.login, displayName: reply.displayName || reply.login, text: replySnippet(reply.text) }
          : undefined,
    });
    this.pendingSends.push({
      id,
      channel,
      text: shown,
      state: "sending",
      timer: setTimeout(() => this.expirePending(id), 10_000),
    });
    this.patchChannel(channel, (c) => ({ ...c, sent: (c.sent ?? 0) + 1 }));
    return { ok: true };
  }

  /** Recent chatters in this channel, newest first. Read when Tab is pressed, not on each message. */
  activeChatters(channel: string): readonly ActiveUser[] {
    return this.chatterLists.get(channel) ?? NO_CHATTERS;
  }

  private noteUsers(channel: string, messages: readonly ChatMessage[]): void {
    const prev = this.chatterLists.get(channel) ?? NO_CHATTERS;
    const next = rememberUsers(prev, messages, this.session?.login);
    if (next !== prev) this.chatterLists.set(channel, next);
    // Restored history can be tens of thousands of rows; learn its words in the background.
    if (messages.length > 2_000) void chatWords.noteGradually(messages);
    else chatWords.note(messages);
  }

  /** History can load before login. Drop your own name once the account is known. */
  private dropSelfFromChatters(login: string): void {
    const self = login.toLowerCase();
    for (const [channel, list] of this.chatterLists) {
      if (!list.some((user) => user.login === self)) continue;
      const next = list.filter((user) => user.login !== self);
      if (next.length) this.chatterLists.set(channel, next);
      else this.chatterLists.delete(channel);
    }
  }

  /** Notes a line's Twitch id; drops the oldest once a channel holds SEEN_IDS_PER_CHANNEL. */
  private rememberId(channel: string, message: ChatMessage): void {
    if (message.kind === "system" || message.id.startsWith("send-")) return;
    let seen = this.seenIds.get(channel);
    if (!seen) this.seenIds.set(channel, (seen = new Set()));
    seen.delete(message.id);
    seen.add(message.id);
    if (seen.size > SEEN_IDS_PER_CHANNEL) seen.delete(seen.values().next().value as string);
  }

  /** True when a live line with this Twitch id already came in for its channel (live, saved or history server). */
  private alreadyShown(message: ChatMessage, twitchId: string | undefined): boolean {
    // A late line for a channel you left is dropped by flush; don't start a new id list for it.
    if (!twitchId || twitchId.startsWith("send-") || !get().channels[message.channel]) return false;
    if (this.seenIds.get(message.channel)?.has(twitchId)) {
      console.debug("[zoochattr] dropped duplicate", message.channel, twitchId, message.login);
      return true;
    }
    this.rememberId(message.channel, message);
    return false;
  }

  /** Twitch echoes our message on the read connection with full emote tags; swap it in. */
  private resolvePending(echo: ChatMessage): boolean {
    let index = this.pendingSends.findIndex((p) => p.channel === echo.channel && p.text === echo.text);
    if (index < 0) index = this.pendingSends.findIndex((p) => p.channel === echo.channel);
    if (index >= 0) {
      const [pending] = this.pendingSends.splice(index, 1);
      clearTimeout(pending.timer);
      this.replaceMessage(pending.channel, pending.id, () => echo);
      return true;
    }
    // The 10s tracker is gone (failed or dropped). A late echo must replace the
    // local row, not sit beside it.
    return this.replaceLateOwnEcho(echo);
  }

  /** Oldest matching local send within two minutes. Newest-last, so scan from the end and keep the oldest hit. */
  private replaceLateOwnEcho(echo: ChatMessage): boolean {
    const list = get().channels[echo.channel]?.messages;
    if (!list) return false;
    const cutoff = Date.now() - 120_000;
    let matchId: string | undefined;
    for (let i = list.length - 1; i >= 0; i--) {
      const message = list[i];
      if (message.ts < cutoff) break;
      if (message.id.startsWith("send-") && message.text === echo.text) matchId = message.id;
    }
    if (!matchId) return false;
    forgetNotSent(matchId);
    this.replaceMessage(echo.channel, matchId, () => echo);
    return true;
  }

  private markPendingSent(channel: string): void {
    const pending = this.pendingSends.find((p) => p.channel === channel && p.state === "sending");
    if (!pending) return;
    pending.state = "sent";
    this.replaceMessage(channel, pending.id, (m) => ({ ...m, pending: undefined }));
  }

  private failPending(channel: string, reason: string): boolean {
    const index = this.pendingSends.findIndex((p) => p.channel === channel);
    if (index < 0) return false;
    const [pending] = this.pendingSends.splice(index, 1);
    clearTimeout(pending.timer);
    this.replaceMessage(channel, pending.id, (m) => ({ ...m, pending: "failed", failReason: reason }));
    sayNotSent(pending.id, channel, reason, () => this.windowSeen);
    return true;
  }

  /** A fill brought Twitch's copy of this message. */
  private forgetPending(id: string): void {
    this.pendingSends = this.pendingSends.filter((pending) => {
      if (pending.id === id) clearTimeout(pending.timer);
      return pending.id !== id;
    });
    forgetNotSent(id);
  }

  private expirePending(id: string): void {
    const index = this.pendingSends.findIndex((p) => p.id === id);
    if (index < 0) return;
    const [pending] = this.pendingSends.splice(index, 1);
    if (pending.state === "sending") {
      const failReason = "Twitch never confirmed this message, so it probably wasn't sent.";
      this.replaceMessage(pending.channel, id, (m) => ({ ...m, pending: "failed", failReason }));
      sayNotSent(id, pending.channel, failReason, () => this.windowSeen);
    }
  }

  // ---------------------------------------------------------------- message buffer

  /** Total messages received since launch (for soak stats). */
  received = 0;

  private enqueue(message: ChatMessage): void {
    this.received++;
    this.queue.push(message);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 80);
  }

  /** Shows the waiting lines and reads them aloud, except the `removed` ones: those are only shown. */
  private flush(removed?: (message: RemovableLine) => boolean): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];

    if (batch.some((m) => m.mention && !m.self) && !document.hasFocus() && Date.now() - this.lastAttention > 10_000) {
      this.lastAttention = Date.now();
      void platform.requestAttention().catch(() => undefined);
    }
    this.maybeMentionSound(batch);
    ttsEngine()?.onLive(removed ? batch.filter((m) => !removed(m)) : batch);

    const noted = new Map<string, ChatMessage[]>();
    set((state) => {
      const { mode, focused } = state.settings;
      const additions = new Map<string, ChatMessage[]>();
      const counts = new Map<string, { unread: number; mentions: number }>();
      const add = (channel: string, message: ChatMessage) => {
        const list = additions.get(channel);
        if (list) list.push(message);
        else additions.set(channel, [message]);
      };

      for (const message of batch) {
        if (message.channel === ALL_CHANNELS) {
          for (const channel of Object.keys(state.channels)) add(channel, message);
          continue;
        }
        if (!state.channels[message.channel]) continue;
        add(message.channel, message);
        const visible = this.windowSeen && channelOnScreen(mode, focused, state.settings.gridChannels, message.channel);
        const countable = message.kind === "chat" || message.kind === "action" || message.kind === "event";
        if (!visible && countable && !message.self) {
          const c = counts.get(message.channel) ?? { unread: 0, mentions: 0 };
          c.unread++;
          if (message.mention) c.mentions++;
          counts.set(message.channel, c);
        }
      }

      const channels = { ...state.channels };
      for (const [channel, list] of additions) {
        const view = channels[channel];
        const next = view.messages.concat(list);
        const c = counts.get(channel);
        channels[channel] = {
          ...view,
          messages: this.capMessages(next),
          unread: view.unread + (c?.unread ?? 0),
          mentions: view.mentions + (c?.mentions ?? 0),
        };
        this.scheduleHistorySave(channel);
      }
      for (const [channel, list] of additions) noted.set(channel, list);
      return { channels };
    });
    for (const [channel, list] of noted) this.noteUsers(channel, list);
  }

  /**
   * One chime per cooldown when a live mention lands in any joined chat.
   * Saved history never comes through here, so reopening a log stays quiet.
   */
  private maybeMentionSound(batch: ChatMessage[]): void {
    const settings = get().settings;
    if (!settings.mentionSound) return;
    const open = new Set(Object.keys(get().channels));
    const mentioned = batch.some(
      (m) => m.mention && !m.self && open.has(m.channel) && (m.kind === "chat" || m.kind === "action" || m.kind === "event"),
    );
    if (!mentioned) return;
    const now = Date.now();
    if (!mentionDue(now, this.lastMentionSoundAt, settings.mentionSoundCooldown * 1000)) return;
    this.lastMentionSoundAt = now;
    playMentionChime(THEMES[resolveSkin(settings.skin, settings.autoLightSkin, settings.autoDarkSkin, prefersDarkNow())].animal);
  }

  /** With history on: keep ~48h. Otherwise keep the short live buffer. */
  private capMessages(messages: ChatMessage[]): ChatMessage[] {
    if (get().settings.rememberChatHistory) return trimLiveBuffer(messages);
    return messages.length > config.messageCapPerChannel ? messages.slice(-config.messageCapPerChannel) : messages;
  }

  private replaceMessage(channel: string, id: string, update: (message: ChatMessage) => ChatMessage): void {
    this.flush();
    let changed = false;
    set((state) => {
      const view = state.channels[channel];
      if (!view) return {};
      const list = view.messages;
      let index = -1;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].id === id) {
          index = i;
          break;
        }
      }
      if (index < 0) return {};
      changed = true;
      const next = list.slice();
      next[index] = update(list[index]);
      // Twitch's copy of your own message has another id. A divider under it stays.
      const readMarker = view.readMarker === id ? next[index].id : view.readMarker;
      return { channels: { ...state.channels, [channel]: { ...view, messages: next, readMarker } } };
    });
    // A pending row is stripped before it hits disk. The echo has to be written too.
    if (changed) this.scheduleHistorySave(channel);
  }

  /** A moderator removed these lines: no longer read them aloud, not even those that weren't shown yet. */
  private stopReading(removed: (message: RemovableLine) => boolean): void {
    ttsEngine()?.removeLines(removed);
    this.flush(removed);
  }

  private markDeleted(channel: string, match: (message: RemovableLine) => boolean, newestOnly = false): void {
    this.stopReading((m) => m.channel === channel && match(m));
    let changed = false;
    set((state) => {
      const view = state.channels[channel];
      if (!view) return {};
      const list = view.messages;
      const hit = (m: ChatMessage) => m.channel === channel && !m.deleted && match(m);
      if (newestOnly) {
        for (let i = list.length - 1; i >= 0; i--) {
          if (!hit(list[i])) continue;
          changed = true;
          const next = list.slice();
          next[i] = { ...list[i], deleted: true };
          return { channels: { ...state.channels, [channel]: { ...view, messages: next } } };
        }
        return {};
      }
      if (!list.some(hit)) return {};
      changed = true;
      return {
        channels: {
          ...state.channels,
          [channel]: { ...view, messages: list.map((m) => (hit(m) ? { ...m, deleted: true } : m)) },
        },
      };
    });
    if (changed) this.scheduleHistorySave(channel);
  }

  private patchChannel(channel: string, update: (view: ChannelView) => ChannelView): void {
    set((state) => {
      const view = state.channels[channel];
      return view ? { channels: { ...state.channels, [channel]: update(view) } } : {};
    });
  }

  // ---------------------------------------------------------------- channels & view

  /** `toGrid: false`: only follow it (a drag onto a pane places it itself), so no grid slot and no "grid is full" note. */
  addChannel(input: string, { toGrid = true }: { toGrid?: boolean } = {}): ActionResult & { channel?: string } {
    const name = normalizeChannelName(input);
    if (!name) return { ok: false, error: "That doesn't look like a Twitch channel. Use letters, numbers and underscores." };
    if (this.settingsUiOnly) {
      if (get().settings.channels.includes(name)) return { ok: true, channel: name };
      this.updateSettings((s) => ({
        channels: [...s.channels, name],
        gridChannels: fillFreePane(s.gridChannels, name, this.gridCap()) ?? s.gridChannels,
        focused: s.mode === "focused" || !s.focused ? name : s.focused,
      }));
      return { ok: true, channel: name };
    }
    if (get().channels[name]) {
      if (get().settings.mode === "focused") this.focus(name);
      return { ok: true, channel: name };
    }
    set((s) => ({ channels: { ...s.channels, [name]: newChannelView(name) } }));
    const placed = toGrid ? fillFreePane(get().settings.gridChannels, name, this.gridCap()) : null;
    const gridFull = toGrid && !placed;
    this.updateSettings((s) => ({
      channels: [...s.channels, name],
      gridChannels: placed ?? s.gridChannels,
      focused: s.mode === "focused" || !s.focused ? name : s.focused,
    }));
    this.openChannel(name);
    if (this.session) {
      void this.loadProfiles([name]);
      this.queueLivePoll();
    }
    if (gridFull) {
      toast(`Added #${name}`, {
        description: `Grid is full (${this.gridCap()}). Empty a pane with − and pick it there, or open it alone anytime.`,
      });
    }
    return { ok: true, channel: name };
  }

  removeChannel(name: string): void {
    this.read.part(name);
    emoteRegistry.removeChannel(name);
    this.emoteLoadedAt.delete(name);
    this.emoteRetries.delete(name);
    this.channelBadges.delete(name);
    this.pendingSends = this.pendingSends.filter((p) => {
      if (p.channel === name) clearTimeout(p.timer);
      return p.channel !== name;
    });
    // Also shows and saves the lines that weren't on screen yet.
    this.stopReading((m) => m.channel === name);
    const view = get().channels[name];
    // Handed over here: the view is gone by the time the write gets its turn.
    if (view && get().settings.rememberChatHistory) {
      void this.appendUnsaved(name, { messages: view.messages, saved: this.historyOnDisk.get(name) ?? new WeakSet() });
    }
    this.dropHistoryChannel(name);
    this.chatterLists.delete(name);
    this.seenIds.delete(name);
    this.gaps.delete(name);
    this.gapsFailed.delete(name);
    clearReplyTarget(name);
    set((s) => {
      const channels = { ...s.channels };
      delete channels[name];
      return { channels };
    });
    this.updateSettings((s) => {
      const index = s.channels.indexOf(name);
      const channels = s.channels.filter((c) => c !== name);
      // Its pane stays where it is, empty.
      const gridChannels = clearPaneOf(s.gridChannels, name);
      const gridParked = s.gridParked.filter((c) => c !== name);
      const fallback = channels[Math.min(Math.max(index, 0), channels.length - 1)] ?? null;
      const tts = s.tts.channels.includes(name) ? { ...s.tts, channels: s.tts.channels.filter((c) => c !== name) } : s.tts;
      return { channels, gridChannels, gridParked, tts, focused: s.focused === name ? fallback : s.focused };
    });
    if (useUi.getState().armedComposer === name) useUi.setState({ armedComposer: null });
  }

  moveChannel(name: string, offset: number): void {
    this.updateSettings((s) => {
      const channels = moveItem(s.channels, name, offset);
      return channels ? { channels } : {};
    });
  }

  /** Reorder a box on the grid (not the full follow list). */
  moveGridChannel(name: string, offset: number): void {
    this.updateSettings((s) => {
      // Every pane of the view counts, empty ones too (so a pane can move into an empty pane at the end).
      const panes = [...s.gridChannels];
      while (panes.length < this.gridCap()) panes.push(EMPTY_PANE);
      const moved = moveItem(panes, name, offset);
      if (!moved) return {};
      const gridChannels = trimPanes(moved);
      this.announce(`Moved #${name} ${offset < 0 ? "earlier" : "later"}`);
      return { gridChannels };
    });
  }

  /** Exchange two grid boxes. */
  swapGridChannels(a: string, b: string): void {
    this.updateSettings((s) => {
      const gridChannels = swapItems(s.gridChannels, a, b);
      if (!gridChannels) return {};
      this.announce(`Swapped #${a} with #${b}`);
      return { gridChannels };
    });
  }

  /** Drop a followed channel onto a grid box, swapping when it is already pinned. */
  replaceInGrid(slot: string, incoming: string): void {
    if (!get().settings.channels.includes(incoming)) return;
    this.updateSettings((s) => {
      const gridChannels = replaceGridSlot(s.gridChannels, slot, incoming);
      if (!gridChannels) return {};
      const gridParked = s.gridParked.filter((c) => c !== incoming);
      this.announce(
        s.gridChannels.includes(incoming) ? `Swapped #${slot} with #${incoming}` : `Replaced #${slot} with #${incoming}`,
      );
      // The channel that lands in the focused pane takes over the focus.
      return { gridChannels, gridParked, focused: s.focused === slot ? incoming : s.focused };
    });
  }

  /** Panes in the current grid view (an old saved 5, 7 or 8 counts as the next offered view). */
  private gridCap(): number {
    return viewForSlots(get().settings.gridSlots);
  }

  /**
   * The bottom-left view switch. 1 is Single (the focused channel); 2–9 is the grid with that many panes. Going down
   * sets the extra pins aside; going up brings them back.
   */
  setView(view: ViewSize): void {
    if (view === 1) {
      this.setMode("focused");
      return;
    }
    this.setGridView(view);
    this.setMode("grid");
  }

  /** Grid size without leaving Single (the Settings row). Extra pins are set aside, set-aside ones come back. */
  setGridView(view: ViewSize): void {
    this.updateSettings((s) => ({ gridSlots: view, ...fitGridToView(s.gridChannels, s.gridParked, view) }));
  }

  private announce(text: string): void {
    useUi.setState((s) => ({ liveMessage: text, liveNonce: s.liveNonce + 1 }));
  }

  /** Pin a followed channel onto the grid (max {@link MAX_GRID_SLOTS}). */
  showInGrid(name: string): ActionResult {
    const settings = get().settings;
    if (!settings.channels.includes(name)) return { ok: false, error: "You're not following that channel." };
    if (settings.gridChannels.includes(name)) {
      this.setMode("grid");
      return { ok: true };
    }
    const cap = this.gridCap();
    const gridChannels = fillFreePane(settings.gridChannels, name, cap);
    if (!gridChannels) {
      return {
        ok: false,
        error: `Grid is full (${cap}). Empty a pane with − first, or read this channel alone (view 1).`,
      };
    }
    this.updateSettings((s) => ({ gridChannels, gridParked: s.gridParked.filter((c) => c !== name) }));
    this.setMode("grid");
    this.patchChannel(name, (c) => ({ ...c, unread: 0, mentions: 0 }));
    return { ok: true };
  }

  /** "−" on a pane: the channel stays joined (it counts unread), its pane stays where it is, empty. */
  hideFromGrid(name: string): void {
    const { mode, gridChannels } = get().settings;
    if (mode === "grid" && gridChannels.includes(name)) {
      this.flush();
      const last = get().channels[name]?.messages.at(-1)?.id;
      if (last) this.patchChannel(name, (c) => ({ ...c, readMarker: last }));
    }
    this.updateSettings((s) => ({ gridChannels: clearPaneOf(s.gridChannels, name), gridParked: s.gridParked.filter((c) => c !== name) }));
  }

  /**
   * The channel picker in grid pane `index` loaded `name` (a channel already in the app). A channel already on screen
   * swaps places with what the pane showed. The pane becomes the focused one, so the message box sends there.
   */
  setPaneChannel(index: number, name: string): void {
    const settings = get().settings;
    if (!settings.channels.includes(name) || index < 0 || index >= this.gridCap()) return;
    const replaced = settings.gridChannels[index];
    this.updateSettings((s) => ({
      gridChannels: placeInPane(s.gridChannels, index, name),
      gridParked: s.gridParked.filter((c) => c !== name),
      focused: name,
    }));
    if (replaced && replaced !== name) this.announce(`Replaced #${replaced} with #${name}`);
    if (settings.mode === "grid") this.patchChannel(name, (c) => ({ ...c, unread: 0, mentions: 0 }));
  }

  /** "−" in view 1: nothing is shown until a channel is picked (it stays joined). */
  clearSingle(): void {
    const { mode, focused } = get().settings;
    if (mode !== "focused" || !focused) return;
    this.markRead(focused, null);
    this.updateSettings({ focused: null });
  }

  private onScreen(channel: string): boolean {
    const { mode, focused, gridChannels } = get().settings;
    return this.windowSeen && channelOnScreen(mode, focused, gridChannels, channel);
  }

  /**
   * The window went to the tray or was minimized (false), or is back (true). Rust tells it, because the page still
   * counts as visible then. While it's away every chat counts unread lines; back again, the ones on screen are read
   * and their divider is where you left.
   */
  setWindowSeen(seen: boolean): void {
    if (seen === this.windowSeen) return;
    this.flush();
    this.windowSeen = seen;
    const { channels, settings } = get();
    const { mode, focused, gridChannels } = settings;
    const onScreen = Object.keys(channels).filter((name) => channelOnScreen(mode, focused, gridChannels, name));
    if (!seen) this.leftWithWindow = new Set(onScreen);
    for (const name of onScreen) {
      this.patchChannel(name, (c) => {
        const last = c.messages.at(-1)?.id;
        if (!seen) return { ...c, readMarker: last };
        // Nothing new: the divider would only appear above the next line, which you do see come in.
        return { ...c, unread: 0, mentions: 0, readMarker: c.readMarker === last ? undefined : c.readMarker };
      });
    }
    if (seen) this.onVisible();
  }

  /** Remembers where the user stopped reading the channel they're leaving. */
  private markRead(leaving: string | null, entering: string | null): void {
    const { mode } = get().settings;
    if (mode !== "focused" || !leaving || leaving === entering) return;
    this.flush();
    this.patchChannel(leaving, (c) => ({ ...c, readMarker: c.messages[c.messages.length - 1]?.id }));
  }

  /**
   * Makes a grid pane the focused one (teal underline; the message box sends there) without leaving the grid.
   * Ctrl+G then opens this pane alone.
   */
  setActivePane(name: string): void {
    const s = get().settings;
    if (s.focused === name || !s.channels.includes(name)) return;
    this.updateSettings({ focused: name });
  }

  focus(name: string): void {
    const settings = get().settings;
    const fromGrid = settings.mode === "grid";
    const wasOnGrid = fromGrid && settings.gridChannels.includes(name) && !this.leftWithWindow.delete(name);
    this.markRead(settings.focused, name);
    this.updateSettings({ mode: "focused", focused: name });
    this.patchChannel(name, (c) => ({
      ...c,
      unread: 0,
      mentions: 0,
      readMarker: readMarkerAfterFocus(fromGrid, wasOnGrid, c.readMarker),
    }));
  }

  setMode(mode: ViewMode): void {
    if (mode === "focused") {
      const { focused, channels, gridChannels } = get().settings;
      const target = focused ?? paneChannels(gridChannels)[0] ?? channels[0];
      if (target) this.focus(target);
      else this.updateSettings({ mode });
      return;
    }
    const { focused, gridChannels } = get().settings;
    const onGrid = new Set(gridChannels);
    if (focused && onGrid.has(focused)) {
      // Still on screen in a grid box. A divider here would say you left a chat you can see.
      const view = get().channels[focused];
      if (view?.readMarker) this.patchChannel(focused, (c) => ({ ...c, readMarker: undefined }));
    } else {
      this.markRead(focused, null);
    }
    this.updateSettings({ mode });
    // Only clear unread on channels that are actually on the grid.
    set((s) => ({
      channels: Object.fromEntries(
        Object.entries(s.channels).map(([k, c]) =>
          onGrid.has(k) && (c.unread || c.mentions) ? [k, { ...c, unread: 0, mentions: 0 }] : [k, c],
        ),
      ),
    }));
  }

  reloadEmotes(channel: string): void {
    const view = get().channels[channel];
    if (!view?.roomId) {
      toast("Emotes load once Twitch confirms the channel.");
      return;
    }
    this.emoteLoadedAt.set(channel, Date.now());
    this.globalEmotesLoadedAt = Date.now();
    void emoteRegistry.loadChannel(channel, view.roomId, true);
    void emoteRegistry.loadGlobal(true);
  }

  /** Throws away remembered emote lists and fetches fresh ones for every joined channel. */
  forgetEmotes(): void {
    emoteRegistry.forgetCache();
    this.refetchEmotes();
  }

  private refetchEmotes(): void {
    this.globalEmotesLoadedAt = Date.now();
    void emoteRegistry.loadGlobal(true);
    for (const view of Object.values(get().channels)) {
      if (view.roomId) {
        this.emoteLoadedAt.set(view.login, Date.now());
        void emoteRegistry.loadChannel(view.login, view.roomId, true);
      }
    }
  }

  /** `keepSavedHistory`: turning chat history off here stops saving but leaves the logs. Only the user's own toggle wipes them. */
  updateSettings(
    patch: Partial<Settings> | ((settings: Settings) => Partial<Settings>),
    { keepSavedHistory = false }: { keepSavedHistory?: boolean } = {},
  ): void {
    const before = get().settings;
    set((s) => {
      const next = { ...s.settings, ...(typeof patch === "function" ? patch(s.settings) : patch) };
      // Hiding, leaving or replacing the focused pane moves the focus to a pane that is still on screen.
      next.focused = focusOnGrid(next.mode, next.focused, next.gridChannels);
      return { settings: next };
    });
    const after = get().settings;
    if (after.closeToTray !== before.closeToTray) void platform.setCloseToTray(after.closeToTray).catch(() => undefined);
    if (after.startOnLogin !== before.startOnLogin && !inVerifyMode()) {
      void platform.setLaunchAtLogin(after.startOnLogin).catch((err) => {
        toast.error("Couldn't change start on login", { description: errorText(err) });
        set((s) => ({ settings: { ...s.settings, startOnLogin: before.startOnLogin } }));
      });
    }
    emoteRegistry.setPrefs(emotePrefsFrom(after));
    if (after.rememberEmotes && !before.rememberEmotes) {
      // Turning "remember" on: fetch once more so every current list gets stored.
      this.refetchEmotes();
    } else if (!after.rememberEmotes && before.rememberEmotes) {
      emoteRegistry.forgetCache();
    }
    if (after.rememberChatHistory && !before.rememberChatHistory) {
      for (const channel of Object.keys(get().channels)) this.scheduleHistorySave(channel);
      this.armHistoryFlush();
    } else if (!after.rememberChatHistory && before.rememberChatHistory) {
      this.stopHistoryFlush();
      this.forgetSaveFailures();
      if (!keepSavedHistory) void this.forgetAllHistory();
    }
    if (after.autoCheckUpdates !== before.autoCheckUpdates) {
      this.armUpdateChecks(after.autoCheckUpdates);
    }
    this.saveDirty = true;
    void this.persistSettings();
  }

  /** Saves a word list from Settings or the message box. Words past the limit aren't kept, so it names them. */
  saveWordList(setting: "highlightWords" | "blockedEmotes" | "spellDictionary", words: string[]): void {
    this.updateSettings({ [setting]: words.slice(0, MAX_WORDS) });
    const left = words.slice(MAX_WORDS);
    if (!left.length) return;
    const list = { highlightWords: "list of highlight words", blockedEmotes: "list of blocked emotes", spellDictionary: "dictionary" }[setting];
    const more = left.length > 3 ? ` and ${left.length - 3} more` : "";
    toast.warning(`Your ${list} is full`, {
      description: `It holds ${MAX_WORDS} words. Not saved: ${left.slice(0, 3).join(", ")}${more}. Remove some words in Settings to make room.`,
    });
  }

  /** The speaker button on a chat's header: read this chat aloud, or stop. */
  toggleTtsChannel(name: string): void {
    this.updateSettings((s) => {
      const on = s.tts.channels.includes(name);
      return { tts: { ...s.tts, channels: on ? s.tts.channels.filter((c) => c !== name) : [...s.tts.channels, name] } };
    });
  }

  /** Has Google speak `text` with the saved key: chat lines, and the samples in Settings. */
  async speak(text: string, voice: string, rate: number): Promise<platform.TtsOutcome> {
    const refused = this.spendSpeech(text);
    if (refused) return refused;
    let sent = false;
    try {
      const outcome = await platform.ttsSpeak(text, voice, rate);
      sent = outcome.kind !== "noKey";
      return outcome;
    } finally {
      // Without a key, or when the credential store fails, nothing left this PC.
      if (!sent) this.countSpeech(-sentCharacters(text));
    }
  }

  /** Checks a Google key, which speaks a few words, and saves it when Google accepts it. */
  async checkTtsKey(key: string): Promise<platform.TtsOutcome> {
    return this.spendSpeech(KEY_CHECK_TEXT) ?? platform.ttsKeyCheck(key);
  }

  /**
   * Everything that goes to Google passes here first: held back when it would go over the month's limit, else counted.
   * Counted before it is sent, so that neither a quit nor a lost answer can hide it.
   */
  private spendSpeech(text: string): platform.TtsOutcome | null {
    const { tts, ttsUsage } = get().settings;
    const characters = sentCharacters(text);
    const used = ttsUsage[usageMonth()] ?? 0;
    if (tts.monthlyLimit > 0 && used + characters > tts.monthlyLimit) return { kind: "limitReached", limit: tts.monthlyLimit };
    this.countSpeech(characters);
    return null;
  }

  /** The count changes with every line read, so its save waits a while. Any other save, and quitting, takes it along. */
  private countSpeech(characters: number): void {
    set((s) => ({ settings: { ...s.settings, ttsUsage: addUsage(s.settings.ttsUsage, usageMonth(), characters) } }));
    this.saveDirty = true;
    this.ttsUsageTimer ??= setTimeout(() => {
      this.ttsUsageTimer = null;
      void this.persistSettings();
    }, TTS_USAGE_SAVE_MS);
  }

  /** Wipe every saved chat log (Settings → Storage). */
  async clearSavedHistory(): Promise<void> {
    // Before the wipe, so a save that starts meanwhile can't write these lines again. And after it, because a log that
    // was still loading may have put its lines on screen.
    this.forgetShownHistory();
    if (!(await this.wipeSavedHistory())) return;
    this.forgetShownHistory();
    toast("Chat history cleared", { description: "Saved logs for every channel are gone." });
  }

  /** Chat up to now stays away: it isn't asked for or filled in again. */
  private rememberClear(): void {
    // Lines have Twitch's time: with a PC clock that is behind, the last ones would seem to come after the clear.
    const shown = Object.values(get().channels).map((view) => newestTwitchTime(view.messages) ?? 0);
    this.updateSettings((s) => ({ historyClearedAt: Math.max(s.historyClearedAt, Date.now(), this.twitchTime, ...shown) }));
  }

  private forgetShownHistory(): void {
    this.forgetSaveFailures();
    this.rememberClear();
    this.historyUnsaved.clear();
    this.historyOnDisk.clear();
    set((state) => ({
      channels: Object.fromEntries(Object.entries(state.channels).map(([name, view]) => [name, { ...view, messages: [] }])),
    }));
  }

  /** Replaces every preference (not the channel list or view) with the ones from a backup or the defaults. */
  replacePreferences(source: Settings): void {
    this.updateSettings(
      (current) => {
        const next: Partial<Settings> = { ...source };
        delete next.channels;
        delete next.gridChannels;
        delete next.gridParked;
        delete next.focused;
        delete next.mode;
        delete next.version;
        // A backup from before you cleared the chat doesn't bring it back.
        next.historyClearedAt = Math.max(current.historyClearedAt, source.historyClearedAt);
        delete next.ttsUsage;
        // Keep the view pointing at a channel we actually have, and the pins within the (possibly new) view size.
        // Same view size: a pane emptied on purpose stays empty.
        const slots = next.gridSlots ?? current.gridSlots;
        const refill = viewForSlots(slots) !== viewForSlots(current.gridSlots);
        return { ...next, focused: current.focused, ...fitGridToView(current.gridChannels, current.gridParked, slots, refill) };
      },
      { keepSavedHistory: true },
    );
  }

  /**
   * Applies a backup and says what happened. Saved chat logs stay, even when the backup turns history off.
   * Returns the backup's channels that aren't open, for the caller to join.
   */
  restoreBackup(backup: Settings): string[] {
    const historyTurnedOff = get().settings.rememberChatHistory && !backup.rememberChatHistory;
    this.replacePreferences(backup);
    const known = new Set(get().settings.channels);
    const added = backup.channels.filter((channel) => !known.has(channel));
    const saveBlocked = this.savesBlocked;
    const show = saveBlocked ? toast.warning : toast.success;
    show(saveBlocked ? "Settings restored for now" : "Settings restored", {
      description: restoreSummary(added.length, historyTurnedOff, saveBlocked),
      duration: historyTurnedOff || saveBlocked ? 15_000 : undefined,
    });
    return added;
  }

  /** Puts every preference back to its default. */
  resetPreferences(): void {
    this.replacePreferences(DEFAULT_SETTINGS);
    const saveBlocked = this.savesBlocked;
    const show = saveBlocked ? toast.warning : toast;
    show(saveBlocked ? "Settings reset for now" : "Settings reset", {
      description: `Everything but your channels and login is back to the defaults.${saveBlocked ? ` ${NOT_SAVED_NOTE}` : ""}`,
    });
  }

  /** Saves right away (so closing the window can't lose a change), one write at a time, latest state wins. */
  private persistSettings(): Promise<void> {
    if (!this.saving && !this.savesBlocked) this.savingDone = this.writeSettings();
    return this.savingDone;
  }

  private async writeSettings(): Promise<void> {
    this.saving = true;
    try {
      while (this.saveDirty) {
        this.saveDirty = false;
        try {
          await platform.saveSettings(get().settings);
          this.saveErrorShown = false;
          if (this.settingsUiOnly) void this.broadcastSettingsChanged();
        } catch (err) {
          if (!this.saveErrorShown) {
            this.saveErrorShown = true;
            toast.error("Couldn't save settings", { description: errorText(err) });
          }
        }
      }
    } finally {
      this.saving = false;
    }
  }

  private tick(): void {
    if (this.read.status !== "connected") return;
    const now = Date.now();
    for (const view of Object.values(get().channels)) {
      if (view.status === "joining" && now - view.joinRequestedAt > JOIN_TIMEOUT_MS) {
        this.patchChannel(view.login, (c) => ({
          ...c,
          status: "error",
          error: `Twitch never confirmed #${c.login}. Check the spelling; the channel may not exist or may be banned.`,
        }));
      }
    }
    this.refreshStaleEmotes(now);
  }

  /**
   * New, removed or renamed 7TV / BTTV / FFZ emotes show up without a restart: a channel's lists are
   * fetched again once they're an hour old (global ones after 12 hours), one set per 5 s tick so the
   * requests are spread out. The emotes on screen stay until the fresh list arrives.
   */
  private refreshStaleEmotes(now: number): void {
    if (now - this.globalEmotesLoadedAt > FRESH_FOR.global) {
      this.globalEmotesLoadedAt = now;
      void emoteRegistry.loadGlobal(true);
      return;
    }
    if (this.emoteRetryDue(ALL_CHANNELS, emoteRegistry.globalNeedsRetry(), this.globalEmotesLoadedAt, now)) {
      void emoteRegistry.retryGlobal();
      return;
    }
    for (const view of Object.values(get().channels)) {
      const loadedAt = this.emoteLoadedAt.get(view.login);
      if (view.status !== "joined" || !view.roomId || loadedAt === undefined) continue;
      if (now - loadedAt >= FRESH_FOR.channel) {
        this.emoteLoadedAt.set(view.login, now);
        void emoteRegistry.loadChannel(view.login, view.roomId, true);
        return;
      }
      if (this.emoteRetryDue(view.login, emoteRegistry.channelNeedsRetry(view.login), loadedAt, now)) {
        void emoteRegistry.retryChannel(view.login);
        return;
      }
    }
  }

  /**
   * A list that failed to download (server down, timed out) is asked for again after 2 minutes, not an hour
   * (or 12 hours for the global lists) later. Only the failed source is asked, and each new failure doubles
   * the wait up to 30 minutes, so a server that stays down isn't hammered.
   */
  private emoteRetryDue(key: string, failed: boolean, loadedAt: number, now: number): boolean {
    if (!failed) {
      this.emoteRetries.delete(key);
      return false;
    }
    const last = this.emoteRetries.get(key) ?? { tries: 0, at: loadedAt };
    const gap = Math.min(EMOTE_RETRY_GAP_MS * 2 ** last.tries, EMOTE_RETRY_MAX_GAP_MS);
    if (now - Math.max(last.at, loadedAt) < gap) return false;
    this.emoteRetries.set(key, { tries: last.tries + 1, at: now });
    return true;
  }

  // ---------------------------------------------------------------- chat history & updates

  private async restoreHistory(channels: string[]): Promise<void> {
    await Promise.all(
      channels.map(async (channel) => {
        try {
          // Left and added again at once: its last lines may still be on their way to the log.
          await this.historyWriting.get(channel);
          const raw = await platform.loadChatHistory(channel);
          const history = sanitizeHistory(raw);
          if (!history.length) return;
          let unsavedLive = false;
          const onDisk = new WeakSet(history);
          this.patchChannel(channel, (view) => {
            // Lines already on screen (they arrived while the file was loading)
            // win over the copy from disk so a delete in that window is kept.
            const liveById = new Map<string, ChatMessage>();
            for (const message of view.messages) {
              if (!message.id.startsWith("hist-boundary:")) liveById.set(message.id, message);
            }
            const seen = new Set<string>();
            const merged: ChatMessage[] = [];
            for (const message of history) {
              this.rememberId(channel, message);
              const live = liveById.get(message.id);
              if (live && !live.pending) {
                merged.push(live);
                if (savedTheSame(live, message)) onDisk.add(live);
                else unsavedLive = true;
              } else {
                merged.push(message);
              }
              seen.add(message.id);
            }
            const liveOnly: ChatMessage[] = [];
            for (const message of view.messages) {
              if (message.id.startsWith("hist-boundary:") || seen.has(message.id)) continue;
              liveOnly.push(message);
              if (!message.pending) unsavedLive = true;
            }
            return { ...view, messages: this.capMessages([...merged, historyBoundary(channel), ...liveOnly]) };
          });
          this.historyOnDisk.set(channel, onDisk);
          if (unsavedLive) this.scheduleHistorySave(channel);
          const seeded = get().channels[channel]?.messages;
          if (seeded) this.noteUsers(channel, seeded);
        } catch {
          // Missing or unreadable history is fine — start empty.
        }
      }),
    );
  }

  /** Saved lines, then the history server's gap, then live chat. */
  private openChannel(name: string): void {
    if (!get().settings.rememberChatHistory) {
      this.read.join(name);
      return;
    }
    void this.joinAfterFill([name], this.restoreHistory([name]).then(() => this.fetchServerHistory([name])));
  }

  /** Adds what the history server caught, then joins. Twitch never replays a line said before the join, so none comes twice. */
  private async joinAfterFill(channels: string[], pending: Promise<ServerFill[]>): Promise<void> {
    try {
      this.applyServerHistory(await pending);
    } finally {
      for (const channel of channels) if (get().channels[channel]) this.read.join(channel);
    }
  }

  /**
   * The connection is back. Nothing has come in since the drop, so each channel's newest line is the last from before
   * it. A gap that isn't filled in yet keeps its earlier start.
   */
  private noteGaps(): void {
    this.flush();
    this.gapsFailed.clear();
    for (const { login, messages } of Object.values(get().channels)) {
      if (!this.gaps.has(login)) this.gaps.set(login, newestTwitchTime(messages) ?? this.twitchTime);
    }
  }

  private armGapFill(): void {
    if (this.gapTimer) clearTimeout(this.gapTimer);
    // Either way round: a clock that was put back leaves the last time in the future.
    const sinceLast = Math.abs(Date.now() - this.gapsAskedAt);
    this.gapTimer = setTimeout(() => void this.fillGaps(), Math.max(GAP_FILL_DELAY_MS, GAP_FILL_EVERY_MS - sinceLast));
  }

  /** Fills in what each channel missed while the connection was down. */
  private async fillGaps(): Promise<void> {
    this.gapTimer = null;
    // Down again, or not joined yet: the next rejoin comes back here.
    if (this.read.status !== "connected") return;
    const gaps = new Map([...this.gaps].filter(([channel]) => get().channels[channel]?.status === "joined"));
    if (!gaps.size) return;
    // Before asking: a drop from now on is a new gap.
    for (const channel of gaps.keys()) this.gaps.delete(channel);
    this.gapsAskedAt = Date.now();
    const fills = await this.fetchServerHistory([...gaps.keys()], gaps);
    for (const { channel, result } of fills) {
      if (result) this.gapsFailed.delete(channel);
      if (result || !get().channels[channel]) continue;
      // No answer: this part is asked for once more in a minute, and then only after the next drop.
      this.gaps.set(channel, gaps.get(channel) ?? 0);
      if (this.gapsFailed.has(channel)) {
        this.enqueue(systemMessage(channel, "Couldn't fill in what was said while ZooChattr was offline.", "warn"));
      } else {
        this.gapsFailed.add(channel);
        this.armGapFill();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, GAP_SETTLE_MS));
    // One channel at a time: after a long gap nine busy ones together would hold up the window for over a second.
    for (const fill of fills) {
      this.applyServerHistory([fill], gaps);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Asks for each channel's lines since the newest saved one (or since you cleared the chat): your own history server
   * (Settings → History server) when it has a read token and records the channel, else the public recent-messages
   * service when allowed. `gaps`: where to start instead, for chat missed in this session.
   */
  private async fetchServerHistory(channels: string[], gaps?: ReadonlyMap<string, number>): Promise<ServerFill[]> {
    const settings = get().settings;
    if (!settings.rememberChatHistory || !channels.length) return [];
    const server = activeHistoryServer(settings);
    const usePublic = settings.publicRecentMessages;
    const token: string | Error = server
      ? await platform.loadHistoryToken().then(
          (value) => value || new HistoryServerError("unauthorized", "No read token is saved on this computer."),
          (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
        )
      : "";
    // The built-in address without a token is the normal state for anyone but the logger's owner:
    // don't ask it and don't warn at every start (not even when the credential store can't be read).
    const ownProblem = token instanceof Error && settings.historyServer ? token : undefined;
    const askOwn = !!server && typeof token === "string";
    this.hasHistoryToken = askOwn;
    if (!askOwn && !usePublic) return ownProblem ? channels.map((channel) => ({ channel, result: null, source: "own", error: ownProblem })) : [];
    return Promise.all(
      channels.map(async (channel): Promise<ServerFill> => {
        const gap = gaps?.get(channel);
        const newest = newestTwitchTime(get().channels[channel]?.messages ?? []);
        const start = gap !== undefined ? gap - GAP_OVERLAP_MS : newest === undefined ? 0 : newest - OVERLAP_MS;
        const after = Math.max(start, settings.historyClearedAt) || undefined;
        let error: unknown = ownProblem;
        if (askOwn) {
          try {
            const result = await fetchServerLines({ server, token, channel, after });
            // Null: your logger doesn't record this channel, so the public service may.
            if (result) return { channel, result, source: "own" };
          } catch (err) {
            error = err;
          }
        }
        if (usePublic) {
          try {
            const result = await fetchServerLines({ server: PUBLIC_RECENT_MESSAGES, token: "", channel, after, maxPages: 1 });
            return { channel, result, source: "public", error };
          } catch (err) {
            // A public service that's down isn't worth a toast at every start.
            console.warn(`recent-messages: ${errorText(err)}`);
          }
        }
        return { channel, result: null, source: "own", error };
      }),
    );
  }

  /** One toast when your own history server couldn't fill in a channel. */
  private applyServerHistory(fills: ServerFill[], gaps?: ReadonlyMap<string, number>): void {
    let problem: unknown;
    for (const fill of fills) {
      if (fill.error !== undefined) problem ??= fill.error;
      if (fill.result) this.mergeServerLines(fill.channel, fill.result, fill.source, gaps?.get(fill.channel));
    }
    if (problem === undefined) return;
    const tokenProblem = problem instanceof HistoryServerError && problem.problem === "unauthorized";
    toast.warning("Couldn't fill in missed chat", {
      id: "history-problem",
      description: tokenProblem ? `${errorText(problem)} Check it in Settings → Account & history → History server.` : errorText(problem),
    });
  }

  private mergeServerLines(channel: string, result: FillResult, source: FillSource, gap?: number): void {
    // Checked again here: you can clear the chat while a fill is on its way.
    const { historyClearedAt } = get().settings;
    const lines = serverMessages(result.lines, this.session?.login);
    const incoming = lines.filter((message) => message.ts > historyClearedAt).map((message) => this.withHighlight(message));
    if (!incoming.length) return;
    // What is missing further back was cleared too, if some of these were. And nothing is missing once they reach the drop.
    const truncated = result.truncated && incoming.length === lines.length && (gap === undefined || incoming[0].ts > gap);
    // A line still in the 80ms paint queue counts as already here.
    this.flush();
    let changed = false;
    const confirmed: string[] = [];
    this.patchChannel(channel, (view) => {
      const note = (fresh: readonly ChatMessage[]) => fillNote(channel, fresh, truncated, source);
      const merged = mergeServerMessages(view.messages, incoming, channel, note, gap !== undefined);
      changed = merged.messages !== view.messages;
      for (const message of [...merged.echoed.values(), ...merged.added]) this.rememberId(channel, message);
      if (!changed) return view;
      let { readMarker, unread, mentions } = view;
      for (const [local, echo] of merged.echoed) {
        // Twitch did get it: nothing waits for its confirmation any more. A divider under it stays.
        confirmed.push(local.id);
        if (readMarker === local.id) readMarker = echo.id;
      }
      if (gap !== undefined && !this.onScreen(channel)) {
        const others = merged.added.filter((message) => !message.self);
        unread += others.length;
        mentions += others.filter((message) => message.mention).length;
      }
      return { ...view, messages: this.capMessages(merged.messages), readMarker, unread, mentions };
    });
    if (!changed) return;
    for (const id of confirmed) this.forgetPending(id);
    // Write them now, before live lines pile up behind them, rather than at the next 30s flush.
    this.historyUnsaved.delete(channel);
    void this.appendUnsaved(channel);
    const seeded = get().channels[channel]?.messages;
    if (seeded) this.noteUsers(channel, seeded);
  }

  private scheduleHistorySave(channel: string): void {
    if (!get().settings.rememberChatHistory) return;
    this.historyUnsaved.add(channel);
    this.armHistoryFlush();
  }

  private armHistoryFlush(): void {
    if (this.historyFlushTimer || !get().settings.rememberChatHistory) return;
    this.historyFlushTimer = setInterval(() => {
      void this.flushSavedHistory();
      if (this.trimDue()) void this.trimSavedHistory();
    }, HISTORY_FLUSH_MS);
  }

  /**
   * By the clock, not a second timer: a timer doesn't count the hours a PC sleeps. But a trim deletes what is old by
   * the PC clock, so under a wrong one it would delete everything: it waits until a live line shows the clock is right.
   */
  private trimDue(): boolean {
    const now = Date.now();
    if (!this.twitchTime || now - this.twitchTime > TRIM_CLOCK_MARGIN_MS) return false;
    // Either way round: a clock that was put back leaves the last trim in the future.
    return Math.abs(now - this.historyTrimmedAt) >= HISTORY_TRIM_MS;
  }

  private stopHistoryFlush(): void {
    if (!this.historyFlushTimer) return;
    clearInterval(this.historyFlushTimer);
    this.historyFlushTimer = null;
  }

  private async trimSavedHistory(): Promise<void> {
    this.historyTrimmedAt = Date.now();
    try {
      await platform.trimChatHistory();
    } catch (err) {
      // Nothing is lost; the next trim tries again.
      console.warn(`chat history trim: ${errorText(err)}`);
    }
  }

  private dropHistoryChannel(channel: string): void {
    this.saveSettled(channel, false);
    this.historyUnsaved.delete(channel);
    this.historyOnDisk.delete(channel);
  }

  private async appendUnsaved(channel: string, left?: LeftLines): Promise<void> {
    const previous = this.historyWriting.get(channel) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.appendUnsavedNow(channel, left));
    this.historyWriting.set(channel, run);
    try {
      await run;
    } finally {
      if (this.historyWriting.get(channel) === run) this.historyWriting.delete(channel);
    }
  }

  private async appendUnsavedNow(channel: string, left?: LeftLines): Promise<void> {
    const messages = left?.messages ?? get().channels[channel]?.messages;
    if (!messages || !get().settings.rememberChatHistory) return;
    let saved = left?.saved ?? this.historyOnDisk.get(channel);
    if (!saved) this.historyOnDisk.set(channel, (saved = new WeakSet()));
    const known = saved;
    const batch = messages.filter((message) => !message.pending && !isHistoryBoundary(message) && !known.has(message));
    if (!batch.length) return;
    try {
      await platform.appendChatHistory(channel, batch);
      for (const message of batch) known.add(message);
    } catch (err) {
      // Not tried again when you left the channel or turned history off, maybe while this write was running.
      if (left || !get().channels[channel] || !get().settings.rememberChatHistory) return;
      this.historyUnsaved.add(channel);
      this.saveFailed(channel, err);
      return;
    }
    this.saveSettled(channel, true);
  }

  /** The lines stay in memory and are tried again. Said only when that keeps failing: a virus scanner can hold a log for a moment. */
  private saveFailed(channel: string, err: unknown): void {
    const failures = (this.saveFailures.get(channel) ?? 0) + 1;
    this.saveFailures.set(channel, failures);
    if (failures < SAVE_FAILURES_SAID || this.saveWarned) return;
    this.saveWarned = true;
    toast.warning("Chat isn't being saved", {
      id: SAVE_TOAST,
      description: `${errorText(err)} ZooChattr keeps trying. Until it works, new chat is lost when you quit.`,
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
  }

  private forgetSaveFailures(): void {
    for (const channel of [...this.saveFailures.keys()]) this.saveSettled(channel, false);
  }

  /** Nothing of this channel waits for a save any more: it was `saved`, or its history is no longer wanted. */
  private saveSettled(channel: string, saved: boolean): void {
    if (!this.saveFailures.delete(channel) || this.saveFailures.size || !this.saveWarned) return;
    this.saveWarned = false;
    toast.dismiss(SAVE_TOAST);
    if (saved) toast.success("Chat is being saved again");
  }

  /** Append lines that are still only in memory. Quit, update, and shutdown call this too. */
  async flushSavedHistory(): Promise<void> {
    if (!get().settings.rememberChatHistory) return;
    // The 80ms paint queue is not on screen yet. Empty it before reading the view.
    this.flush();
    const channels = [...this.historyUnsaved];
    this.historyUnsaved.clear();
    await Promise.all(channels.map((channel) => this.appendUnsaved(channel)));
    // Also a write the timer started a moment ago: quitting now would cut it off.
    await this.historyWritesDone();
  }

  private async historyWritesDone(): Promise<void> {
    await Promise.allSettled([...this.historyWriting.values()]);
  }

  private async listenForExitFlush(): Promise<void> {
    if (!platform.isTauri || this.exitFlushListening) return;
    this.exitFlushListening = true;
    try {
      const { listen } = await import("@tauri-apps/api/event");
      await listen("flush-history", async () => {
        await this.saveBeforeExit();
        // A renewal has used up the saved refresh token: ending before the new one is saved would log you out.
        await this.refreshing?.catch(() => undefined);
        await platform.finishExit();
      });
    } catch {
      this.exitFlushListening = false;
    }
  }

  /** What is still only in memory: chat lines, and a count of spoken characters that waits for its save. */
  private async saveBeforeExit(): Promise<void> {
    await Promise.all([this.flushSavedHistory(), this.persistSettings()]);
  }

  private async forgetAllHistory(): Promise<void> {
    this.rememberClear();
    this.forgetSaveFailures();
    this.stopHistoryFlush();
    this.historyUnsaved.clear();
    this.historyOnDisk.clear();
    await this.wipeSavedHistory();
  }

  /** Deletes every saved log. Lines on their way to disk go first, or they would come back after the wipe. */
  private async wipeSavedHistory(): Promise<boolean> {
    await this.historyWritesDone();
    try {
      await platform.clearChatHistory();
      return true;
    } catch (err) {
      toast.error("Couldn't clear saved chat history", { description: errorText(err) });
      return false;
    }
  }

  private armUpdateChecks(enabled: boolean): void {
    if (this.updateCheckTimer) {
      clearInterval(this.updateCheckTimer);
      this.updateCheckTimer = null;
    }
    if (!enabled || inVerifyMode()) return;
    void this.checkForUpdateQuietly();
    this.updateCheckTimer = setInterval(() => void this.checkForUpdateQuietly(), UPDATE_CHECK_GAP_MS);
  }

  /** Background check — toast only when a newer portable build exists. */
  private async checkForUpdateQuietly(): Promise<void> {
    if (inVerifyMode() || !get().settings.autoCheckUpdates) return;
    const version = get().appInfo?.version;
    if (!version || version === "dev") return;
    try {
      const info = await fetchLatestRelease();
      if (!info || !isNewerVersion(info.version, version)) return;
      toast(`ZooChattr ${info.tag} is out`, {
        description: "Your channels stay in ZooChattr-data when you update.",
        duration: 20_000,
        action: {
          label: "Install",
          onClick: () => void installUpdate(info.downloadUrl),
        },
      });
    } catch {
      // Quiet on network blips — manual Check for updates still works in Settings.
    }
  }

  /**
   * Tray "Check for updates…": toast only. Does not open Settings, show the
   * main window, or start a download until the user clicks Install.
   */
  async checkForUpdateFromTray(): Promise<void> {
    const version = get().appInfo?.version;
    try {
      const info = await fetchLatestRelease();
      if (!info) {
        toast.error("Couldn't check for updates");
        return;
      }
      if (!version || version === "dev" || !isNewerVersion(info.version, version)) {
        toast("You're on the latest version");
        return;
      }
      toast(`ZooChattr ${info.tag} is out`, {
        description: "Your channels stay in ZooChattr-data when you update.",
        duration: 20_000,
        action: {
          label: "Install",
          onClick: () => void installUpdate(info.downloadUrl),
        },
      });
    } catch (err) {
      toast.error("Couldn't check for updates", { description: errorText(err) });
    }
  }

  // ---------------------------------------------------------------- badges & profiles

  badgeImage(channel: string, badge: Badge): BadgeImage | undefined {
    const key = `${badge.setId}/${badge.version}`;
    return this.channelBadges.get(channel)?.get(key) ?? this.globalBadges.get(key) ?? publicBadge(badge.setId);
  }

  /** What Twitch only gives out with a login. */
  private loadBadgesAndProfiles(): void {
    void this.loadGlobalBadges();
    void this.loadProfiles(get().settings.channels);
    for (const channel of Object.values(get().channels)) {
      if (channel.roomId) void this.loadChannelBadges(channel.login, channel.roomId);
    }
  }

  /** Twitch refused `session`. When the login was renewed meanwhile, that says nothing about the new one: ask again. */
  private helixRefused(session: Session, again: () => void): void {
    if (this.session && this.session.accessToken !== session.accessToken) again();
    else void this.recoverAuth();
  }

  private async loadGlobalBadges(): Promise<void> {
    const session = this.session;
    if (!session) return;
    try {
      this.globalBadges = await fetchGlobalBadges(session);
      set((s) => ({ badgeVersion: s.badgeVersion + 1 }));
    } catch (err) {
      if (err instanceof HelixUnauthorizedError) this.helixRefused(session, () => void this.loadGlobalBadges());
    }
  }

  private async loadChannelBadges(channel: string, roomId: string): Promise<void> {
    const session = this.session;
    if (!session) return;
    try {
      this.channelBadges.set(channel, await fetchChannelBadges(session, roomId));
      set((s) => ({ badgeVersion: s.badgeVersion + 1 }));
    } catch (err) {
      if (err instanceof HelixUnauthorizedError) this.helixRefused(session, () => void this.loadChannelBadges(channel, roomId));
    }
  }

  private async loadProfiles(logins: string[]): Promise<void> {
    const session = this.session;
    if (!session || !logins.length) return;
    try {
      const users = await fetchUsers(session, logins);
      for (const user of users) {
        this.patchChannel(user.login, (c) => ({ ...c, displayName: user.displayName, avatarUrl: user.avatarUrl }));
      }
      const found = new Set(users.map((u) => u.login));
      for (const login of logins) {
        if (!found.has(login)) {
          this.patchChannel(login, (c) => ({ ...c, status: "error", error: `Twitch has no channel called #${login}.` }));
        }
      }
    } catch (err) {
      if (err instanceof HelixUnauthorizedError) this.helixRefused(session, () => void this.loadProfiles(logins));
    }
  }

  // ---------------------------------------------------------------- follows and live dots

  /** Starts (logged in) or stops (logged out) the follow list and live-dot checks. Called on every login change. */
  private armFollows(): void {
    if (this.liveTimer) clearInterval(this.liveTimer);
    if (this.livePollSoon) clearTimeout(this.livePollSoon);
    this.liveTimer = null;
    this.livePollSoon = null;
    this.followsFetchedAt = 0;
    // Answers to requests started before this login change are dropped (a token refresh doesn't count).
    this.followsGeneration++;
    const userId = this.session && !this.settingsUiOnly ? this.session.userId : null;
    if (!userId) {
      this.followsUser = null;
      set({ follows: {}, followsState: "off", live: null });
      return;
    }
    // Another account: don't show the previous one's follows or dots while the new ones load.
    if (this.followsUser !== userId) set({ follows: {}, live: null });
    this.followsUser = userId;
    set({ followsState: "loading" });
    void this.refreshFollows();
    this.liveTimer = setInterval(() => {
      // Nobody sees the dots. The login is still renewed in time: once it runs out, the chat has to reconnect.
      if (document.hidden || !this.windowSeen) void this.pollSession();
      else if (Date.now() - this.followsFetchedAt > FOLLOWS_REFRESH_MS) void this.refreshFollows();
      else void this.pollLive();
    }, LIVE_POLL_MS);
  }

  /** Back from the tray or a minimised window: catch up on what went stale while hidden. */
  private onVisible(): void {
    if (!this.session || !this.liveTimer) return;
    if (Date.now() - this.followsFetchedAt > FOLLOWS_REFRESH_MS) void this.refreshFollows();
    else if (Date.now() - this.liveCheckedAt > LIVE_POLL_MS) void this.pollLive();
  }

  /**
   * Twitch said 401 to a follows or live check. Refresh the token quietly (chat stays connected); only when that
   * fails does the usual recovery (log out) run. At most once per 10 minutes so a persistent 401 can't loop.
   */
  private async onHelixPollUnauthorized(): Promise<void> {
    if (Date.now() - this.pollAuthRetryAt < 10 * 60_000) return;
    this.pollAuthRetryAt = Date.now();
    let next: Session | null | undefined;
    try {
      next = await this.refreshOnce();
    } catch {
      next = undefined;
    }
    // Null without a session: you logged out meanwhile, and that has reconnected the chat already.
    if (next === null && this.session) await this.recoverAuth();
  }

  /** A channel was just added: show its live dot without waiting a whole poll. */
  private queueLivePoll(): void {
    if (this.livePollSoon) clearTimeout(this.livePollSoon);
    this.livePollSoon = setTimeout(() => {
      this.livePollSoon = null;
      void this.pollLive();
    }, 1_500);
  }

  /** The picker's Retry after the follow list couldn't be fetched. Same fetch as the timer's. */
  retryFollows(): void {
    if (!this.session || !this.liveTimer) return;
    if (get().followsState !== "ok") set({ followsState: "loading" });
    void this.refreshFollows();
  }

  private async refreshFollows(): Promise<void> {
    const generation = this.followsGeneration;
    // A token that's about to expire is refreshed first, so the check itself doesn't hit a 401.
    const session = await this.pollSession();
    if (generation !== this.followsGeneration) return;
    if (!session) {
      if (get().followsState === "loading") set({ followsState: "error" });
      return;
    }
    // Logged in before ZooChattr asked for this permission: the picker offers a fresh login instead.
    if (!hasFollowsScope(session.scopes)) {
      this.followsFetchedAt = Date.now();
      set({ follows: {}, followsState: "needs-login" });
      await this.pollLive();
      return;
    }
    let unauthorized = false;
    try {
      const list = await fetchFollowedChannels(session);
      if (generation !== this.followsGeneration) return;
      // Stamped only on success: a failed fetch (offline, timeout) is tried again on the next poll, not in 15 minutes.
      this.followsFetchedAt = Date.now();
      const before = get().follows;
      const follows: Record<string, FollowView> = {};
      for (const f of list) {
        follows[f.login] = { displayName: f.displayName, followedAt: f.followedAt, avatarUrl: before[f.login]?.avatarUrl };
      }
      set({ follows, followsState: "ok" });
      // Pictures for every follow (kept across refreshes), so one you Leave keeps its picture in the picker.
      const missing = list.map((f) => f.login).filter((login) => !follows[login].avatarUrl);
      if (missing.length) void this.loadFollowPictures(session, missing, generation);
    } catch (err) {
      unauthorized = err instanceof HelixUnauthorizedError;
      // Failed (offline, timeout, 401): try the follow list again in 5 minutes; live dots keep updating meanwhile.
      if (generation === this.followsGeneration) {
        this.followsFetchedAt = Date.now() - FOLLOWS_REFRESH_MS + 5 * 60_000;
        // A list fetched earlier stays up; only a first fetch that failed shows the error (with Retry).
        if (get().followsState !== "ok") set({ followsState: "error" });
      }
    }
    // A 401 to a request made before a logout or login switch says nothing about the current login.
    if (unauthorized && generation === this.followsGeneration && this.session) await this.onHelixPollUnauthorized();
    await this.pollLive();
  }

  /** The login for a background check: refreshed when close to expiry, but a check never logs out a login that can't refresh. */
  private async pollSession(): Promise<Session | null> {
    if (!this.session) return null;
    if (!this.session.refreshToken) return this.session;
    return this.freshSession();
  }

  private async loadFollowPictures(session: Session, logins: string[], generation: number): Promise<void> {
    try {
      const users = await fetchUsers(session, logins);
      if (generation !== this.followsGeneration) return;
      set((s) => {
        const follows = { ...s.follows };
        for (const user of users) {
          if (follows[user.login]) follows[user.login] = { ...follows[user.login], avatarUrl: user.avatarUrl };
        }
        return { follows };
      });
    } catch {
      // Letter avatars stay; the next follow refresh tries again.
    }
  }

  /** Viewer counts for every channel in the picker. Skipped while the window is hidden (tray or minimised). */
  private async pollLive(): Promise<void> {
    if (!this.session || document.hidden || !this.windowSeen) return;
    const generation = this.followsGeneration;
    const session = await this.pollSession();
    if (!session || generation !== this.followsGeneration) return;
    const logins = [...new Set([...get().settings.channels, ...Object.keys(get().follows)])];
    this.liveCheckedAt = Date.now();
    if (!logins.length) {
      if (!sameLive(get().live, {})) set({ live: {} });
      return;
    }
    try {
      const live = await fetchLiveStreams(session, logins);
      if (generation !== this.followsGeneration) return;
      if (!sameLive(get().live, live)) set({ live });
    } catch (err) {
      if (err instanceof HelixUnauthorizedError && generation === this.followsGeneration && this.session) {
        await this.onHelixPollUnauthorized();
      }
    }
  }
}

export const chat = new ChatController();

declare global {
  interface Window {
    /** Read-only counters for soak tests; never exposes tokens. */
    __zoochattrStats?: () => Record<string, unknown>;
  }
}

if (typeof window !== "undefined") {
  window.__zoochattrStats = () => {
    const s = get();
    return {
      read: s.read.status,
      readDetail: s.read.detail,
      auth: s.auth.status,
      channels: Object.values(s.channels).map((c) => ({
        login: c.login,
        status: c.status,
        messages: c.messages.length,
        unread: c.unread,
        emotes: emoteRegistry.channelEmotes(c.login).length,
      })),
      received: chat.received,
      mentionChimes: mentionChimesPlayed(),
      rows: document.querySelectorAll(".chat-row").length,
      emoteImages: document.querySelectorAll("img.chat-emote").length,
    };
  };
}
