import type { Fragment } from "@/lib/chat/tokenize";
import type { TtsOutcome } from "@/lib/platform";
import type { ChatMessage } from "@/lib/twitch/types";
import type { TtsPlayer } from "./audio";
import { keyAdvice } from "./apiKey";
import { resolveChatterVoice, type ChatterVoice } from "./chatterVoices";
import { formatForTts, SAME_SPEAKER_WINDOW_MS, speakerKey, type PreviousSpeaker } from "./cleaner";
import { TtsQueue, type TtsUtterance } from "./queue";
import type { TtsSettings } from "./settings";
import { formatCharacters } from "./usage";
import { VoicePool } from "./voices";

export interface TtsEngineDeps {
  settings(): TtsSettings;
  own(): { login?: string; userId?: string };
  fragments(message: ChatMessage): readonly Fragment[];
  speak(text: string, voice: string, rate: number): Promise<TtsOutcome>;
  player: TtsPlayer;
  /** Stores a changed chatter voice list (a learned user id, or a rename). */
  saveChatterVoices(list: ChatterVoice[]): void;
  /** Turns TTS off after a key problem, or at the month's limit. */
  pause(): void;
  notify(text: string, kind: "error" | "warning"): void;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

const ERROR_TOAST_GAP_MS = 30_000;

/** Seconds to wait after a 429: Retry-After or 5, clamped to 1..30. */
export function backoffSeconds(retryAfter: number | null | undefined): number {
  return Math.min(30, Math.max(1, retryAfter && retryAfter > 0 ? retryAfter : 5));
}

/**
 * Live text to speech (`specs/tts-chirp3hd.md` T2-T5, T9 in Curlytail). Only lines handed to
 * {@link onLive} are read: the chat controller calls it for live IRC lines, never for history.
 */
export class TtsEngine {
  readonly pool: VoicePool;
  private readonly queue = new TtsQueue();
  private busy = false;
  private generation = 0;
  /** The line being fetched or spoken. */
  private playing: TtsUtterance | null = null;
  private previous: PreviousSpeaker | null = null;
  private lastErrorToastAt = Number.NEGATIVE_INFINITY;
  private reservedKey = "";

