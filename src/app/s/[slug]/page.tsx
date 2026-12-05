import { notFound, redirect } from "next/navigation";
import { BOOKING_SOURCE_PARAM, parseBookingSource, withBookingSource } from "@/lib/booking-source";
import { findPublicSalonIdBySlug } from "@/lib/server/system";
import { parseSlotRequest, slotBookingPath } from "@/lib/slot-announcements/slot-link";

/**
 * Krótki adres salonu `/s/<slug>` — link i przycisk „Zarezerwuj”
 * z Instagrama i Facebooka prowadzą tutaj.
 *
 * Przekierowanie (307) na `/salons/<id>`, a nie rewrite:
 * - strona salonu i rezerwacja zostają jedną stroną z jednym adresem
 *   kanonicznym; linki wewnątrz (`/salons/<id>/book`) działają bez zmian;
 * - rewrite wymagałby zapytania do bazy w `src/proxy.ts` przy każdym żądaniu
 *   albo drugiej kopii strony salonu pod `/s/`;
 * - 307 (tymczasowe), nie 308: właściciel może zmienić adres, więc
 *   przeglądarka i wyszukiwarki nie mogą zapamiętać przekierowania na stałe.
 *
 * Co jest publiczne decyduje `findPublicSalonIdBySlug` (ta sama reguła co
 * `/salons/[id]`). Dawny adres salonu (po zmianie w panelu) prowadzi do tego
 * samego salonu — rejestr `salon_slug_history`; innemu salonowi nie wolno go
 * zająć. Nieznany albo niepoprawny slug → 404 (`not-found.tsx`).
 *
 * `force-dynamic`: odczyt przy każdym żądaniu. Bez tego Next mógłby zapamiętać
 * wynik dla danego sluga — nowy adres salonu dostawałby 404 do czasu
 * odświeżenia pamięci podręcznej.
 *
 * Źródło rezerwacji (`?zrodlo=instagram`) przechodzi przez przekierowanie
 * w adresie, tylko wartość z listy (`src/lib/booking-source.ts`); każdy inny
 * parametr zostaje odrzucony.
 *
 * Link z grafiki okienka (`?termin=2026-12-06T14:00`, opcjonalnie `usluga`
 * i `pracownik`) prowadzi prosto do formularza rezerwacji z zaznaczonym
 * terminem (`src/lib/slot-announcements/slot-link.ts`). Termin w złym formacie
 * jest pomijany — wtedy zwykła strona salonu.
 */
export const dynamic = "force-dynamic";

export default async function SalonShortLinkPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const salonId = await findPublicSalonIdBySlug(slug);
  if (!salonId) notFound();
  const query = await searchParams;
  const source = parseBookingSource(query[BOOKING_SOURCE_PARAM]);
  const slot = parseSlotRequest((name) => query[name]);
  if (slot) redirect(slotBookingPath(salonId, slot, source));
  redirect(withBookingSource(`/salons/${salonId}`, source));
}
