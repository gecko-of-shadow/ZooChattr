import { describe, expect, it } from "vitest";
import { loginCloseAction } from "@/components/dialogs/loginClose";

describe("closing the login box", () => {
  it.each(["starting", "waiting", "finishing"] as const)("a click beside it doesn't end a login that's %s", (phase) => {
    expect(loginCloseAction(phase, "outside-press")).toBe("stay");
  });

  it.each(["starting", "waiting"] as const)("Esc and the ✕ cancel a login that's %s", (phase) => {
    expect(loginCloseAction(phase, "escape-key")).toBe("cancel");
    expect(loginCloseAction(phase, "close-press")).toBe("cancel");
  });

  it("doesn't claim a cancelled login once Twitch has approved it and it's in use", () => {
    expect(loginCloseAction("finishing", "escape-key")).toBe("close");
    expect(loginCloseAction("finishing", "close-press")).toBe("close");
  });

  it.each(["idle", "error"] as const)("closes any way you like when nothing is under way (%s)", (phase) => {
    for (const reason of ["outside-press", "escape-key", "close-press"] as const) {
      expect(loginCloseAction(phase, reason)).toBe("close");
    }
  });
});
