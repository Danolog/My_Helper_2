import type { Metadata } from "next";

/**
 * Lista darmowych narzędzi bez konta (flaga `FREE_TOOLS`, `isFreeToolsOn`)
 * i ich wspólne metadane. Jedno źródło ścieżek dla strony zbiorczej
 * `/narzedzia`, mapy strony i odnośników do rejestracji.
 *
 * `ref` to źródło rejestracji z narzędzia (`salon_signup_sources.ref`):
 * musi przejść filtr `isValidRegistrationParam` (pilnuje test).
 */

/** Strona zbiorcza narzędzi. */
export const FREE_TOOLS_INDEX_PATH = "/narzedzia";

export type FreeTool = {
  /** Ścieżka strony narzędzia. */
  path: string;
  /** Nazwa na liście narzędzi. */
  name: string;
  /** Jedno–dwa zdania na liście narzędzi. */
  summary: string;
  /** Źródło rejestracji doklejane do linku `/register` na stronie narzędzia. */
  ref: string;
};

export const PRICE_LIST_TOOL = {
  path: "/narzedzia/generator-cennika",
  name: "Generator cennika",
  summary:
    "Wpisz usługi, ceny i czas trwania. Pobierz cennik jako PDF do druku i grafikę na Instagram.",
  ref: "narzedzie-cennik",
} as const satisfies FreeTool;

export const EMPTY_SLOTS_TOOL = {
  path: "/narzedzia/kalkulator-pustych-terminow",
  name: "Kalkulator pustych terminów",
  summary:
    "Policz, ile miesięcznie i rocznie kosztują Cię puste terminy i wizyty, na które klient nie przyszedł.",
  ref: "narzedzie-kalkulator",
} as const satisfies FreeTool;

/** Narzędzia w kolejności na stronie zbiorczej i w mapie strony. */
export const FREE_TOOLS: readonly FreeTool[] = [PRICE_LIST_TOOL, EMPTY_SLOTS_TOOL];

/**
 * Adres strony w domenie aplikacji (`NEXT_PUBLIC_APP_URL`, jak w
 * `sitemap.ts` i `robots.ts`). Adres bezwzględny, bo układ główny nie ma
 * `metadataBase` — adres względny w `canonical` dostałby localhost.
 */
export function freeToolAbsoluteUrl(path: string): string {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  return `${origin}${path}`;
}

/**
 * Metadane strony narzędzia: tytuł, opis, adres kanoniczny i Open Graph
 * (ten sam tytuł i opis, adres strony). Pola Open Graph z układu głównego
 * (`siteName`, `locale`) Next.js nie scala płytko, więc podajemy je tu.
 */
export function freeToolPageMetadata({
  path,
  title,
  description,
}: {
  path: string;
  title: string;
  description: string;
}): Metadata {
  const url = freeToolAbsoluteUrl(path);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", locale: "pl_PL", siteName: "MyHelper", title, description, url },
  };
}
