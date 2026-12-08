/**
 * The 30 `en-US` Google Cloud Text-to-Speech Chirp 3 HD voices and the voice pool that gives
 * each chatter its own voice (ported from Curlytail, `specs/tts-chirp3hd.md` T1, T2, T9).
 * The list must match `src-tauri/src/tts.rs`.
 */
export const CHIRP_VOICES = [
  "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe", "Callirrhoe", "Charon", "Despina",
  "Enceladus", "Erinome", "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia", "Leda", "Orus", "Puck",
  "Pulcherrima", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar", "Sulafat", "Umbriel", "Vindemiatrix",
  "Zephyr", "Zubenelgenubi",
] as const;

export type ChirpVoice = (typeof CHIRP_VOICES)[number];
export const DEFAULT_VOICE: ChirpVoice = "Aoede";
const VOICE_SET: ReadonlySet<string> = new Set(CHIRP_VOICES);

export function isChirpVoice(name: unknown): name is ChirpVoice {
  return typeof name === "string" && VOICE_SET.has(name);
}

/** `en-US-Chirp3-HD-<Name>` */
export function fullVoiceName(short: string): string {
  return `en-US-Chirp3-HD-${short}`;
}

export function validVoice(name: unknown): ChirpVoice {
  return isChirpVoice(name) ? name : DEFAULT_VOICE;
}

export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const keyOf = (chatterKey: string) => chatterKey.trim().toLowerCase() || "_";

/**
 * Gives each chatter key a voice no other chatter has until all 30 are in use; then a new chatter
 * takes the voice of the chatter heard least recently. Returning chatters keep their voice.
 *
 * Voices chosen for chatters ({@link setReserved}) stay out of the automatic pick while at least
 * {@link MIN_AUTOMATIC_VOICES} voices are not chosen. With fewer, the chosen voices whose chatters
 * spoke least recently are lent out to make up that number. Not-chosen voices go out first.
 */
export class VoicePool {
  static readonly MIN_AUTOMATIC_VOICES = 8;

  private unused: string[] = [];
  /** Insertion order is recency: the first entry is the least recently heard chatter. */
  private assigned = new Map<string, string>();
  private reserved = new Set<string>();
  /** Chosen voices in the order their chatters last spoke, least recent first. */
  private heard: string[] = [];
  private unheardOrder: string[] = [...CHIRP_VOICES];

  constructor(private readonly random: () => number = Math.random) {
    this.reset();
  }

  setReserved(voices: Iterable<string>): void {
    const next = new Set([...voices].filter((v) => VOICE_SET.has(v)));
    if (next.size === this.reserved.size && [...next].every((v) => this.reserved.has(v))) return;
    this.reserved = next;
    this.heard = this.heard.filter((v) => next.has(v));
    this.dropUnpickableAndRefill();
  }

  /** A chatter with the chosen `voice` spoke: it becomes the most recently heard chosen voice. */
  chosenVoiceSpoke(voice: string): void {
    if (!this.reserved.has(voice)) return;
    const before = this.pickable().join();
    this.heard = this.heard.filter((v) => v !== voice);
    this.heard.push(voice);
    if (this.pickable().join() !== before) this.dropUnpickableAndRefill();
  }

  /** The voice the chatter holds now, without touching its recency. */
  peekVoice(chatterKey: string): string | undefined {
    return this.assigned.get(keyOf(chatterKey));
  }

  /** The chatter now has a chosen voice: its automatic voice is free for the next new chatter. */
  release(chatterKey: string): void {
    const key = keyOf(chatterKey);
    const voice = this.assigned.get(key);
    if (voice === undefined) return;
    this.assigned.delete(key);
    if (!this.pickable().includes(voice) || [...this.assigned.values()].includes(voice) || this.unused.includes(voice)) return;
    if (this.reserved.has(voice)) {
      this.unused.push(voice);
    } else {
      const firstLent = this.unused.findIndex((v) => this.reserved.has(v));
      if (firstLent < 0) this.unused.push(voice);
      else this.unused.splice(firstLent, 0, voice);
    }
  }

  voiceFor(chatterKey: string): string {
    const key = keyOf(chatterKey);
    const held = this.assigned.get(key);
    if (held !== undefined) {
      this.assigned.delete(key);
      this.assigned.set(key, held);
      return held;
    }
    let voice = this.unused.shift();
    if (voice === undefined) {
      const [eldestKey, eldestVoice] = this.assigned.entries().next().value as [string, string];
      this.assigned.delete(eldestKey);
      voice = eldestVoice;
    }
    this.assigned.set(key, voice);
    return voice;
  }

  get assignedCount(): number {
    return this.assigned.size;
  }

  reset(): void {
    this.assigned.clear();
    this.heard = [];
    this.unheardOrder = shuffled(CHIRP_VOICES, this.random);
    this.refillUnused();
  }

  private pickable(): string[] {
    const free = CHIRP_VOICES.filter((v) => !this.reserved.has(v));
    const lend = VoicePool.MIN_AUTOMATIC_VOICES - free.length;
    if (lend <= 0) return free;
    const leastRecentFirst = [...this.unheardOrder.filter((v) => this.reserved.has(v) && !this.heard.includes(v)), ...this.heard];
    return [...free, ...leastRecentFirst.slice(0, lend)];
  }

  private dropUnpickableAndRefill(): void {
    const pickable = new Set(this.pickable());
    for (const [key, voice] of [...this.assigned]) if (!pickable.has(voice)) this.assigned.delete(key);
    this.refillUnused();
  }

  private refillUnused(): void {
    const held = new Set(this.assigned.values());
    const pickable = this.pickable();
    const order = [...shuffled(pickable.filter((v) => !this.reserved.has(v)), this.random), ...pickable.filter((v) => this.reserved.has(v))];
    this.unused = order.filter((v) => !held.has(v));
  }
}
