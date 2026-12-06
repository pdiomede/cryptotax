import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Tracks which section is being read: the last one whose top has passed `offset`
 * pixels from the top of the viewport. At the bottom of the page the last section
 * wins, since short final sections never reach the top. A click can `lock` a
 * section for 500 ms so the smooth scroll it starts does not flicker the highlight.
 * Ids with no element on the page are skipped.
 */
export function useScrollSpy(ids: readonly string[], offset = 120) {
  const [active, setActive] = useState<string | undefined>(ids[0]);
  const lockUntil = useRef(0);
  const key = ids.join("|");

  useEffect(() => {
    const list = key ? key.split("|") : [];
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Date.now() < lockUntil.current) return;
      const present = list.filter((id) => document.getElementById(id));
      if (present.length === 0) return;
      let current = present[0];
      for (const id of present) {
        if (document.getElementById(id)!.getBoundingClientRect().top <= offset) current = id;
      }
      const root = document.documentElement;
      const scrollable = root.scrollHeight > window.innerHeight + 2;
      const atBottom = window.scrollY > 0 && window.innerHeight + window.scrollY >= root.scrollHeight - 2;
      if (scrollable && atBottom) current = present[present.length - 1];
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [key, offset]);

  const lock = useCallback((id: string) => {
    lockUntil.current = Date.now() + 500;
    setActive(id);
  }, []);

  return { active, lock };
}
