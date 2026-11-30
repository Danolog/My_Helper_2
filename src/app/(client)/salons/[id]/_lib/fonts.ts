import { Fraunces } from "next/font/google";

/**
 * Fraunces — szeryf nagłówków wizytówki (makiety 3.1, wariant A „Pracownia”).
 * Ładowany tylko przez stronę salonu: zmienna --font-wizytowka trafia na jej
 * kontener, reszta aplikacji (w tym --font-playfair) zostaje bez zmian.
 */
export const wizytowkaFont = Fraunces({
  variable: "--font-wizytowka",
  subsets: ["latin", "latin-ext"],
  display: "swap",
});
