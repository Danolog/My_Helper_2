/**
 * `useScrollToFirstError` (Z1 kreatora): pierwszy istniejący element z listy
 * identyfikatorów dostaje przewinięcie i fokus; brakujące identyfikatory są
 * pomijane; przy `prefers-reduced-motion` przewinięcie bez animacji.
 */
import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScrollToFirstError } from "@/hooks/use-scroll-to-first-error";

const scrollIntoView = vi.fn();

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  render(
    <div>
      <input id="first" />
      <input id="second" />
    </div>
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("useScrollToFirstError", () => {
  it("pierwszy istniejący element: przewinięcie do środka i fokus", () => {
    const { result } = renderHook(() => useScrollToFirstError());
    const focused = result.current(["missing", "second", "first"]);

    expect(focused?.id).toBe("second");
    expect(document.activeElement?.id).toBe("second");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
  });

  it("żaden element nie istnieje → null, bez przewinięcia", () => {
    const { result } = renderHook(() => useScrollToFirstError());
    expect(result.current(["missing"])).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("prefers-reduced-motion: przewinięcie bez animacji", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { result } = renderHook(() => useScrollToFirstError());
    result.current(["first"]);

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "center" });
  });
});
