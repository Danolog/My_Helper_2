/**
 * Oświadczenia personelu przy zdjęciu wizyty: treść i numer wersji w jednym miejscu.
 *
 * Personel potwierdza dwa razy:
 * - przy dodaniu zdjęcia (karta „Zdjęcie pracy”): podstawa zrobienia zdjęcia (punkt A2-3 runbooka)
 *   i brak treści o zdrowiu (R2) — `PHOTO_UPLOAD_STATEMENTS`;
 * - przy wysłaniu prośby o zgodę: adres e-mail na karcie podała klientka (recenzja #792) —
 *   `PHOTO_RECIPIENT_STATEMENT`.
 *
 * Panel wyświetla tę treść i odsyła numer wersji, którą pokazał. Serwer przyjmuje tylko bieżący
 * numer (inny → 409, panel prosi o odświeżenie), więc zapisany numer zawsze odpowiada tekstowi,
 * który personel widział. Numer trafia do trwałego śladu: `visit_photo_audit_events`
 * (dodanie zdjęcia i wydanie linku, 365 dni) oraz `visit_photos.consent_link_statement_version`
 * kopiowane przy decyzji do `client_consents.link_statement_version` (okres rejestru zgód).
 *
 * Zmiana treści = nowy numer wersji. Skrót treści każdego numeru przypina
 * `__tests__/lib/visit-photo-staff-statements.test.ts`: zmiana tekstu bez nowego numeru
 * czerwieni CI. Stare numery nie wracają do użytku (ślad wskazuje treść po numerze).
 *
 * Moduł bez zależności serwerowych: importuje go też panel (komponenty klienta).
 */

/** Wersja treści dwóch oświadczeń przy dodaniu zdjęcia. */
export const PHOTO_UPLOAD_STATEMENTS_VERSION = "zdjecie.dodanie.v1";

/** Treść oświadczeń przy dodaniu zdjęcia (wersja: `PHOTO_UPLOAD_STATEMENTS_VERSION`). */
export const PHOTO_UPLOAD_STATEMENTS = {
  basis: "Klientka wie o zdjęciu i zgodziła się na jego zrobienie.",
  noHealth: "Zdjęcie nie pokazuje stanu zdrowia (np. zmian skórnych, blizn, objawów chorób).",
} as const;

/** Wersja treści oświadczenia przy wysłaniu prośby o zgodę (wydaniu linku decyzji). */
export const PHOTO_RECIPIENT_STATEMENT_VERSION = "zdjecie.adres.v1";

/** Treść oświadczenia przy wysłaniu prośby o zgodę (wersja: `PHOTO_RECIPIENT_STATEMENT_VERSION`). */
export const PHOTO_RECIPIENT_STATEMENT = "Adres e-mail na karcie podała klientka i link trafi do niej";

/**
 * Kształt numeru wersji oświadczenia (ten sam wzorzec sprawdzają CHECK-i migracji 0041).
 * Walidacja wejścia trasy przed porównaniem z bieżącym numerem.
 */
export const STATEMENT_VERSION_PATTERN = /^[a-z0-9_.]{1,64}$/;

/** Komunikat dla panelu z nieaktualną treścią oświadczeń (409 `STATEMENTS_OUTDATED`). */
export const STATEMENTS_OUTDATED_TEXT =
  "Treść oświadczeń zmieniła się. Odśwież stronę, przeczytaj oświadczenia i potwierdź je ponownie.";
