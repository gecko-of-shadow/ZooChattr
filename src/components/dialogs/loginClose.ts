import type { Dialog } from "@base-ui/react/dialog";

export type LoginPhase = "idle" | "starting" | "waiting" | "finishing" | "error";

/**
 * What happens when something asks the login box to close. A click beside it is easily made on the way to the browser
 * and back, so it doesn't end a login that's under way. Esc and the ✕ do, and then the box says so.
 */
export function loginCloseAction(phase: LoginPhase, reason: Dialog.Root.ChangeEventReason): "close" | "cancel" | "stay" {
  if (phase === "idle" || phase === "error") return "close";
  if (reason === "outside-press") return "stay";
  // Finishing: the login is in use already and goes through, so "cancelled" would be wrong.
  return phase === "finishing" ? "close" : "cancel";
}
