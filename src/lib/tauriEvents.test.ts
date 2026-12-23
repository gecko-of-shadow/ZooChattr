import { describe, expect, it } from "vitest";
import libRs from "../../src-tauri/src/lib.rs?raw";

// An event the page doesn't listen to is lost without a word.

const sources = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.ts"], { query: "?raw", import: "default", eager: true });

describe("Tauri events", () => {
  const sent = [...libRs.matchAll(/\.emit\("([a-z-]+)"/g)].map((m) => m[1]);
  const heard = new Set(Object.values(sources).flatMap((code) => [...code.matchAll(/\blisten(?:<[^(]*>)?\("([a-z-]+)"/g)].map((m) => m[1])));

  it("finds the events lib.rs sends", () => {
    expect(sent).toEqual(expect.arrayContaining(["open-settings", "window-seen"]));
  });

  it("has a listener in the page for each of them", () => {
    expect(sent.filter((name) => !heard.has(name))).toEqual([]);
  });
});
