import { describe, expect, it } from "vitest";
import rustSource from "../../../src-tauri/src/tts.rs?raw";
import {
  KEY_CHECK_TEXT,
  MONTHLY_LIMIT_MAX,
  addUsage,
  formatCharacters,
  parseMonthlyLimit,
  sanitizeTtsUsage,
  sentCharacters,
  usageMonth,
  type TtsUsage,
} from "./usage";

describe("the month's character count", () => {
  it("counts every character as Google does: spaces and line breaks too, an emoji as one", () => {
    expect(sentCharacters("hi there")).toBe(8);
    expect(sentCharacters("a\nb")).toBe(3);
    expect(sentCharacters("🦎!")).toBe(2);
  });

  it("counts what the Rust side sends: trimmed, cut, and its own words for a key check", () => {
    expect(sentCharacters("  hi  ")).toBe(2);
    expect(sentCharacters("x".repeat(1200))).toBe(1000);
    expect(rustSource).toContain("const MAX_TEXT_CHARS: usize = 1000;");
    expect(rustSource).toContain(`pub const CHECK_TEXT: &str = "${KEY_CHECK_TEXT}";`);
  });

  it("goes by the calendar month", () => {
    expect(usageMonth(new Date(2026, 11, 31, 23, 59))).toBe("2026-12");
    expect(usageMonth(new Date(2027, 0, 1))).toBe("2027-01");
  });

  it("keeps a year of months, and never drops the one it adds to", () => {
    let usage: TtsUsage = {};
    for (let month = 1; month <= 12; month++) usage = addUsage(usage, usageMonth(new Date(2026, month - 1, 1)), month);
    usage = addUsage(usage, "2026-12", 100);
    expect(usage).toMatchObject({ "2026-01": 1, "2026-12": 112 });

    usage = addUsage(usage, "2027-01", 5);
    expect(Object.keys(usage)).toHaveLength(12);
    expect(usage["2026-01"]).toBeUndefined();

    // A PC clock that went far back: the oldest month there is, but the one in use.
    usage = addUsage(usage, "1999-01", 7);
    expect(Object.keys(usage)).toHaveLength(12);
    expect(usage).toMatchObject({ "1999-01": 7, "2026-12": 112, "2027-01": 5 });
  });

  it("takes characters back that were never sent, down to 0", () => {
    expect(addUsage({ "2026-12": 30 }, "2026-12", -10)).toEqual({ "2026-12": 20 });
    expect(addUsage({}, "2026-12", -10)).toEqual({ "2026-12": 0 });
  });

  it("reads a saved count and drops junk", () => {
    const saved = { "2026-12": 1234, "2026-13": 5, december: 9, "2026-11": "12", "2026-10": -3, "2026-09": null, __proto__x: 1 };
    expect(sanitizeTtsUsage(saved)).toEqual({ "2026-12": 1234 });
    for (const junk of [undefined, null, 5, "x", [1, 2]]) expect(sanitizeTtsUsage(junk)).toEqual({});
  });
});

describe("the monthly limit box", () => {
  it("shows and reads a number with commas", () => {
    expect(formatCharacters(1_000_000)).toBe("1,000,000");
    expect(parseMonthlyLimit("1,000,000")).toBe(1_000_000);
    expect(parseMonthlyLimit(" 500 000 ")).toBe(500_000);
    expect(parseMonthlyLimit("0")).toBe(0);
    expect(parseMonthlyLimit("9".repeat(40))).toBe(MONTHLY_LIMIT_MAX);
  });

  it("never takes an empty box or a slip for 0, which would mean no limit", () => {
    for (const text of ["", "  ", ",", "abc", "-5", "1.5", "1e6", "1.000.000"]) expect(parseMonthlyLimit(text), text).toBeNull();
  });
});
