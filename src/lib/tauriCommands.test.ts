import { describe, expect, it } from "vitest";
import platformSource from "./platform.ts?raw";
import updatesSource from "./updates.ts?raw";
import buildRs from "../../src-tauri/build.rs?raw";
import libRs from "../../src-tauri/src/lib.rs?raw";
import mainCapability from "../../src-tauri/capabilities/default.json";
import settingsCapability from "../../src-tauri/capabilities/settings.json";

// A command the page invokes must be in build.rs's manifest and allowed by a window's capability,
// or Tauri refuses it at run time with "Command … not allowed by ACL" (0.7.8's TTS key Save).

describe("Tauri command permissions", () => {
  const sources = platformSource + updatesSource;
  const invoked = new Set([...sources.matchAll(/invoke(?:<[^>]*>)?\("([a-z_]+)"/g)].map((m) => m[1]));
  const manifest = buildRs;
  const allowed = new Set([...mainCapability.permissions, ...settingsCapability.permissions]);

  it("finds the invoked commands", () => {
    expect(invoked.has("tts_speak")).toBe(true);
    expect(invoked.has("check_for_update")).toBe(true);
    expect(invoked.has("apply_update")).toBe(true);
    expect(invoked.size).toBeGreaterThan(10);
  });

  it("lists every invoked command in build.rs and allows it in a capability", () => {
    for (const command of invoked) {
      expect(manifest, command).toContain(`"${command}"`);
      expect(allowed.has(`allow-${command.replaceAll("_", "-")}`), command).toBe(true);
    }
  });

  // Settings opens in two places: the popout window and a dialog inside the main window (0.7.9 missed the dialog).
  it("lets both Settings surfaces save and remove the TTS key, and the main window speak", () => {
    const main = mainCapability.permissions;
    const settings = settingsCapability.permissions;
    expect(main).toEqual(expect.arrayContaining(["allow-tts-key-check", "allow-tts-key-clear", "allow-tts-key-saved", "allow-tts-speak"]));
    expect(settings).toEqual(expect.arrayContaining(["allow-tts-key-check", "allow-tts-key-clear", "allow-tts-key-saved", "allow-tts-speak"]));
  });

  // The page draws the main window's title bar. These are Tauri's own commands, so they aren't among the ones above.
  it("lets the main window move, minimize, maximize and close itself", () => {
    const own = ["start-dragging", "minimize", "toggle-maximize", "close"].map((name) => `core:window:allow-${name}`);
    expect(mainCapability.permissions).toEqual(expect.arrayContaining(own));
  });
});

// A command that isn't async runs on the window's own thread: the window and tray freeze until it returns. Up to 0.7.12
// the update check did that whenever GitHub stopped answering.
describe("Update commands", () => {
  it("run beside the window, not on its thread", () => {
    for (const command of ["check_for_update", "apply_update"]) {
      expect(libRs, command).toContain(`\nasync fn ${command}(`);
    }
  });
});
