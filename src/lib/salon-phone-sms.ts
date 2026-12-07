/**
 * Treść SMS do wysłania z telefonu salonu (link `sms:`) — czyste funkcje bez
 * zależności serwerowych, do użycia w komponencie klienta. Serwer MyHelper nic
 * tu nie wysyła: treść powstaje w przeglądarce personelu z danych, które
 * personel już widzi, a wiadomość wychodzi z telefonu salonu.
 *
 * Minimalizacja treści: tylko imię klienta, termin
 * (Europe/Warsaw), nazwa salonu i link do strony salonu z naszej domeny (bez
 * skracaczy). Bez nazwy usługi, pracownika i nazwiska — usługa może zdradzać
 * zdrowie (medycyna estetyczna).
 *
 * Polskie litery zostają (alfabet "polish" z `@/lib/sms-text`): wiadomość
 * wysyła telefon salonu, więc kodowanie UCS-2 nie kosztuje ani nas, ani salonu
 * więcej niż wiadomość bez ogonków. Nazwa salonu w cudzysłowie po „w salonie”
 * — bez odmiany nazwy własnej („w salonie „Salon Ewa””, nie „w Salon Ewa”).
 */
import { normalizePolishPhoneNumber } from "@/lib/phone";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { isValidSalonSlug, salonShortUrl } from "@/lib/salon-slug";
import { clientNameForSms, salonNameForSms, toPolishSmsText } from "@/lib/sms-text";

/**
 * Tryb SMS do klientów salonu (klucz `smsMode` w `salons.settings_json`):
 * - "phone": aplikacja przygotowuje treść, salon wysyła ją ze swojego telefonu
 *   (domyślnie — decyzja 30.11: 0 SMS w cenie planu, SMS-y wysyła salon),
 * - "off": wyłączony (salon wyłącza go świadomie w ustawieniach),
 * - "provider": SMS-y o wizytach wysyła serwer MyHelper przez dostawcę
 *   (JustSend), bez przycisków „wyślij z telefonu”. Działa tylko, gdy
 *   wysyłka przez dostawcę jest włączona (SMS_PROVIDER_ENABLED) i salon jest
 *   na liście operatora (SMS_PROVIDER_SALON_IDS) — do czasu pakietów SMS
 *   koszt idzie z konta MyHelper (`@/lib/sms-provider-mode`).
 */
export const SMS_MODES = ["off", "phone", "provider"] as const;

export type SmsMode = (typeof SMS_MODES)[number];

/**
 * Tryb salonu, który trybu nie zapisał (nowy salon, brak klucza). Bez migracji
 * i bez UPDATE: salon z zapisanym "off" zostaje przy "off".
 */
export const DEFAULT_SMS_MODE: SmsMode = "phone";

/**
 * Tryb, gdy wartości nie da się odczytać: nieznana wartość (np. zapis
 * z przyszłej wersji), zły typ albo błąd odczytu. Fail-closed — bez pewności
 * nie pokazujemy przycisków SMS.
 */
export const FALLBACK_SMS_MODE: SmsMode = "off";

/**
 * Tryb z zapisanych ustawień: brak klucza (undefined, także brak całego
 * settingsJson) → DEFAULT_SMS_MODE ("phone"); znana wartość → ona; każda inna
 * wartość, w tym jawne null → FALLBACK_SMS_MODE ("off").
 */
export function parseSmsMode(value: unknown): SmsMode {
  if (value === undefined) return DEFAULT_SMS_MODE;
  return SMS_MODES.find((mode) => mode === value) ?? FALLBACK_SMS_MODE;
}

/**
 * Tryb, według którego działa aplikacja: zapisany "provider", gdy wysyłka
 * przez dostawcę jest dla salonu niedostępna (flaga wyłączona, salon spoza
 * listy operatora albo zablokowany), działa jak "phone". Dostawca i tak nic
 * wtedy nie wyśle (`sendSms` sprawdza to samo), więc przyciski „wyślij
 * z telefonu” nie zdublują wiadomości, a klienci salonu nie zostają bez
 * przypomnień. Pozostałe tryby bez zmian.
 */
