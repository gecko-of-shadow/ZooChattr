import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { chat } from "@/lib/chat/controller";
import { isTauri, ttsKeyClear, ttsKeySaved, type TtsOutcome } from "@/lib/platform";
import { AudioElementPlayer } from "@/lib/tts/audio";
import {
  BAD_CHARACTER_MESSAGE,
  GEMINI_KEY_MESSAGE,
  cleanKey,
  hasOnlyKeyCharacters,
  keyAdvice,
  keyKind,
  keyShape,
} from "@/lib/tts/apiKey";
import {
  PASTE_STATUS_LABEL,
  copyText,
  parsePaste,
  removeChatterVoice,
  upsertChatterVoice,
  type PastePreview,
} from "@/lib/tts/chatterVoices";
import { TTS_MAX_CHARS_MAX, TTS_MAX_CHARS_MIN, TTS_RATE_MAX, TTS_RATE_MIN, type TtsSettings } from "@/lib/tts/settings";
import { formatCharacters, parseMonthlyLimit, usageMonth } from "@/lib/tts/usage";
import { CHIRP_VOICES, DEFAULT_VOICE, VoicePool } from "@/lib/tts/voices";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";

export const TTS_SECTION = "Text to speech";

/** One shared player for the Settings samples, so two samples never talk over each other. */
const samplePlayer = new AudioElementPlayer();

function updateTts(patch: Partial<TtsSettings> | ((tts: TtsSettings) => Partial<TtsSettings>)): void {
  chat.updateSettings((s) => ({ tts: { ...s.tts, ...(typeof patch === "function" ? patch(s.tts) : patch) } }));
}

const SELECT_CLASS =
  "h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

function VoiceSelect({ value, onChange, label, id }: { value: string; onChange: (voice: string) => void; label: string; id?: string }) {
  return (
    <select id={id} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={SELECT_CLASS}>
      {CHIRP_VOICES.map((voice) => (
        <option key={voice} value={voice}>
          {voice}
        </option>
      ))}
    </select>
  );
}

function TtsToggle({ id, label, hint, setting }: { id: string; label: string; hint?: string; setting: keyof TtsSettings }) {
  const value = useChat((s) => s.settings.tts[setting]) as boolean;
  return (
    <div className="flex items-center justify-between gap-4">
      <Label htmlFor={id} className="flex flex-col items-start gap-0.5">
        <span className="text-sm">{label}</span>
        {hint ? <span className="text-xs font-normal text-muted-foreground">{hint}</span> : null}
      </Label>
      <Switch id={id} checked={value} onCheckedChange={(checked) => updateTts({ [setting]: checked })} />
    </div>
  );
}

/** Text for a failed key check, a voice test, or a sample. Never holds the key. */
export function describeTtsFailure(outcome: Exclude<TtsOutcome, { kind: "ok" }>, action: "check" | "test"): string {
  const failed = action === "check" ? "Key check failed" : "Voice test failed";
  switch (outcome.kind) {
    case "noKey":
      return "No key is saved yet.";
    case "rateLimited":
      return "Google is rate limiting text to speech. Try again in a few seconds.";
    case "unauthorized": {
      const advice = keyAdvice(outcome.status, outcome.reason, outcome.detail);
      if (advice) return advice;
      return outcome.status > 0 ? `API key rejected (${outcome.status}): ${outcome.detail}` : outcome.detail;
    }
    case "error": {
      const advice = keyAdvice(outcome.status, outcome.reason, outcome.detail);
      if (advice) return advice;
      return outcome.status ? `${failed} (HTTP ${outcome.status}): ${outcome.detail}` : "Could not reach Google Cloud Text-to-Speech.";
    }
    case "limitReached": {
      const next = action === "check" ? "The key isn’t saved. Raise the monthly limit, then paste it again." : "Raise the monthly limit to go on.";
      return `This month’s limit of ${formatCharacters(outcome.limit)} characters is reached, so nothing was sent to Google. ${next}`;
    }
  }
}

