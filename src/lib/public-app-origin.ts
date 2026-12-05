import { useSyncExternalStore } from "react";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/**
 * Jedno źródło adresu publicznego dla linku do wizytówki i kodu QR: zmienna
 * `NEXT_PUBLIC_APP_URL` wstawiana w kod przy budowie. Nigdy adres strony, na
 * której właśnie jest panel — podgląd albo inna domena dałyby na wydruku
 * kod QR z niewłaściwym adresem.
 *
 * Kod serwerowy (robots, sitemap, checkout) korzysta dalej z `getClientEnv()`
 * / `env.ts` z domyślnym localhost — ten moduł jest dla UI z linkiem i QR.
 */

/**
 * Hosty, dla których dopuszczamy adres lokalny (praca lokalna i E2E). Ten sam
 * zbiór co `LOCAL_HTTP_HOSTS` w `salon-phone-sms.ts` — zmiana tu wymaga
 * zmiany tam.
 */
const LOCAL_APP_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

/** Komunikat zamiast linku i kodu QR, gdy adres publiczny jest pusty albo niepoprawny. */
export const PUBLIC_LINK_UNAVAILABLE_MESSAGE =
  `Link do wizytówki jest teraz niedostępny. To błąd po naszej stronie, nie Twojej. Napisz do nas na ${SUPPORT_CONTACT}, naprawimy to.`;

/**
 * Adres publiczny (`protokół://host[:port]`, bez ścieżki i ukośnika) albo null.
 *
 * - pusty, nie-adres albo protokół inny niż http/https → null;
 * - host lokalny (localhost, 127.0.0.1) → tylko gdy strona też jest na hoście
 *   lokalnym (`pageHostname`); na serwerze (`null`) i na hostingu → null;
 * - każdy inny host → wymagany https.
 *
 * Ścieżka, zapytanie i fragment w zmiennej są pomijane.
 */
export function resolvePublicAppOrigin(raw: string | undefined, pageHostname: string | null): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (LOCAL_APP_HOSTS.has(url.hostname)) {
    return pageHostname !== null && LOCAL_APP_HOSTS.has(pageHostname) ? url.origin : null;
  }
  return url.protocol === "https:" ? url.origin : null;
}

/**
 * Adres publiczny aplikacji albo null. Dostęp wprost do
 * `process.env.NEXT_PUBLIC_APP_URL`: Next.js wstawia wartość w kod klienta
 * tylko przy takim zapisie (nie przez `getClientEnv()`, który ma domyślny
 * localhost i rzuca wyjątek).
 */
export function getPublicAppOrigin(): string | null {
  return resolvePublicAppOrigin(
    process.env.NEXT_PUBLIC_APP_URL,
    typeof window === "undefined" ? null : window.location.hostname,
  );
}

const subscribeNever = () => () => {};
const readServerOrigin = () => undefined;

/**
 * Adres publiczny w komponencie: `undefined` na serwerze i przy hydratacji
 * (jeszcze nie wiadomo — bez linku i bez komunikatu), potem wynik
 * `getPublicAppOrigin()`: adres albo null (brak adresu — komunikat).
 */
export function usePublicAppOrigin(): string | null | undefined {
  return useSyncExternalStore<string | null | undefined>(subscribeNever, getPublicAppOrigin, readServerOrigin);
}
