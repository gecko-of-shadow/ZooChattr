import { toast } from "sonner";

/** How often to look for the red line. */
const LOOK_MS = 250;
/** On screen this long, it counts as read. */
const READ_MS = 2_000;

/** Failed messages whose red line may still need a toast. */
const looking = new Map<string, ReturnType<typeof setInterval>>();

const toastId = (id: string) => `not-sent-${id}`;
const isUp = (id: string) => toast.getToasts().some((t) => t.id === toastId(id));

/** Whether the red "Not sent" line under this message is on screen, with nothing over it. */
function lineInView(id: string): boolean {
  const line = document.querySelector(`[data-not-sent="${id}"]`);
  if (!line) return false;
  const { left, top, height } = line.getBoundingClientRect();
  return line.contains(document.elementFromPoint(left + 8, top + height / 2));
}

/**
 * A message wasn't sent. The red line under it says so, but you may have scrolled up, opened another chat, or busy
 * chat may have pushed it away: then a toast says it, until that closes or the line comes into view.
 */
export function sayNotSent(id: string, channel: string, reason: string, windowSeen: () => boolean): void {
  let readMs = 0;
  let said = false;
  const look = () => {
    if (!windowSeen()) return;
    const inView = lineInView(id);
    if (said) {
      if (inView || !isUp(id)) forgetNotSent(id);
    } else if (inView) {
      readMs += LOOK_MS;
      if (readMs >= READ_MS) forgetNotSent(id);
    } else {
      said = true;
      toast.error(`Your message to #${channel} wasn't sent`, { id: toastId(id), description: reason, duration: 10_000 });
    }
  };
  looking.set(id, setInterval(look, LOOK_MS));
}

/** The red line has been read, or Twitch confirmed the message after all. */
export function forgetNotSent(id: string): void {
  clearInterval(looking.get(id));
  looking.delete(id);
  if (isUp(id)) toast.dismiss(toastId(id));
}