export function resolveSmsMode(stored: SmsMode, providerAvailable: boolean): SmsMode {
  return stored === "provider" && !providerAvailable ? "phone" : stored;
}

/**
 * Najdłuższa treść SMS z telefonu salonu (w znakach). Z polskimi literami
 * telefon wysyła wiadomość w UCS-2 (części po 67 znaków, sklejane przez
 * telefon odbiorcy), więc limit nie liczy segmentów — wysyłka z abonamentu
 * salonu nie kosztuje więcej za część. Limit trzyma treść krótką i czytelną
 * na jednym ekranie, a zarazem mieści typową wizytę z imieniem, nazwą salonu
 * i pełnym linkiem (150–180 znaków; przy limicie 160 imię często by odpadało).
 */
export const PHONE_SMS_MAX_LENGTH = 200;

/** Adres aplikacji, gdy `NEXT_PUBLIC_APP_URL` nie jest ustawiony (jak w `env.ts`). */
const DEFAULT_APP_ORIGIN = "http://localhost:3000";

/**
 * Hosty, dla których link może mieć `http://` (praca lokalna i E2E na
 * localhost). Poza nimi link w SMS musi zaczynać się od `https://`.
 */
const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * Najkrótsza skrócona nazwa salonu (z „...”), jaką warto zostawić w treści.
 * Krótszy fragment nic odbiorcy nie mówi — wtedy treść idzie bez nazwy.
 */
const MIN_SHORTENED_SALON_NAME = 10;

const ELLIPSIS = "...";

/** Dane wizyty do treści SMS z telefonu salonu. */
export interface PhoneSmsParams {
  /** Imię (albo imię i nazwisko) klienta; przechodzi przez `clientNameForSms`. */
  clientName: string | null | undefined;
  /** Nazwa salonu (tekst właściciela); przechodzi przez `salonNameForSms`. */
  salonName: string | null | undefined;
  /** Slug strony salonu `/s/<slug>`; brak albo zły slug = treść bez linku. */
  salonSlug: string | null | undefined;
  /** Termin wizyty; przy przeniesieniu — nowy termin. */
  startTime: Date;
  /**
   * Link „Twoja wizyta” (`<adres aplikacji>/w/<token>`) wydany przez serwer
   * dla tego SMS-a (tylko przy włączonej fladze VISIT_LINK_ENABLED). Gdy jest
   * poprawny, potwierdzenie, przypomnienie i zmiana terminu mają
   * „Twoja wizyta: <link>” zamiast linku do strony salonu. Brak albo zły
   * adres = treść jak bez flagi. Odwołanie przez salon zawsze ma link salonu.
   */
  visitLink?: string | null;
}

/** Fragmenty treści po przygotowaniu (puste = pominięte). */
interface SmsParts {
  greeting: string;
  salon: string;
  link: string;
  /** Link prowadzi na stronę „Twoja wizyta”, nie na stronę salonu. */
  visit?: boolean;
}

/** Składa treść szablonu z fragmentów; wynik przed normalizacją alfabetu. */
type TemplateFn = (parts: SmsParts, when: string) => string;

/**
 * Czy adres aplikacji nadaje się do linku w SMS: pełny adres `https://…`
 * (telefon odbiorcy rozpozna go jako link) albo `http://` tylko na
 * localhost. Adres bez schematu, z innym schematem albo nieparsowalny → false.
 */
export function isSmsLinkOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOCAL_HTTP_HOSTS.has(url.hostname);
}

/**
 * Link do strony salonu z naszej domeny (`NEXT_PUBLIC_APP_URL` + `/s/<slug>`)
 * albo null, gdy slug jest pusty lub niepoprawny albo adres aplikacji nie jest
 * pełnym adresem `https://` (`isSmsLinkOrigin`) — wtedy treść idzie bez
 * linku zamiast z adresem, którego telefon nie zamieni w link. Slug musi
 * spełniać regułę `isValidSalonSlug` — ta sama, którą egzekwuje baza — więc
 * do treści SMS nie trafi nic poza `[a-z0-9-]`.
 */
