"use client";

import { redirect } from "next/navigation";

/**
 * Dawny hub „Oferta” (usługi + pracownicy). Kafelki są teraz w „Ustawieniach”;
 * adres zostaje jako przekierowanie, żeby stare linki i zakładki nie dawały 404.
 * Kliencki jak inne podstrony panelu (strażnik dashboard-pages-guard);
 * `redirect` działa w komponencie klienckim w trakcie renderowania.
 */
export default function OfferHubRedirect(): never {
  redirect("/dashboard/settings");
}