type Status = { error: boolean; text: string } | null;

/** Plays `text` in `voice` with the saved key. */
async function playSample(text: string, voice: string, setStatus: (status: Status) => void): Promise<void> {
  const { rate, volume } = useChat.getState().settings.tts;
  if (volume === 0) return setStatus({ error: true, text: "The volume is at 0%, so nothing was sent to Google. Turn it up to hear the voice." });
  const outcome = await chat.speak(text, voice, rate);
  if (outcome.kind === "ok") {
    setStatus(null);
    await samplePlayer.play(outcome.audio, volume);
  } else {
    setStatus({ error: true, text: describeTtsFailure(outcome, "test") });
  }
}

function KeyRow({ hasKey, setHasKey }: { hasKey: boolean; setHasKey: (value: boolean) => void }) {
  const tokenStore = useChat((s) => s.appInfo?.tokenStore ?? "the credential store");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const save = async () => {
    const key = cleanKey(typed);
    // The box empties at once, so a second paste never joins the old text.
    setTyped("");
    if (!key) return;
    if (!hasOnlyKeyCharacters(key)) return setStatus({ error: true, text: BAD_CHARACTER_MESSAGE });
    if (keyKind(key) === "gemini") return setStatus({ error: true, text: GEMINI_KEY_MESSAGE });
    const shape = keyShape(key);
    setBusy(true);
    setStatus({ error: false, text: `Checking the key (${shape})…` });
    try {
      const outcome = await chat.checkTtsKey(key);
      if (outcome.kind === "ok") {
        setHasKey(true);
        setStatus({ error: false, text: "Key saved. You should hear “ZooChattr voice ready”." });
        await samplePlayer.play(outcome.audio, useChat.getState().settings.tts.volume);
      } else {
        const keySent = outcome.kind === "limitReached" ? "" : ` (Key sent: ${shape}.)`;
        setStatus({ error: true, text: `${describeTtsFailure(outcome, "check")}${keySent}` });
      }
    } catch (err) {
      setStatus({ error: true, text: `Couldn't save the key: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await ttsKeyClear();
      setHasKey(false);
      updateTts({ enabled: false });
      setStatus({ error: false, text: "Key removed. Text to speech is off." });
    } catch (err) {
      setStatus({ error: true, text: `Couldn't remove the key: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Label htmlFor="pref-tts-key" className="flex flex-col items-start gap-0.5">
        <span className="text-sm">Google Cloud API key</span>
        <span className="text-xs font-normal text-muted-foreground">
          Chirp 3 HD voices from Google Cloud Text-to-Speech. Make a key (starts with AIza) in Google Cloud Console &gt; APIs &amp;
          Services &gt; Credentials, restricted to Cloud Text-to-Speech API. Google bills the key’s project.
        </span>
      </Label>
      <div className="flex gap-2">
        <Input
          id="pref-tts-key"
          type="password"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder={hasKey ? "Saved. Paste a new key to replace it" : "AIza…"}
          aria-label="Google Cloud API key"
          className="font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
          disabled={!isTauri}
        />
        <Button type="submit" variant="outline" disabled={busy || !typed.trim()} data-testid="tts-key-save">
          Save
        </Button>
        {hasKey ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void remove()} data-testid="tts-key-remove">
            Remove
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {!isTauri
          ? "Text to speech needs the desktop app."
          : hasKey
            ? `Key saved in ${tokenStore}.`
            : `The key is kept in ${tokenStore}, never in settings or backups. Saving plays a short test clip.`}
      </p>
      {status ? (
        <p role="status" className={cn("text-xs", status.error ? "text-danger-text" : "text-muted-foreground")} data-testid="tts-key-status">
          {status.text}
        </p>
      ) : null}
    </form>
  );
}

function NumberRow({
  id,
  label,
  value,
  min,
  max,
  step,
  suffix,
  onCommit,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onCommit: (value: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <Label htmlFor={id} className="text-sm font-normal">
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onCommit(Number(event.target.value))}
          className="w-36 accent-[var(--primary)]"
        />
        <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">
          {suffix === "%" ? `${Math.round(value * 100)}%` : `${value.toFixed(2)}×`}
        </span>
      </div>
    </div>
  );
}

function VoiceRows({ hasKey }: { hasKey: boolean }) {
  const tts = useChat((s) => s.settings.tts);
  const [status, setStatus] = useState<Status>(null);
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    try {
      await playSample(`This is ${tts.voice}, reading your chat.`, tts.voice, setStatus);
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="text-sm">Voices</span>
        <div className="flex rounded-lg border bg-muted/60 p-0.5" role="radiogroup" aria-label="Voices">
          {(
            [
              { value: "unique", label: "One per chatter" },
              { value: "single", label: "Same for everyone" },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={tts.voiceMode === option.value}
              onClick={() => updateTts({ voiceMode: option.value })}
              className={cn(
                "h-6.5 rounded-md px-2.5 text-xs font-medium",
                tts.voiceMode === option.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {tts.voiceMode === "unique"
          ? "Each new chatter gets one of the 30 voices no one else has, until all 30 are in use. Chosen voices below always win."
          : "Every chatter uses the voice below, except chatters with a chosen voice."}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Label htmlFor="pref-tts-voice" className="text-sm font-normal">
          {tts.voiceMode === "single" ? "Voice" : "Voice for tests"}
        </Label>
        <div className="flex items-center gap-2">
          <VoiceSelect id="pref-tts-voice" label="Voice" value={tts.voice} onChange={(voice) => updateTts({ voice })} />
          <Button type="button" variant="outline" size="sm" disabled={!hasKey || testing} onClick={() => void test()} data-testid="tts-test">
            <Play className="size-3.5" /> Test voice
          </Button>
        </div>
      </div>
      <NumberRow id="pref-tts-rate" label="Speed" value={tts.rate} min={TTS_RATE_MIN} max={TTS_RATE_MAX} step={0.05} onCommit={(rate) => updateTts({ rate })} />
      <NumberRow id="pref-tts-volume" label="Volume" value={tts.volume} min={0} max={1} step={0.05} suffix="%" onCommit={(volume) => updateTts({ volume })} />
      {status ? <p className={cn("text-xs", status.error ? "text-danger-text" : "text-muted-foreground")}>{status.text}</p> : null}
    </div>
  );
}

function FilterRows() {
  const maxChars = useChat((s) => s.settings.tts.maxChars);
  const queueMode = useChat((s) => s.settings.tts.queueMode);
  const ignored = useChat((s) => s.settings.tts.ignoredUsers);
  const [draft, setDraft] = useState(String(maxChars));
  const [ignoredDraft, setIgnoredDraft] = useState(ignored.join("\n"));
  useEffect(() => setDraft(String(maxChars)), [maxChars]);
  useEffect(() => setIgnoredDraft(ignored.join("\n")), [ignored]);
  const commitMax = () => {
    const n = Math.round(Number(draft));
    const next = Number.isFinite(n) ? Math.min(TTS_MAX_CHARS_MAX, Math.max(TTS_MAX_CHARS_MIN, n)) : maxChars;
    setDraft(String(next));
    if (next !== maxChars) updateTts({ maxChars: next });
  };
  const commitIgnored = () => {
    const list = [...new Set(ignoredDraft.split(/[\n,\s]+/).map((w) => w.trim().replace(/^@/, "").toLowerCase()).filter(Boolean))];
    if (list.join("\n") !== ignored.join("\n")) updateTts({ ignoredUsers: list });
    else setIgnoredDraft(list.join("\n"));
  };
  return (
    <div className="space-y-3">
      <TtsToggle id="pref-tts-name" label="Say the chatter’s name" hint="“kiridane says hello”. Not repeated when the same chatter goes on within 15 seconds." setting="sayUsername" />
      <TtsToggle id="pref-tts-emotes" label="Skip emotes" hint="Off: emote names are read out too." setting="skipEmotes" />
      <TtsToggle id="pref-tts-links" label="Skip links" setting="skipLinks" />
      <TtsToggle id="pref-tts-commands" label="Skip !commands" setting="skipCommands" />
      <TtsToggle id="pref-tts-own" label="Skip my own messages" setting="skipOwn" />
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="pref-tts-max" className="text-sm font-normal">
          Longest message
        </Label>
        <div className="flex items-center gap-1.5">
          <Input
            id="pref-tts-max"
            type="number"
            min={TTS_MAX_CHARS_MIN}
            max={TTS_MAX_CHARS_MAX}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitMax}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitMax();
              }
            }}
            className="h-7 w-16 text-xs tabular-nums"
          />
          <span className="text-xs text-muted-foreground">characters</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="text-sm">When chat is busy</span>
        <div className="flex rounded-lg border bg-muted/60 p-0.5" role="radiogroup" aria-label="When chat is busy">
          {(
            [
              { value: "queue", label: "Queue (up to 8)" },
              { value: "latest", label: "Newest only" },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={queueMode === option.value}
              onClick={() => updateTts({ queueMode: option.value })}
              className={cn(
                "h-6.5 rounded-md px-2.5 text-xs font-medium",
                queueMode === option.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-tts-ignored" className="flex flex-col items-start gap-0.5">
          <span className="text-sm">Never read</span>
          <span className="text-xs font-normal text-muted-foreground">Chatter names, one per line. Bots are listed to start with.</span>
        </Label>
        <textarea
          id="pref-tts-ignored"
          value={ignoredDraft}
          onChange={(event) => setIgnoredDraft(event.target.value)}
          onBlur={commitIgnored}
          rows={3}
          spellCheck={false}
          className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
    </div>
  );
}

function ChatterVoiceRows({ hasKey }: { hasKey: boolean }) {
  const list = useChat((s) => s.settings.tts.chatterVoices);
  const sorted = useMemo(() => [...list].sort((a, b) => a.login.localeCompare(b.login)), [list]);
  const [name, setName] = useState("");
  const [voice, setVoice] = useState<string>(DEFAULT_VOICE);
  const [status, setStatus] = useState<Status>(null);
  const [paste, setPaste] = useState("");
  const [preview, setPreview] = useState<PastePreview | null>(null);
  const previewBase = useRef("");
  const listKey = list.map((c) => `${c.login}:${c.voice}`).join(",");
  // A change of a name or a voice drops the preview; a learned user id does not.
  useEffect(() => {
    if (preview && previewBase.current !== listKey) setPreview(null);
  }, [listKey, preview]);

  const add = () => {
    const next = upsertChatterVoice(list, name, voice);
    if (next.length === list.length && next.every((c, i) => c === list[i])) {
      setStatus({ error: true, text: "That isn't a Twitch name (4 to 25 letters, digits or _)." });
      return;
    }
    updateTts({ chatterVoices: next });
    setStatus({ error: false, text: `${name.trim().replace(/^@/, "").toLowerCase()} speaks with ${voice}.` });
    setName("");
  };

  const sample = (v: string) => void playSample(`Hi, I'm ${v}.`, v, setStatus);

  const unchosen = CHIRP_VOICES.length - new Set(list.map((c) => c.voice)).size;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Give a chatter a voice of their own. It wins over the automatic voices, and follows the chatter if they rename.
        {unchosen < VoicePool.MIN_AUTOMATIC_VOICES
          ? ` Only ${unchosen} voice${unchosen === 1 ? " is" : "s are"} left for everyone else, so other chatters also borrow the voices of listed chatters who haven’t spoken lately.`
          : null}
      </p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="chatter name"
          aria-label="Chatter name"
          className="h-8 w-40 text-xs"
          autoComplete="off"
          spellCheck={false}
        />
        <VoiceSelect label="Voice for this chatter" value={voice} onChange={setVoice} />
        <Button type="button" variant="ghost" size="icon-sm" disabled={!hasKey} onClick={() => sample(voice)} aria-label={`Play ${voice}`} title="Play a sample">
          <Play className="size-3.5" />
        </Button>
        <Button type="submit" variant="outline" size="sm" disabled={!name.trim()} data-testid="tts-chatter-add">
          Save
        </Button>
      </form>
      {sorted.length ? (
        <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border" data-testid="tts-chatter-list">
          {sorted.map((c) => (
            <li key={c.login} className="flex flex-wrap items-center gap-2 px-2 py-1">
              <span className="min-w-0 flex-1 basis-45 truncate font-mono text-xs">{c.login}</span>
              <VoiceSelect
                label={`Voice for ${c.login}`}
                value={c.voice}
                onChange={(v) => updateTts((t) => ({ chatterVoices: upsertChatterVoice(t.chatterVoices, c.login, v, c.userId) }))}
              />
              <Button type="button" variant="ghost" size="icon-xs" disabled={!hasKey} onClick={() => sample(c.voice)} aria-label={`Play ${c.voice}`}>
                <Play className="size-3" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => updateTts((t) => ({ chatterVoices: removeChatterVoice(t.chatterVoices, c.login, c.userId) }))}
                aria-label={`Remove ${c.login}`}
              >
                <Trash2 className="size-3" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {status ? <p className={cn("text-xs", status.error ? "text-danger-text" : "text-muted-foreground")}>{status.text}</p> : null}

      <div className="space-y-1.5">
        <Label htmlFor="pref-tts-paste" className="flex flex-col items-start gap-0.5">
          <span className="text-sm">Paste a list</span>
          <span className="text-xs font-normal text-muted-foreground">
            One chatter per line, or split by commas. A name alone gets a free voice; “name Voice”, “name: Voice” or “name = Voice” picks one.
          </span>
        </Label>
        <textarea
          id="pref-tts-paste"
          value={paste}
          onChange={(event) => {
            setPaste(event.target.value);
            setPreview(null);
          }}
          rows={4}
          spellCheck={false}
          placeholder={"kiridane Aoede\nsomeone, another_one"}
          className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!paste.trim()}
            onClick={() => {
              previewBase.current = listKey;
              setPreview(parsePaste(paste, list));
            }}
            data-testid="tts-paste-preview"
          >
            Preview
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!list.length}
            onClick={() => {
              void navigator.clipboard.writeText(copyText(list)).then(
                () => toast.success("Chatter voices copied"),
                () => toast.error("Couldn't copy the list"),
              );
            }}
          >
            <Copy className="size-3.5" /> Copy list
          </Button>
        </div>
        {preview ? (
          <div className="space-y-2 rounded-md border border-border p-2" data-testid="tts-paste-result">
            <ul className="max-h-48 space-y-0.5 overflow-y-auto text-xs">
              {preview.entries.map((entry, i) => {
                const bad = entry.status === "badName" || entry.status === "badVoice" || entry.status === "badFormat";
                return (
                  <li key={i} className={cn("flex flex-wrap justify-end gap-x-2", bad && "text-danger-text")}>
                    <span className="w-10 shrink-0 text-muted-foreground">L{entry.line}</span>
                    <span className="min-w-0 flex-1 basis-45 truncate font-mono">{entry.login ?? entry.text}</span>
                    <span className="w-24 shrink-0">{entry.voice ?? ""}</span>
                    <span className="w-24 shrink-0 text-right">{PASTE_STATUS_LABEL[entry.status]}</span>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted-foreground">
              {preview.okCount} to save{preview.badCount ? `, ${preview.badCount} not saved` : ""}.
              {preview.sharedVoiceChatters ? ` ${preview.sharedVoiceChatters} chatter${preview.sharedVoiceChatters === 1 ? " shares" : "s share"} a voice (only 30 exist).` : ""}
              {preview.unchosenVoices < VoicePool.MIN_AUTOMATIC_VOICES
                ? ` ${preview.unchosenVoices} voice${preview.unchosenVoices === 1 ? "" : "s"} left for other chatters; they also borrow voices of listed chatters who haven’t spoken lately.`
                : ""}
            </p>
            <Button
              type="button"
              size="sm"
              disabled={preview.okCount === 0}
              onClick={() => {
                // Keep ids TTS learned while the preview was open.
                updateTts((t) => ({
                  chatterVoices: preview.result.map((c) => {
                    const learned = t.chatterVoices.find((o) => o.login === c.login)?.userId;
                    return c.userId || !learned ? c : { ...c, userId: learned };
                  }),
                }));
                setPreview(null);
                setPaste("");
                setStatus({ error: false, text: `Saved ${preview.okCount} chatter voice${preview.okCount === 1 ? "" : "s"}.` });
              }}
              data-testid="tts-paste-save"
            >
              Save all
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Whether a key is saved, asked once per Settings open. */
export function useTtsKeySaved(): [boolean, (value: boolean) => void] {
  const [hasKey, setHasKey] = useState(false);
  useEffect(() => {
    let live = true;
    void ttsKeySaved().then(
      (value) => live && setHasKey(value),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return [hasKey, setHasKey];
}

export function TtsKeyRow({ hasKey, setHasKey }: { hasKey: boolean; setHasKey: (value: boolean) => void }) {
  return <KeyRow hasKey={hasKey} setHasKey={setHasKey} />;
}

export function TtsEnableRow({ hasKey }: { hasKey: boolean }) {
  const enabled = useChat((s) => s.settings.tts.enabled);
  return (
    <div className="flex items-center justify-between gap-4">
      <Label htmlFor="pref-tts-on" className="flex flex-col items-start gap-0.5">
        <span className="text-sm">Read chat aloud</span>
        <span className="text-xs font-normal text-muted-foreground">
          Then click the speaker beside a chat’s name to read that chat. Only new messages are read, never history.
        </span>
      </Label>
      <Switch
        id="pref-tts-on"
        checked={enabled}
        disabled={!hasKey && !enabled}
        onCheckedChange={(checked) => updateTts({ enabled: checked })}
      />
    </div>
  );
}

/** The month's limit, and how much of it is used. */
export function TtsLimitRow() {
  const limit = useChat((s) => s.settings.tts.monthlyLimit);
  const used = useChat((s) => s.settings.ttsUsage[usageMonth()] ?? 0);
  const [draft, setDraft] = useState(formatCharacters(limit));
  useEffect(() => setDraft(formatCharacters(limit)), [limit]);
  const commit = () => {
    // An emptied box or a slip goes back to the saved limit: it must never turn into "no limit".
    const next = parseMonthlyLimit(draft) ?? limit;
    setDraft(formatCharacters(next));
    if (next !== limit) updateTts({ monthlyLimit: next });
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="pref-tts-limit" className="flex flex-col items-start gap-0.5">
          <span className="text-sm">Monthly limit</span>
          <span className="text-xs font-normal text-muted-foreground">Text to speech turns itself off when it’s reached. 0 means no limit.</span>
        </Label>
        <div className="flex items-center gap-1.5">
          <Input
            id="pref-tts-limit"
            inputMode="numeric"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
            }}
            aria-describedby="pref-tts-used"
            className="h-7 w-24 text-right text-xs tabular-nums"
            autoComplete="off"
          />
          <span className="text-xs text-muted-foreground">characters</span>
        </div>
      </div>
      <p id="pref-tts-used" className="text-xs text-muted-foreground">
        <span className="tabular-nums text-foreground" data-testid="tts-used">
          Used this month on this PC: {formatCharacters(used)}
          {limit > 0 ? ` of ${formatCharacters(limit)}` : ""}.
        </span>{" "}
        Google’s first 1 million characters a month are free, then it charges US$30 per million (December 2026 price; spaces count).
      </p>
    </div>
  );
}

export { ChatterVoiceRows as TtsChatterVoiceRows, FilterRows as TtsFilterRows, VoiceRows as TtsVoiceRows };