export function salonLinkForSms(slug: string | null | undefined): string | null {
  if (!slug || !isValidSalonSlug(slug)) return null;
  // Dostęp wprost do `process.env.NEXT_PUBLIC_APP_URL`: Next.js wstawia
  // wartość w kod klienta tylko przy takim zapisie.
  const origin = process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_ORIGIN;
  if (!isSmsLinkOrigin(origin)) return null;
  return salonShortUrl(origin, slug);
}

/** Token linku „Twoja wizyta”: dokładnie 22 znaki base64url. */
const VISIT_LINK_TOKEN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Link „Twoja wizyta” do treści SMS albo null. Przyjmuje wyłącznie adres
 * `<NEXT_PUBLIC_APP_URL>/w/<22 znaki base64url>` (nasza domena, bez
 * zapytania i fragmentu), więc do treści nie trafi nic poza tym kształtem.
 */
export function visitLinkForSms(link: string | null | undefined): string | null {
  if (!link) return null;
  const origin = (process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_ORIGIN).replace(/\/+$/, "");
  if (!isSmsLinkOrigin(origin)) return null;
  const prefix = `${origin}/w/`;
  if (!link.startsWith(prefix)) return null;
  return VISIT_LINK_TOKEN.test(link.slice(prefix.length)) ? link : null;
}

/**
 * Link `sms:` otwierający aplikację SMS z numerem i treścią albo null, gdy
 * numer nie jest poprawnym numerem PL. Format `sms:<E.164>?&body=<treść>`
 * (RFC 5724): Android czyta pole `body` z zapytania (puste pierwsze pole jest
 * ignorowane), iOS czyta `&body=`. Treść kodowana `encodeURIComponent`
 * (spacja jako `%20`, `&`, `?`, `#` i `%` zakodowane), więc nie rozbije
 * linku ani nie doda własnych pól.
 */
export function buildSmsHref(phone: string | null | undefined, body: string): string | null {
  const e164 = phone ? normalizePolishPhoneNumber(phone) : null;
  if (!e164) return null;
  return `sms:${e164}?&body=${encodeURIComponent(body)}`;
}

/**
 * Termin wizyty na zegarze salonu: dzień tygodnia, dzień i miesiąc słownie
 * oraz godzina — jak w szablonach `sms.ts` (bez roku, który przy wizycie
 * w najbliższych dniach tylko zabiera miejsce).
 */
function formatWhen(startTime: Date): string {
  const date = formatSalonDate(startTime, { weekday: "long", day: "numeric", month: "long" });
  return `${date}, godz. ${formatSalonTime(startTime)}`;
}

/** Nazwa ucięta do `max` znaków razem z „...”; za krótka po ucięciu → "". */
function shortenSalonName(name: string, max: number): string {
  if (max < MIN_SHORTENED_SALON_NAME) return "";
  return `${name.slice(0, max - ELLIPSIS.length).trimEnd()}${ELLIPSIS}`;
}

/** Przedrostek nazwy salonu w treści („wizyta w salonie „<salon>””). */
const SALON_PREFIX = " w salonie „";

/** Zamknięcie cudzysłowu po nazwie salonu. */
const SALON_SUFFIX = "”";

/** Fragment „ w salonie „<salon>”” albo pusty napis. */
function salonPart(salon: string): string {
  return salon ? `${SALON_PREFIX}${salon}${SALON_SUFFIX}` : "";
}

/**
 * Fragment „ Strona salonu: <link>” albo pusty napis. Podpis neutralny: link
 * prowadzi na stronę salonu, nie na wizytę (nie może sugerować szczegółów tej
 * wizyty), a SMS transakcyjny nie wzywa do kolejnej rezerwacji.
 */
