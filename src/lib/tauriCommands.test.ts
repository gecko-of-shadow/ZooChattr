import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A command the page invokes must be in build.rs's manifest and allowed by a window's capability,
// or Tauri refuses it at run time with "Command … not allowed by ACL" (0.7.8's TTS key Save).
const root = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("Tauri command permissions", () => {
  const invoked = new Set([...read("src/lib/platform.ts").matchAll(/invoke(?:<[^>]*>)?\("([a-z_]+)"/g)].map((m) => m[1]));
  const manifest = read("src-tauri/build.rs");
  const allowed = new Set(
    ["default", "settings"].flatMap((name) => (JSON.parse(read(`src-tauri/capabilities/${name}.json`)).permissions as string[])),
  );

  it("finds the invoked commands", () => {
    expect(invoked.has("tts_speak")).toBe(true);
    expect(invoked.size).toBeGreaterThan(10);
  });

  it("lists every invoked command in build.rs and allows it in a capability", () => {
    for (const command of invoked) {
      expect(manifest, command).toContain(`"${command}"`);
      expect(allowed.has(`allow-${command.replaceAll("_", "-")}`), command).toBe(true);
    }
  });

  it("lets the main window speak and the Settings window save the TTS key", () => {
    const main = JSON.parse(read("src-tauri/capabilities/default.json")).permissions as string[];
    const settings = JSON.parse(read("src-tauri/capabilities/settings.json")).permissions as string[];
    expect(main).toEqual(expect.arrayContaining(["allow-tts-speak", "allow-tts-key-saved"]));
    expect(settings).toEqual(expect.arrayContaining(["allow-tts-key-check", "allow-tts-key-clear", "allow-tts-key-saved", "allow-tts-speak"]));
  });
});
