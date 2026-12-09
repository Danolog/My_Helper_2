/**
 * Akceptacja umowy powierzenia (DPA) w panelu: adres trasy i kody odpowiedzi
 * `POST /api/legal/dpa-acceptance` (#840/#841 — ekran importu klientek).
 *
 * Moduł bez importów — czyta go trasa i przeglądarka.
 */

export const DPA_ACCEPTANCE_URL = "/api/legal/dpa-acceptance";

/** 409: wersja z żądania różni się od bieżącej (strona otwarta przed zmianą umowy). */
export const DPA_VERSION_MISMATCH_CODE = "DPA_VERSION_MISMATCH";

/** 409: dokumenty prawne nieopublikowane — nie ma wersji umowy do zaakceptowania. */
export const DPA_NOT_PUBLISHED_CODE = "DPA_NOT_PUBLISHED";
