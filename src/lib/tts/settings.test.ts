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
});
