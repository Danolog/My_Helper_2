"use client";

import { useState } from "react";
import { Unlink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useSmsMode } from "@/hooks/use-sms-mode";
import { mutationFetch } from "@/lib/api-client";

export const VISIT_LINKS_REVOKE_TEXTS = {
  revoke: "Unieważnij linki do tej wizyty",
  hint: "Linki „Twoja wizyta” wysłane klientce (SMS, rezerwacja online) przestaną działać.",
  revoked: "Linki do tej wizyty już nie działają",
  failed: "Nie udało się unieważnić linków. Spróbuj ponownie.",
} as const;

interface VisitLinksRevokeProps {
  appointmentId: string;
  /** Po udanym unieważnieniu (np. odświeżenie karty SMS z wydanym linkiem). */
  onRevoked?: () => void;
}

/**
 * „Unieważnij linki do tej wizyty” w szczegółach wizyty (DELETE
 * /api/appointments/<id>/visit-links): każdy wydany link — z SMS-a i z
 * rezerwacji online — przestaje działać od razu. Narzędzie na wyciek linku.
 *
 * Widoczny tylko przy włączonej na serwerze fladze linków
 * (`visitLinkEnabled` z /api/salon/sms-mode), NIEZALEŻNIE od trybu SMS
 * salonu: link z rezerwacji online istnieje także w trybie „off”.
 */
export function VisitLinksRevoke({ appointmentId, onRevoked }: VisitLinksRevokeProps) {
  const { visitLinkEnabled } = useSmsMode();
  const [busy, setBusy] = useState(false);

  if (!visitLinkEnabled) return null;

  const revoke = async () => {
    setBusy(true);
    try {
      const res = await mutationFetch(`/api/appointments/${appointmentId}/visit-links`, { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
      onRevoked?.();
      toast.success(VISIT_LINKS_REVOKE_TEXTS.revoked);
    } catch {
      toast.error(VISIT_LINKS_REVOKE_TEXTS.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-2" data-testid="visit-links-revoke-row">
      <p className="text-xs text-muted-foreground">{VISIT_LINKS_REVOKE_TEXTS.hint}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void revoke()}
        disabled={busy}
        data-testid="visit-links-revoke"
      >
        <Unlink aria-hidden="true" />
        {VISIT_LINKS_REVOKE_TEXTS.revoke}
      </Button>
    </div>
  );
}
