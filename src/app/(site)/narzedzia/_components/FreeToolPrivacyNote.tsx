import { ShieldCheck } from "lucide-react";

/**
 * Teksty noty o danych. Narzędzia przeglądarkowe niczego nie wysyłają; narzędzie
 * z AI wysyła wpisany tekst do modelu Google w UE (Vertex AI), więc „nic nie
 * wysyłamy” byłoby tam nieprawdą. Treść nie trafia do bazy ani do logów.
 */
export const FREE_TOOL_PRIVACY_TEXT = {
  browser: "Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce: nic nie wysyłamy i nic nie zapisujemy.",
  ai: "Bez konta i bez e-maila. Wpisany tekst przetworzy model AI Google w Unii Europejskiej, żeby przygotować propozycje. Nie zapisujemy go. Nie wpisuj danych klientek ani numerów telefonów.",
} as const;

export type FreeToolPrivacyVariant = keyof typeof FREE_TOOL_PRIVACY_TEXT;

/** Zdanie o danych pod nagłówkiem narzędzia; wariant `ai` dla narzędzia z modelem AI. */
export function FreeToolPrivacyNote({ variant = "browser" }: { variant?: FreeToolPrivacyVariant }) {
  return (
    <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground" data-testid="free-tool-privacy-note">
      <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{FREE_TOOL_PRIVACY_TEXT[variant]}</span>
    </p>
  );
}
