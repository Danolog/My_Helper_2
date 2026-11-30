"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Tailwind `md` breakpoint (48rem = 768px): the phone layout lives below it. */
export const MD_UP_QUERY = "(min-width: 768px)";

/**
 * Live result of a CSS media query.
 *
 * `serverValue` is what the server render (and the first client render, before
 * hydration) assumes: the server cannot know the viewport. Without
 * `window.matchMedia` the hook keeps returning it.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query]
  );

  const getSnapshot = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : serverValue;

  return useSyncExternalStore(subscribe, getSnapshot, () => serverValue);
}

/**
 * True below the `md` breakpoint (phone). The server render assumes a wide
 * screen, so desktop markup never flashes the phone layout.
 */
export function useIsBelowMd(): boolean {
  return !useMediaQuery(MD_UP_QUERY, true);
}
