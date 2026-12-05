"use client";

import { useCallback } from "react";

/**
 * Z1 kreatora (spec 1.1, sekcja 3): po kliknięciu zapisu z błędami ekran
 * przewija się do pierwszego błędnego pola i ustawia na nim kursor. Na
 * telefonie pole, które blokuje zapis, jest często poza ekranem.
 *
 * Zwraca funkcję, która dostaje identyfikatory pól z błędem w kolejności
 * na ekranie; pierwszy istniejący element dostaje przewinięcie i fokus.
 * Przy `prefers-reduced-motion: reduce` przewinięcie bez animacji.
 * Wynik: element, który dostał fokus, albo `null`.
 */
export function useScrollToFirstError(): (ids: readonly string[]) => HTMLElement | null {
  return useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      const element = document.getElementById(id);
      if (!element) continue;
      const reduceMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof element.scrollIntoView === "function") {
        element.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
      }
      element.focus({ preventScroll: true });
      return element;
    }
    return null;
  }, []);
}
