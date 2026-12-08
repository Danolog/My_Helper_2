/**
 * Informacja salonu o przetwarzaniu danych (klauzula z art. 13 RODO) przy
 * polu zgody na wiadomości o wolnych terminach (W3 rejestru zgód).
 *
 * Za te wiadomości administratorem jest salon, więc odnośnik przy polu zgody
 * musi prowadzić do informacji SALONU (wzór klauzuli salonu), nie do polityki
 * prywatności MyHelper. Treść `okienka.zgoda.v1` zawiera ten odnośnik, więc
 * bez niego pole się nie pokazuje, a serwer nie zapisuje zgody: inaczej
 * w rejestrze leżałaby wersja v1 dla innej treści, niż klient zobaczył.
 *
 * Miejsce: `salons.settingsJson.privacyNoticeUrl` (adres https opublikowanej
 * klauzuli salonu). Właściciel wpisuje go w panelu (Ustawienia → Dane salonu,
 * zapis przez PUT /api/salons/[id]); salon bez adresu nie pokazuje pola zgody
 * także przy włączonej fladze CONSENT_REGISTRY.
 *
 * Plik bez zależności serwerowych (czyta go też przeglądarka).
 */

/** Klucz adresu klauzuli salonu w `salons.settingsJson`. */
export const SALON_PRIVACY_NOTICE_KEY = "privacyNoticeUrl";

/** Komunikat przy adresie, którego `parseSalonPrivacyNoticeUrl` nie przyjmuje (panel i API). */
export const SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE =
  "Podaj pełny adres strony zaczynający się od https://";

/**
 * Komunikat przy adresie strony informacji przygotowanej przez MyHelper (`/salons/<id>/klauzula`).
 * Tej strony nie wpisuje się jako własnego adresu: wycofanie akceptacji albo wygaśnięcie dostępu
 * musi ją zdejmować, a zapisana tu kopia adresu by jej nie zdjęła.
 */
export const SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE =
  "To adres informacji przygotowanej przez MyHelper. Nie wpisuj go tutaj: kliknij „Używam klauzuli przygotowanej przez MyHelper” poniżej.";

/** Najdłuższy przyjmowany adres (dłuższy to raczej śmieci niż link do dokumentu). */
export const SALON_PRIVACY_NOTICE_URL_MAX_LENGTH = 2048;

/**
 * Adres klauzuli salonu albo `null`. Tylko bezwzględny adres `https:` bez
 * danych logowania w adresie: wartość trafia do `href` na stronie rezerwacji,
 * więc `javascript:`, `data:` czy `http:` odpadają.
 */
export function parseSalonPrivacyNoticeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > SALON_PRIVACY_NOTICE_URL_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (isHostedSalonNoticePath(url.pathname)) return null;
  return url.toString();
}

/**
 * Czy ścieżka prowadzi do strony informacji przygotowanej przez MyHelper
 * (`/salons/<id>/klauzula`). Sprawdzamy samą ścieżkę, bez domeny: aplikacja bywa
 * dostępna pod kilkoma adresami, a własna strona salonu o takiej ścieżce to rzadkość,
 * więc odrzucenie jest bezpieczniejsze niż przepuszczenie.
 */
export function isHostedSalonNoticePath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Zostaje ścieżka w postaci z adresu.
  }
  return /^\/salons\/[^/]+\/klauzula\/*$/i.test(path.replace(/\/{2,}/g, "/"));
}

/**
 * Komunikat błędu wpisanego adresu informacji albo null, gdy adres można zapisać
 * (pusty = usunięcie). Ta sama reguła w panelu i w schemacie PUT /api/salons/[id].
 */
export function salonPrivacyNoticeUrlError(value: string | null | undefined): string | null {
  if (value == null || value.trim() === "") return null;
  if (parseSalonPrivacyNoticeUrl(value) !== null) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && isHostedSalonNoticePath(url.pathname)) {
      return SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE;
    }
  } catch {
    // Nie adres: komunikat ogólny.
  }
  return SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE;
}
