import { ShieldCheck } from "lucide-react";

/**
 * Teksty noty o danych, po jednym na sposób, w jaki narzędzie obchodzi się
 * z danymi:
 * - `browser`: liczy w przeglądarce, niczego nie wysyła ani nie zapisuje;
 * - `priceList`: jak `browser`, ale generator cennika zapamiętuje usługi
 *   w przeglądarce dopiero po kliknięciu przycisku do kreatora;
 * - `ai`: wpisany tekst idzie do modelu Google w UE (Vertex AI), więc „nic
 *   nie wysyłamy” byłoby tu nieprawdą. Treść nie trafia do bazy ani do logów.
 */
export const FREE_TOOL_PRIVACY_TEXT = {
  browser: "Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce: nic nie wysyłamy i nic nie zapisujemy.",
  priceList:
    "Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce i nic nie wysyłamy. Usługi zapamiętamy w tej przeglądarce (do 24 godzin) tylko wtedy, gdy klikniesz „Zrób z tego stronę rezerwacji”.",
  ai: "Bez konta i bez e-maila. Wpisany tekst przetworzy model AI Google w Unii Europejskiej, żeby przygotować propozycje. Nie zapisujemy go. Nie wpisuj danych klientek ani numerów telefonów.",
} as const;

export type FreeToolPrivacyVariant = keyof typeof FREE_TOOL_PRIVACY_TEXT;

/** Zdanie o danych pod nagłówkiem narzędzia, w wariancie zgodnym z tym, co narzędzie robi z danymi. */
export function FreeToolPrivacyNote({ variant = "browser" }: { variant?: FreeToolPrivacyVariant }) {
  return (
    <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground" data-testid="free-tool-privacy-note">
      <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{FREE_TOOL_PRIVACY_TEXT[variant]}</span>
    </p>
  );
}
