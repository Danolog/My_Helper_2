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
 * klauzuli salonu). Edycji w panelu jeszcze nie ma — do tego czasu żaden
 * salon nie ma adresu i pole zgody jest niewidoczne także przy włączonej
 * fladze CONSENT_REGISTRY.
 *
 * Plik bez zależności serwerowych (czyta go też przeglądarka).
 */

/** Klucz adresu klauzuli salonu w `salons.settingsJson`. */
export const SALON_PRIVACY_NOTICE_KEY = "privacyNoticeUrl";

/** Najdłuższy przyjmowany adres (dłuższy to raczej śmieci niż link do dokumentu). */
const MAX_NOTICE_URL_LENGTH = 2048;

/**
 * Adres klauzuli salonu albo `null`. Tylko bezwzględny adres `https:` bez
 * danych logowania w adresie: wartość trafia do `href` na stronie rezerwacji,
 * więc `javascript:`, `data:` czy `http:` odpadają.
 */
export function parseSalonPrivacyNoticeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_NOTICE_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  return url.toString();
}
