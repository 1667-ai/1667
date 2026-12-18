import { useEffect, type RefObject } from "react";

/** Calls `update` when an element scrolls (at most once per animation frame)
 * and when its size changes. */
export function useScrollUpdate(ref: RefObject<HTMLElement | null>, update: () => void): void {
  useEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    let frame = 0;
    const onScroll = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [ref, update]);
}
