"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Gift } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Link „Kup bon” na wizytówce salonu: tylko gdy salon sprzedaje teraz bony online (moduł włączony,
 * komplet danych sprzedawcy, numer BLIK bonów, nie salon demo). Bez oferty nic nie renderuje.
 */
export function BuyVoucherLink({ salonId }: { salonId: string }) {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/salons/${salonId}/vouchers`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.success && json.data?.available && json.data.definitions?.length > 0) setAvailable(true);
      })
      .catch(() => {
        // Brak oferty albo błąd sieci: bez linku.
      });
    return () => controller.abort();
  }, [salonId]);

  if (!available) return null;
  return (
    <Button asChild variant="outline" className="mt-3 w-full">
      <Link href={`/salons/${salonId}/vouchers`} data-testid="salon-buy-voucher">
        <Gift aria-hidden="true" />
        Kup bon
      </Link>
    </Button>
  );
}
