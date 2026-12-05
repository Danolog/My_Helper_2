import { ShieldCheck } from "lucide-react";

/** Zdanie o danych: narzędzie liczy w przeglądarce i niczego nie wysyła ani nie zapisuje. */
export function FreeToolPrivacyNote() {
  return (
    <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground" data-testid="free-tool-privacy-note">
      <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce: nic nie wysyłamy i nic nie zapisujemy.</span>
    </p>
  );
}