  constructor(private readonly deps: TtsEngineDeps, random: () => number = Math.random) {
    this.pool = new VoicePool(random);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** New live lines from IRC. */
  onLive(batch: readonly ChatMessage[]): void {
    const settings = this.deps.settings();
    // Google bills a line that is played at volume 0 like any other, so nothing is sent then, nor kept for later.
    if (!settings.enabled || settings.volume === 0 || settings.channels.length === 0) return;
    this.syncReserved(settings.chatterVoices);
    const channels = new Set(settings.channels);
    let chosen = settings.chatterVoices;
    let changed = false;
    for (const message of batch) {
      if (!channels.has(message.channel)) continue;
      if (message.kind !== "chat" && message.kind !== "action") continue;
      const key = speakerKey(message);
      const text = formatForTts(message, this.deps.fragments(message), { ...settings, sameSpeakerWindowMs: SAME_SPEAKER_WINDOW_MS }, this.deps.own(), this.previous, this.now());
      if (text === null) continue;
      this.previous = { key, at: this.now() };

      const match = message.login ? resolveChatterVoice(chosen, message.login, message.userId) : { choice: null, updated: null };
      if (match.updated) {
        chosen = match.updated;
        changed = true;
      }
      let voice: string;
      if (match.choice) {
        voice = match.choice.voice;
        this.pool.chosenVoiceSpoke(voice);
        this.pool.release(key);
      } else if (settings.voiceMode === "single") {
        voice = settings.voice;
      } else {
        voice = this.pool.voiceFor(key);
      }
      const utterance: TtsUtterance = { id: message.id, login: message.login, channel: message.channel, speakerKey: key, text, voice };
      this.queue.enqueue(utterance, settings.queueMode);
    }
    if (changed) this.deps.saveChatterVoices(chosen);
    void this.pump();
  }

  /** Settings changed: stop what is no longer wanted. */
  onSettings(settings: TtsSettings): void {
    this.syncReserved(settings.chatterVoices);
    if (!settings.enabled || settings.volume === 0) {
      this.stop();
      return;
    }
    const channels = new Set(settings.channels);
    for (const channel of new Set([this.playing?.channel ?? "", ...this.queue.channels()])) {
      if (channel && !channels.has(channel)) this.clearChannel(channel);
    }
  }

  /** Stops playback and drops every waiting line. */
  stop(): void {
    this.generation++;
    this.queue.clear();
    this.deps.player.stop();
    this.playing = null;
  }

  /** Drops one channel's waiting lines and stops it if it is speaking. */
  clearChannel(channel: string): void {
    this.removeLines((line) => line.channel === channel);
  }

  /** Drops the waiting lines that match. If the line being fetched or spoken does, it stops and the next one follows. */
  removeLines(match: (line: TtsUtterance) => boolean): void {
    let removed = this.queue.remove(match);
    if (this.playing && match(this.playing)) {
      this.generation++;
      this.deps.player.stop();
      this.playing = null;
      removed = true;
    }
    // The writer's name may have gone with the line, so their next one says it again.
    if (removed) this.previous = null;
  }

  /** Forget every chatter's automatic voice (new shuffle). */
  resetVoices(): void {
    this.pool.reset();
  }

  get pending(): number {
    return this.queue.size;
  }

  private syncReserved(list: readonly ChatterVoice[]): void {
    const voices = [...new Set(list.map((c) => c.voice))].sort();
    const key = voices.join(",");
    if (key === this.reservedKey) return;
    this.reservedKey = key;
    this.pool.setReserved(voices);
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const item = this.queue.poll();
        if (!item) return;
        const generation = this.generation;
        this.playing = item;
        const settings = this.deps.settings();
        let outcome: TtsOutcome;
        try {
          outcome = await this.deps.speak(item.text, item.voice, settings.rate);
        } catch (err) {
          outcome = { kind: "error", status: null, detail: err instanceof Error ? err.message : String(err) };
        }
        if (generation !== this.generation) continue;
        if (outcome.kind === "ok") {
          await this.deps.player.play(outcome.audio, this.deps.settings().volume);
        } else if (!this.handleFailure(outcome)) {
          return;
        }
        if (generation === this.generation) this.playing = null;
        // A 429 waits here; lines keep queueing (bounded) meanwhile.
        if (outcome.kind === "rateLimited") await this.sleep(backoffSeconds(outcome.retryAfter) * 1000);
      }
    } finally {
      this.busy = false;
      this.playing = null;
    }
  }

  /** False when TTS was paused (stop the loop). */
  private handleFailure(outcome: Exclude<TtsOutcome, { kind: "ok" }>): boolean {
    switch (outcome.kind) {
      case "noKey":
        this.pauseWith("No Google Cloud API key is saved. Add one in Settings → Text to speech. TTS paused.");
        return false;
      case "unauthorized": {
        const advice = keyAdvice(outcome.status, outcome.reason, outcome.detail);
        const status = outcome.status > 0 ? ` (${outcome.status})` : "";
        this.pauseWith(advice ? `${advice} TTS paused.` : `API key rejected${status}: ${outcome.detail}. TTS paused.`);
        return false;
      }
      case "error": {
        const advice = keyAdvice(outcome.status, outcome.reason, outcome.detail);
        if (advice) {
          this.pauseWith(`${advice} TTS paused.`);
          return false;
        }
        const text = outcome.status ? `TTS error (HTTP ${outcome.status}): ${outcome.detail}` : "TTS network error.";
        this.toastThrottled(text);
        return true;
      }
      case "rateLimited":
        this.toastThrottled("Google is rate limiting text to speech. Waiting a moment.");
        return true;
      case "limitReached":
        this.pauseWith(
          `This month's limit of ${formatCharacters(outcome.limit)} characters is reached, so nothing more is sent to Google or billed. ` +
            "You can change the limit in Settings → Text to speech. TTS paused.",
        );
        return false;
    }
  }

  private pauseWith(text: string): void {
    this.stop();
    this.deps.pause();
    this.deps.notify(text, "error");
  }

  private toastThrottled(text: string): void {
    const now = this.now();
    if (now - this.lastErrorToastAt < ERROR_TOAST_GAP_MS) return;
    this.lastErrorToastAt = now;
    this.deps.notify(text, "warning");
  }
}
