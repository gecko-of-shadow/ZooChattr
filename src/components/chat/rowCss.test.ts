import { describe, expect, it } from "vitest";

// Vitest hands CSS imports back as empty text, so read index.css from disk. The module name is a variable because
// the project has no Node types.
const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: URL, encoding: string) => string };
const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("chat row rules in index.css", () => {
  // Such a rule makes the browser look at every row of the log again for each new line, in every open chat.
  it("count rows only while stripes are on", () => {
    const counting = css.match(/[^{};]*\.chat-row[^{};]*:nth-[^{};]*(?=\{)/g) ?? [];
    expect(counting.map((selector) => selector.trim())).toEqual([".chat-log .chat-row.chat-row-zebra:nth-child(even)"]);
  });
});
