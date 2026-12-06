/**
 * Kontakt, którego dotyczy zgoda z kanałem (W2 rejestru zgód, migracja 0027).
 *
 * Wiersz zgody wskazuje kartę klienta, a wysyłka bierze numer albo adres
 * z karty. Gdyby personel zmienił numer na karcie, aktywna zgoda „przeszłaby”
 * na numer, którego właściciel się nie zgadzał (art. 398 PKE). Dlatego wiersz
 * niesie skrót znormalizowanego kontaktu z chwili zgody (`contact_hash`,
 * niezmienny jak reszta dowodu), a wysyłka sprawdza, czy obecny kontakt karty
 * daje ten sam skrót. Niezgodność albo brak skrótu = nie wysyłać.
 *
 * Normalizacja:
 * - `sms`: E.164 (polski numer jako +48 i 9 cyfr, zagraniczny jako + i cyfry;
 *   te same postaci co import listy klientów, `normalizeImportPhone`),
 * - `email`: bez spacji na brzegach, małe litery (jak dopasowanie karty
 *   w `cardEmailMatches`).
 *
 * Skrót: SHA-256 w base64url (43 znaki), bez soli. Nie ukrywa kontaktu przed
 * kimś, kto zna numer (przestrzeń numerów jest mała), i nie ma ukrywać: karta
 * i tak niesie jawny kontakt. Służy powiązaniu dowodu z kontaktem bez kopii
 * jawnego numeru w drugiej tabeli. Po usunięciu karty baza zeruje skrót razem
 * z `client_id` (wyzwalacz `client_consents_guard_update`), więc wiersz bez
 * karty nie wskazuje osoby.
 */
import { createHash } from "node:crypto";
// Ścieżka względna: plik importują też testy E2E (Playwright bez aliasu "@/"), jak confirm-token.ts.
import { normalizeImportPhone } from "../phone";
import type { ClientConsentChannel } from "./constants";

/** Kontakt karty klienta (kolumny `clients.phone` i `clients.email`). */
export type ConsentCardContact = { phone: string | null; email: string | null };

/** Prosty kształt adresu: coś przed i po jednej małpie, bez spacji. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

/**
 * Znormalizowany kontakt kanału albo `null` (brak kontaktu albo postać,
 * której nie da się jednoznacznie sprowadzić do numeru lub adresu).
 */
export function normalizeConsentContact(channel: ClientConsentChannel, raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (channel === "sms") return normalizeImportPhone(raw)?.e164 ?? null;
  const email = raw.trim().toLowerCase();
  return EMAIL_SHAPE.test(email) ? email : null;
}

/** Skrót znormalizowanego kontaktu (SHA-256, base64url, 43 znaki) albo `null`. */
export function consentContactHash(channel: ClientConsentChannel, raw: string | null | undefined): string | null {
  const normalized = normalizeConsentContact(channel, raw);
  return normalized === null ? null : createHash("sha256").update(normalized, "utf8").digest("base64url");
}

/** Kontakt karty dla kanału zgody (numer dla SMS, adres dla e-maila). */
export function cardContactFor(channel: ClientConsentChannel, card: ConsentCardContact): string | null {
  return channel === "sms" ? card.phone : card.email;
}

/**
 * Czy zgoda dotyczy kontaktu, który karta ma TERAZ. Warunek konieczny każdej
 * wysyłki z tej zgody (obok tego, że zgoda jest aktywna).
 *
 * `false`, gdy: zgoda nie ma kanału, wiersz nie ma skrótu (zapisany przed
 * migracją 0027 — nie wiadomo, czyj numer się zgodził), karta nie ma
 * poprawnego kontaktu tego kanału albo kontakt karty jest inny niż przy zgodzie.
 */
export function consentContactMatchesCard(
  consent: { channel: string | null; contactHash: string | null },
  card: ConsentCardContact
): boolean {
  if (consent.contactHash === null) return false;
  if (consent.channel !== "sms" && consent.channel !== "email") return false;
  const current = consentContactHash(consent.channel, cardContactFor(consent.channel, card));
  return current !== null && current === consent.contactHash;
}
