/**
 * Wyzwalacze-strażnicy, które bloki usuwania danych (`cleanup-test-data-sql.ts`,
 * `delete-one-salon-sql.ts`) i inwentarz seeda demo (`seed-demo-prod-guard.ts`) przepuszczają w kontroli „brak wyzwalaczy
 * użytkownika”. Każdy z nich wyłącznie odrzuca zmianę (`RAISE`) i nie zapisuje
 * niczego w żadnej tabeli, więc nie zmieni tabeli spoza kontroli bloku.
 *
 * client_consents (migracja 0025): niezmienność dowodu zgody. Wyzwalacz DELETE
 * przepuszcza usunięcie w transakcji obu bloków (`mh.cleanup_tx` /
 * `mh.delete_salon_tx` = 'on') i kaskadę z salonu.
 *
 * vouchers i voucher_events (migracja 0031): `vouchers_guard` (INSERT i UPDATE: nowy bon tylko
 * oczekujący, oznaczenie wpłaty raz, ważność tylko na później, przejścia stanów, korekta rodzaju
 * pod VAT ze zdarzeniem; DELETE nie dotyczy) i `voucher_events_guard` (zdarzenia tylko do
 * dopisywania; DELETE przepuszcza jak przy client_consents).
 *
 * visit_photos i gallery_photos (migracja 0038): `visit_photos_consent_guard` i
 * `gallery_photos_consent_guard` (wspólna funkcja `visit_photo_consent_guard`, INSERT i UPDATE:
 * publikacja i wpis galerii ze zdjęcia wizyty tylko z aktywną zgodą klienta na to zdjęcie;
 * DELETE nie dotyczy). Tylko odczyt client_consents i visit_photos oraz `RAISE`.
 *
 * Od 0042 `vouchers_guard`, `voucher_events_guard` i `client_consents_guard_update` przepuszczają
 * INSERT właściciela tabeli albo członka jego roli (odtwarzanie kopii, czas i stan ze źródła); nadal
 * tylko `RAISE` i odczyt (także katalogu pg_class).
 *
 * Od 0045 to samo w `visit_photo_consent_guard` (`visit_photos_consent_guard`,
 * `gallery_photos_consent_guard`): INSERT właściciela tabeli albo członka jego roli przechodzi bez
 * MHC03 (odtwarzanie kopii); reguły UPDATE bez zmian; nadal tylko `RAISE` i odczyt.
 *
 * visit_photo_audit_events (migracja 0041): `visit_photo_audit_events_guard` (ślad tylko do
 * dopisywania; DELETE wyłącznie wiersza starszego niż 365 dni, bez wyjątku dla bloków — tabela
 * jest w nich `keep`). Tylko `RAISE`.
 *
 * Nowy wyzwalacz w bazie = wpis tutaj (inaczej oba bloki i seed demo odmówią) i odświeżenie
 * plików SQL w `infra/db/cleanup/`.
 */
export const ALLOWED_GUARD_TRIGGERS: readonly string[] = [
  "public.client_consents.client_consents_guard_delete",
  "public.client_consents.client_consents_guard_update",
  "public.gallery_photos.gallery_photos_consent_guard",
  "public.visit_photo_audit_events.visit_photo_audit_events_guard",
  "public.visit_photos.visit_photos_consent_guard",
  "public.voucher_events.voucher_events_guard",
  "public.vouchers.vouchers_guard",
];

/** Warunek SQL do kontroli wyzwalaczy (`ns`, `c`, `tg` jak w blokach). */
export function allowedGuardTriggersSql(): string {
  return `(ns.nspname || '.' || c.relname || '.' || tg.tgname) NOT IN (${ALLOWED_GUARD_TRIGGERS.map((t) => `'${t}'`).join(", ")})`;
}
