import { ShieldCheck } from "lucide-react";

interface FreeToolPrivacyNoteProps {
  /** Generator cennika zapamiętuje usługi w przeglądarce dopiero po kliknięciu przycisku do kreatora. */
  remembersOnClick?: boolean;
}

/** Zdanie o danych: narzędzie liczy w przeglądarce i niczego nie wysyła; zapis tylko tam, gdzie narzędzie go robi. */
export function FreeToolPrivacyNote({ remembersOnClick = false }: FreeToolPrivacyNoteProps) {
  return (
    <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground" data-testid="free-tool-privacy-note">
      <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {remembersOnClick
          ? "Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce i nic nie wysyłamy. Usługi zapamiętamy w tej przeglądarce (do 24 godzin) tylko wtedy, gdy klikniesz „Zrób z tego stronę rezerwacji”."
          : "Bez konta i bez e-maila. Wszystko liczy się w Twojej przeglądarce: nic nie wysyłamy i nic nie zapisujemy."}
      </span>
    </p>
  );
}
