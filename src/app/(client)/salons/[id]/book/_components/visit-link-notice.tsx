"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { BookingVisitLinkState } from "../_types";

export const VISIT_LINK_NOTICE_TEXTS = {
  title: "Twoja wizyta",
  description:
    "Zapisz ten link. Pod nim zobaczysz termin wizyty i możesz ją odwołać bez logowania. Link nie wróci po zamknięciu tej strony.",
  copy: "Kopiuj link",
  copied: "Skopiowano link",
  copyFailed: "Nie udało się skopiować. Zaznacz link i skopiuj go ręcznie.",
  fallback: "Aby odwołać wizytę, skontaktuj się bezpośrednio z salonem.",
} as const;

/**
 * Link „Twoja wizyta” na ekranie po rezerwacji online (sposób B). Pokazuje
 * się tylko, gdy serwer zwrócił pole `visitLink` (flaga włączona). Brak
 * linku (błąd wydania) = informacja o odwołaniu przez salon.
 */
export function VisitLinkNotice({ visitLink }: { visitLink: BookingVisitLinkState }) {
  const url = visitLink.url;
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(VISIT_LINK_NOTICE_TEXTS.copied);
    } catch {
      toast.error(VISIT_LINK_NOTICE_TEXTS.copyFailed);
    }
  };

  return (
    <div className="container mx-auto max-w-2xl px-6 pb-6" data-testid="booking-visit-link">
      <div className="space-y-3 rounded-lg border p-4">
        <h2 className="text-lg font-medium">{VISIT_LINK_NOTICE_TEXTS.title}</h2>
        {url ? (
          <>
            <p className="text-sm text-muted-foreground">{VISIT_LINK_NOTICE_TEXTS.description}</p>
            <p className="break-all rounded-md bg-muted/40 p-2 font-mono text-sm" data-testid="booking-visit-link-url">
              {url}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={copy} data-testid="booking-visit-link-copy">
              <Copy aria-hidden="true" />
              {VISIT_LINK_NOTICE_TEXTS.copy}
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="booking-visit-link-fallback">
            {VISIT_LINK_NOTICE_TEXTS.fallback}
          </p>
        )}
      </div>
    </div>
  );
}
