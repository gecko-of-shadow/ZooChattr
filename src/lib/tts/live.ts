import { toast } from "sonner";
import { tokenize } from "@/lib/chat/tokenize";
import { emoteRegistry } from "@/lib/emotes/registry";
import { useChat } from "@/store/chat";
import { AudioElementPlayer } from "./audio";
import { TtsEngine, type TtsEngineDeps } from "./engine";

let engine: TtsEngine | null = null;

/** The main window's TTS engine, or null in the Settings window (it never reads chat). */
export function ttsEngine(): TtsEngine | null {
  return engine;
}

/**
 * Main window only. `saveChatterVoices` and `pause` go through the controller's updateSettings
 * so the change is saved and the Settings window hears of it. `speak` is the controller's too: it counts.
 */
export function startTts(hooks: Pick<TtsEngineDeps, "speak" | "saveChatterVoices" | "pause">): TtsEngine {
  if (engine) return engine;
  const created = new TtsEngine({
    settings: () => useChat.getState().settings.tts,
    own: () => {
      const auth = useChat.getState().auth;
      return auth.status === "logged_in" ? { login: auth.login, userId: auth.userId } : {};
    },
    fragments: (message) => {
      const lookup = emoteRegistry.lookup(message.channel);
      const { blocked } = emoteRegistry.getPrefs();
      return tokenize(message.text, message.twitchEmotes, (word) => lookup.get(word), (name) => blocked.has(name));
    },
    speak: hooks.speak,
    player: new AudioElementPlayer(),
    saveChatterVoices: hooks.saveChatterVoices,
    pause: hooks.pause,
    notify: (text, kind) => {
      // An error means text to speech turned itself off. Whoever listens isn't looking, so give them time to see why.
      if (kind === "error") toast.error("Text to speech", { description: text, id: "tts-problem", duration: 20_000, closeButton: true });
      else toast.warning("Text to speech", { description: text, id: "tts-problem" });
    },
  });
  engine = created;
  useChat.subscribe((state, prev) => {
    if (state.settings.tts !== prev.settings.tts) created.onSettings(state.settings.tts);
  });
  return created;
}
