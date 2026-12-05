"use client";

import { useEffect, useRef } from "react";

/**
 * Przyklejona stopka a fokus z klawiatury (WCAG 2.4.11, recenzja Mili N3):
 * przeglądarka przewija pole w fokusie tylko do krawędzi okna, więc pole
 * ląduje pod stopką. `scroll-padding-bottom` dokumentu równy wysokości
 * stopki zatrzymuje przewijanie nad nią. Wysokość zmienia się z treścią
 * stopki (licznik błędów, komunikat) i z dolnym odstępem na pasek gestów
 * (`env(safe-area-inset-bottom)`), stąd `ResizeObserver` na `border-box`
 * (`offsetHeight` liczy odstęp). Po zdjęciu
 * ekranu poprzednia wartość wraca.
 *
 * Zwraca `ref` dla elementu stopki.
 */
export function useStickyFooterScrollPadding<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const footer = ref.current;
    if (!footer) return undefined;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingBottom;
    // Wartość dynamiczna (wysokość stopki) — jedyny sposób to styl elementu.
    const apply = () => {
      root.style.scrollPaddingBottom = `${footer.offsetHeight}px`;
    };
    apply();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
    // `border-box`: zmiana samego dolnego odstępu (safe area po obrocie
    // ekranu) też zmienia wysokość stopki, a `content-box` by jej nie zgłosił.
    observer?.observe(footer, { box: "border-box" });
    return () => {
      observer?.disconnect();
      root.style.scrollPaddingBottom = previous;
    };
  }, []);

  return ref;
}
