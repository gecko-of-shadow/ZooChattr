import { describe, expect, it } from "vitest";
import { BAD_CHARACTER_MESSAGE, cleanKey, hasOnlyKeyCharacters, keyAdvice, keyKind, keyShape } from "./apiKey";

const KEY = "AIzaSyA1234567890abcdefghijklmnopqrstuv"; // 39 characters

describe("TTS API key rules", () => {
  it("cleans spaces, line breaks, zero-width characters and quotes", () => {
    expect(cleanKey(` "AIza​Sy\nA1\t23" `)).toBe("AIzaSyA123");
    expect(cleanKey("﻿“AIzaX”")).toBe("AIzaX");
    expect(cleanKey("'`AIzaX`'")).toBe("AIzaX");
  });

  it("tells the kind by prefix", () => {
    expect(keyKind(KEY)).toBe("cloud");
    expect(keyKind("AQ.abc")).toBe("gemini");
    expect(keyKind("aizaX")).toBe("unknown");
  });

  it("shape never shows the secret part", () => {
    expect(KEY.length).toBe(39);
    expect(keyShape(KEY)).toBe("starts with AIza, 39 characters");
    expect(keyShape("AQ.xyz")).toBe("starts with AQ., 6 characters");
    expect(keyShape("abc")).toBe("does not start with AIza, 3 characters");
    expect(keyShape(KEY)).not.toContain("SyA");
  });

  it("refuses non-ASCII characters", () => {
    expect(hasOnlyKeyCharacters(KEY)).toBe(true);
    for (const bad of ["é", "–", "Ａ"]) {
      expect(hasOnlyKeyCharacters(bad)).toBe(false);
      expect(hasOnlyKeyCharacters(`AIza${bad}x`)).toBe(false);
    }
    expect(BAD_CHARACTER_MESSAGE).toContain("Credentials");
  });

  it("gives advice for Google's key reasons", () => {
    expect(keyAdvice(401, "CREDENTIALS_MISSING", "")).toMatch(/key type is not accepted.*HTTP 401/);
    expect(keyAdvice(401, null, "API keys are not supported by this API")).toMatch(/key type/);
    expect(keyAdvice(400, "API_KEY_INVALID", "")).toMatch(/not valid \(HTTP 400\)/);
    expect(keyAdvice(403, "API_KEY_SERVICE_BLOCKED", "")).toMatch(/API restrictions/);
    expect(keyAdvice(403, "SERVICE_DISABLED", "")).toMatch(/is off/);
    expect(keyAdvice(403, "API_KEY_HTTP_REFERRER_BLOCKED", "")).toMatch(/Application restrictions to None/);
    expect(keyAdvice(403, "BILLING_DISABLED", "")).toMatch(/Billing/);
    expect(keyAdvice(500, "SOMETHING", "x")).toBeNull();
  });
});
