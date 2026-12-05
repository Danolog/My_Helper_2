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
 * Nowy wyzwalacz w bazie = wpis tutaj (inaczej oba bloki i seed demo odmówią) i odświeżenie
 * plików SQL w `infra/db/cleanup/`.
 */
export const ALLOWED_GUARD_TRIGGERS: readonly string[] = [
  "public.client_consents.client_consents_guard_delete",
  "public.client_consents.client_consents_guard_update",
];

/** Warunek SQL do kontroli wyzwalaczy (`ns`, `c`, `tg` jak w blokach). */
export function allowedGuardTriggersSql(): string {
  return `(ns.nspname || '.' || c.relname || '.' || tg.tgname) NOT IN (${ALLOWED_GUARD_TRIGGERS.map((t) => `'${t}'`).join(", ")})`;
}
