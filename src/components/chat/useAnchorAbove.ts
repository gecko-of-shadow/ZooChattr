import { useLayoutEffect, useState, type DependencyList, type RefObject } from "react";

/** What stays free above the strip, up to the top of the window: the window's own buttons are there. */
const TOP = 42;

interface AnchorBox {
  left: number;
  width: number;
  bottom: number;
  /** Free height above the anchor: a message box high up in the window leaves less of it. */
  room: number;
}

/**
 * Where to draw a strip just above `anchorRef` (portaled so grid overflow can't clip it).
 * Re-measured on resize, on scroll, and when `deps` change.
 */
export function useAnchorAbove(
  anchorRef: RefObject<HTMLElement | null>,
  deps: DependencyList,
): AnchorBox | null {
  const [box, setBox] = useState<AnchorBox | null>(null);

  useLayoutEffect(() => {
    const el = anchorRef.current;
    if (!el) return;
    const place = () => {
      const rect = el.getBoundingClientRect();
      setBox({
        left: rect.left,
        width: rect.width,
        bottom: Math.max(8, window.innerHeight - rect.top + 6),
        room: Math.max(64, rect.top - TOP),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchorRef, ...deps]);

  return box;
}
