"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";

interface BookingUnavailableProps {
  salonId: string;
  salonName: string;
}

/**
 * Rezerwacja online wstrzymana: salon bez pełnego dostępu wg subskrypcji
 * (tryb tylko do odczytu, decyzja D2). Zamiast kroków rezerwacji — ten sam
 * neutralny komunikat co odmowa serwera (bez stanu subskrypcji salonu)
 * i powrót na stronę salonu z jego kontaktem.
 */
export function BookingUnavailable({ salonId, salonName }: BookingUnavailableProps) {
  return (
    <div className="container mx-auto p-6 max-w-2xl">
      <div className="text-center py-12" role="status" data-testid="booking-unavailable">
        <h2 className="text-xl font-semibold mb-2">{salonName}</h2>
        <p className="text-muted-foreground mb-6">{ONLINE_BOOKING_UNAVAILABLE_MESSAGE}</p>
        <Button asChild>
          <Link href={`/salons/${salonId}`}>Wróć do strony salonu</Link>
        </Button>
      </div>
    </div>
  );
}
