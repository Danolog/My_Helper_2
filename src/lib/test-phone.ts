/**
 * Numery testowe (E2E, seed, salon demo, ręczne testy). SMS na nie nigdy nie
 * wychodzi — `sendSms` blokuje je przed dostawcą, także z ustawionym kluczem dostawcy (JUSTSEND_APP_KEY, SMSAPI_TOKEN).
 *
 * +48 000 … — numer krajowy zaczynający się od 0 nie jest przydzielany
 * abonentom w PL, więc nawet bez blokady nie trafi do realnej osoby
 * (potwierdzenie: audyt bezpieczeństwa, review PR cleanup E2E).
 *
 * Czysty moduł bez zależności serwerowych — importują go testy Playwright.
 */

// Ścieżka względna (nie "@/"), żeby moduł ładował się też w Playwright.
import { normalizePolishPhoneNumber } from "./phone";

/** Numer do wpisywania w formularzach E2E (format jak z UI). */
export const TEST_PHONE = "+48 000 600 700";

/** Pula testowa: +48 000 600 700 … +48 000 600 899 (200 numerów), granice włącznie. */
const TEST_PHONE_PREFIX_E164 = "+48000600";
export const TEST_PHONE_RANGE = Object.freeze({ first: 700, last: 899 });

/**
 * Cała pula w E.164, rosnąco. Blokada SMS działa dla każdego numeru z puli.
 * Każdy telefon w seedach (`scripts/seed-test.ts`, `src/lib/server/system/seed.ts`,
 * `scripts/seed-demo-data.ts`) i w testach E2E (`tests/`) musi być w puli —
 * pilnuje tego `__tests__/lib/test-phone-literals.test.ts` (#75).
 *
 *   700 — formularze E2E (TEST_PHONE)
 *   701, 702 — klientki seeda (Maria, Joanna); 703 — trzecia klientka seeda API
 *   704 — telefon salonu w seedach; 705 — pracownik dodawany w E2E
 *   706–709 — wolne dla seed-test i E2E
 *   710 — salon demo; 720–899 — klientki salonu demo (scripts/seed-demo-data.ts)
 */
export const TEST_PHONE_NUMBERS: readonly string[] = Object.freeze(
  Array.from(
    { length: TEST_PHONE_RANGE.last - TEST_PHONE_RANGE.first + 1 },
    (_, i) => `${TEST_PHONE_PREFIX_E164}${TEST_PHONE_RANGE.first + i}`,
  ),
);

const TEST_PHONE_SET: ReadonlySet<string> = new Set(TEST_PHONE_NUMBERS);

/** Czy numer (w dowolnym formacie akceptowanym przez normalizację) jest testowy. */
export function isTestPhoneNumber(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const normalized = normalizePolishPhoneNumber(raw);
  return normalized !== null && TEST_PHONE_SET.has(normalized);
}
