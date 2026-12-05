/**
 * `useStickyFooterScrollPadding` (recenzja Mili N3, WCAG 2.4.11): pole
 * w fokusie nie chowa się pod przyklejoną stopką — dokument dostaje
 * `scroll-padding-bottom` równy wysokości stopki, aktualizowany przy zmianie
 * jej rozmiaru, a po zdjęciu ekranu wraca poprzednia wartość.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStickyFooterScrollPadding } from "@/hooks/use-sticky-footer-scroll-padding";

let resizeCallback: (() => void) | null = null;
const disconnect = vi.fn();
const observe = vi.fn();

class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallback = callback;
  }
  observe = observe;
  disconnect = disconnect;
}

let footerHeight = 72;

function Screen() {
  const ref = useStickyFooterScrollPadding<HTMLDivElement>();
  return <div ref={ref} data-testid="footer" />;
}

beforeEach(() => {
  footerHeight = 72;
  observe.mockClear();
  disconnect.mockClear();
  resizeCallback = null;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => footerHeight);
  document.documentElement.style.scrollPaddingBottom = "12px";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.style.scrollPaddingBottom = "";
});

describe("useStickyFooterScrollPadding", () => {
  it("ustawia wysokość stopki, śledzi jej zmianę i przywraca poprzednią wartość", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { unmount } = render(<Screen />);
    expect(document.documentElement.style.scrollPaddingBottom).toBe("72px");

    footerHeight = 120;
    resizeCallback?.();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("120px");

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");
  });

  it("obserwuje border-box: zmiana samego dolnego odstępu (safe area) też przelicza wysokość", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { getByTestId, unmount } = render(<Screen />);
    expect(observe).toHaveBeenCalledWith(getByTestId("footer"), { box: "border-box" });

    footerHeight = 106;
    resizeCallback?.();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("106px");
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");
  });

  it("bez ResizeObserver: wartość raz, bez błędu", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { unmount } = render(<Screen />);
    expect(document.documentElement.style.scrollPaddingBottom).toBe("72px");
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");
  });
});
