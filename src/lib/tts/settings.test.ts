import { describe, expect, it } from "vitest";
import { sanitizeSettings } from "@/store/settings";
import { DEFAULT_TTS_SETTINGS, sanitizeTtsSettings } from "./settings";

describe("TTS settings", () => {
  it("defaults when missing", () => {
    expect(sanitizeSettings({}).tts).toEqual(DEFAULT_TTS_SETTINGS);
    expect(DEFAULT_TTS_SETTINGS.enabled).toBe(false);
  });

  it("clamps and cleans", () => {
    const tts = sanitizeTtsSettings({
      enabled: true,
      channels: ["#Zoo", "zoo", 5],
      voiceMode: "weird",
      voice: "Bob",
      rate: 9,
      volume: -1,
      maxChars: 5,
      queueMode: "latest",
      ignoredUsers: ["@NightBot", "", 3],
      chatterVoices: [{ login: "Kiridane", voice: "kore" }, { login: "x", voice: "Kore" }],
    });
    expect(tts).toMatchObject({
      enabled: true,
      channels: ["zoo"],
      voiceMode: "unique",
      voice: "Aoede",
      rate: 2,
      volume: 0,
      maxChars: 20,
      queueMode: "latest",
      ignoredUsers: ["nightbot"],
      chatterVoices: [{ login: "kiridane", voice: "Kore" }],
    });
  });

  it("stops at Google's free amount unless told otherwise; only a real 0 means no limit", () => {
    expect(DEFAULT_TTS_SETTINGS.monthlyLimit).toBe(1_000_000);
    expect(sanitizeTtsSettings({ monthlyLimit: 250_000 }).monthlyLimit).toBe(250_000);
    expect(sanitizeTtsSettings({ monthlyLimit: 0 }).monthlyLimit).toBe(0);
    for (const junk of [undefined, null, "", "0", false, [], -1, 0.4, Number.NaN]) {
      expect(sanitizeTtsSettings({ monthlyLimit: junk }).monthlyLimit, String(junk)).toBe(1_000_000);
    }
  });

  it("keeps the month's count next to the preferences", () => {
    expect(sanitizeSettings({}).ttsUsage).toEqual({});
    expect(sanitizeSettings({ ttsUsage: { "2026-12": 1234, junk: 5 } }).ttsUsage).toEqual({ "2026-12": 1234 });
  });
});
