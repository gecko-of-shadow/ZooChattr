import { useSyncExternalStore } from "react";

function subscribe(changed: () => void): () => void {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/** What `read` says about the window's width, and again whenever that changes. A plain value: a new object would never settle. */
export function useWindowSize<T extends boolean | number | string>(read: (width: number) => T): T {
  return useSyncExternalStore(subscribe, () => read(window.innerWidth));
}
