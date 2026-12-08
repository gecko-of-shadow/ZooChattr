import { describe, expect, it } from "vitest";
import { CHIRP_VOICES, fullVoiceName, VoicePool } from "./voices";

/** A fixed random source, so shuffles repeat. */
function seeded(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

describe("Chirp 3 HD voices", () => {
  it("has 30 distinct voices and the full name format", () => {
    expect(new Set(CHIRP_VOICES).size).toBe(30);
    expect(fullVoiceName("Aoede")).toBe("en-US-Chirp3-HD-Aoede");
  });
});

describe("VoicePool", () => {
  it("gives 30 chatters 30 different voices", () => {
    const pool = new VoicePool(seeded());
    const voices = Array.from({ length: 30 }, (_, i) => pool.voiceFor(`c${i}`));
    expect(new Set(voices).size).toBe(30);
  });

  it("keeps a returning chatter's voice and recycles the least recently heard", () => {
    const pool = new VoicePool(seeded());
    const first = pool.voiceFor("c0");
    for (let i = 1; i < 30; i++) pool.voiceFor(`c${i}`);
    expect(pool.voiceFor("C0 ")).toBe(first); // c0 is now the most recent
    const c1 = pool.peekVoice("c1");
    expect(pool.voiceFor("new")).toBe(c1);
    expect(pool.peekVoice("c1")).toBeUndefined();
  });

  it("reset forgets every chatter", () => {
    const pool = new VoicePool(seeded());
    pool.voiceFor("a");
    pool.reset();
    expect(pool.assignedCount).toBe(0);
  });

  it("keeps chosen voices out while 8 or more are not chosen", () => {
    const pool = new VoicePool(seeded());
    const chosen = CHIRP_VOICES.slice(0, 3);
    pool.setReserved(chosen);
    const voices = Array.from({ length: 27 }, (_, i) => pool.voiceFor(`c${i}`));
    expect(voices.some((v) => (chosen as readonly string[]).includes(v))).toBe(false);
    expect(new Set(voices).size).toBe(27);
    // The 28th recycles a free voice, never a chosen one.
    expect((chosen as readonly string[]).includes(pool.voiceFor("c27"))).toBe(false);
  });

  it("moves an automatic chatter off a voice that becomes chosen", () => {
    const pool = new VoicePool(seeded());
    const held = pool.voiceFor("a");
    pool.setReserved([held]);
    expect(pool.peekVoice("a")).toBeUndefined();
    expect(pool.voiceFor("a")).not.toBe(held);
  });

  it("with 25 chosen, hands out the 5 free voices first, then lends 3 chosen ones", () => {
    const pool = new VoicePool(seeded());
    const chosen = CHIRP_VOICES.slice(0, 25);
    const free = CHIRP_VOICES.slice(25);
    pool.setReserved(chosen);
    const got = Array.from({ length: 8 }, (_, i) => pool.voiceFor(`c${i}`));
    expect(new Set(got.slice(0, 5))).toEqual(new Set(free));
    expect(got.slice(5).every((v) => (chosen as readonly string[]).includes(v))).toBe(true);
    expect(new Set(got).size).toBe(8);
  });

  it("takes a lent voice back when its chatter speaks", () => {
    const pool = new VoicePool(seeded());
    pool.setReserved(CHIRP_VOICES.slice(0, 25));
    const got = Array.from({ length: 8 }, (_, i) => pool.voiceFor(`c${i}`));
    const lent = got[5];
    pool.chosenVoiceSpoke(lent);
    expect(pool.peekVoice("c5")).toBeUndefined();
    expect(pool.voiceFor("c5")).not.toBe(lent);
  });

  it("release frees the voice for the next new chatter", () => {
    const pool = new VoicePool(seeded());
    const v = pool.voiceFor("a");
    pool.release("a");
    for (let i = 0; i < 29; i++) pool.voiceFor(`c${i}`);
    expect(pool.voiceFor("last")).toBe(v);
  });
});