function linkPart(link: string, visit = false): string {
  if (!link) return "";
  return visit ? ` Twoja wizyta: ${link}` : ` Strona salonu: ${link}`;
}

/**
 * Treść szablonu mieszcząca się w limicie PHONE_SMS_MAX_LENGTH.
 * Przy najdłuższych danych (imię 30, salon 40, slug 50 znaków) całość się nie
 * mieści, więc fragmenty odpadają po kolei, od najmniej potrzebnego:
 * 1. powitanie (imię),
 * 2. nazwa salonu skrócona do wolnego miejsca, potem bez nazwy (link i tak
 *    prowadzi na stronę salonu),
 * 3. link — i z powrotem pełne fragmenty bez linku (gdy adres aplikacji jest
 *    tak długi, że sam link nie mieści się z terminem).
 * Ostatni wariant (sam termin) zawsze się mieści.
 */
function fitToSegment(template: TemplateFn, params: PhoneSmsParams, allowVisitLink = false): string {
  const when = formatWhen(params.startTime);
  const name = clientNameForSms(params.clientName ?? "", "polish");
  const greeting = name ? `${name}, ` : "";
  const salon = salonNameForSms(params.salonName, "polish");
  const visitLink = allowVisitLink ? visitLinkForSms(params.visitLink) : null;
  const visit = visitLink !== null;
  const link = visitLink ?? salonLinkForSms(params.salonSlug) ?? "";

  const render = (parts: SmsParts) => toPolishSmsText(template(parts, when));
  const fits = (text: string) => text.length <= PHONE_SMS_MAX_LENGTH;

  for (const linkText of link ? [link, ""] : [""]) {
    const candidates: SmsParts[] = [
      { greeting, salon, link: linkText, visit },
      { greeting: "", salon, link: linkText, visit },
    ];
    if (salon) {
      // Miejsce na nazwę = limit minus treść bez nazwy i bez „ w salonie „…””.
      const withoutSalon = render({ greeting: "", salon: "", link: linkText, visit });
      const room =
        PHONE_SMS_MAX_LENGTH - withoutSalon.length - SALON_PREFIX.length - SALON_SUFFIX.length;
      const shortened = shortenSalonName(salon, room);
      if (shortened && shortened.length < salon.length) {
        candidates.push({ greeting: "", salon: shortened, link: linkText, visit });
      }
      candidates.push({ greeting: "", salon: "", link: linkText, visit });
    }
    for (const parts of candidates) {
      const text = render(parts);
      if (fits(text)) return text;
    }
  }
  return render({ greeting: "", salon: "", link: "" });
}

/** Przypomnienie o wizycie (np. dzień przed). */
export function buildPhoneReminderSms(params: PhoneSmsParams): string {
  return fitToSegment(
    (p, when) => `Przypomnienie: ${p.greeting}wizyta${salonPart(p.salon)}: ${when}.${linkPart(p.link, p.visit)}`,
    params,
    true
  );
}

/** Potwierdzenie rezerwacji. */
export function buildPhoneConfirmationSms(params: PhoneSmsParams): string {
  return fitToSegment(
    (p, when) =>
      `Potwierdzenie rezerwacji: ${p.greeting}wizyta${salonPart(p.salon)}: ${when}.${linkPart(p.link, p.visit)}`,
    params,
    true
  );
}

/** Odwołanie wizyty przez salon. */
export function buildPhoneCancelledSms(params: PhoneSmsParams): string {
  return fitToSegment(
    (p, when) =>
      `Odwołanie: ${p.greeting}wizyta${salonPart(p.salon)} (${when}) została odwołana.${linkPart(p.link)}`,
    params
  );
}

/** Przeniesienie wizyty przez salon; `startTime` to nowy termin. */
export function buildPhoneRescheduledSms(params: PhoneSmsParams): string {
  return fitToSegment(
    (p, when) =>
      `Zmiana terminu: ${p.greeting}wizyta${salonPart(p.salon)} – nowy termin: ${when}.${linkPart(p.link, p.visit)}`,
    params,
    true
  );
}
