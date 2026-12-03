/**
 * Treść SMS do wysłania z telefonu salonu (link `sms:`) — czyste funkcje bez
 * zależności serwerowych, do użycia w komponencie klienta. Serwer MyHelper nic
 * tu nie wysyła: treść powstaje w przeglądarce personelu z danych, które
 * personel już widzi, a wiadomość wychodzi z telefonu salonu.
 *
 * Minimalizacja treści: tylko imię klienta, termin
 * (Europe/Warsaw), nazwa salonu i link do strony salonu z naszej domeny (bez
 * skracaczy). Bez nazwy usługi, pracownika i nazwiska — usługa może zdradzać
 * zdrowie (medycyna estetyczna). Bez treści marketingowych. Te same szablony
 * przejmie później wysyłka przez dostawcę, stąd GSM-7 bez ogonków.
 */
import { normalizePolishPhoneNumber } from "@/lib/phone";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { isValidSalonSlug, salonShortUrl } from "@/lib/salon-slug";
import { clientNameForSms, salonNameForSms, toGsm7Basic } from "@/lib/sms-text";

/**
 * Tryb SMS do klientów salonu (klucz `smsMode` w `salons.settings_json`):
 * - "phone": aplikacja przygotowuje treść, salon wysyła ją ze swojego telefonu
 *   (domyślnie — decyzja 30.11: 0 SMS w cenie planu, SMS-y wysyła salon),
 * - "off": wyłączony (salon wyłącza go świadomie w ustawieniach).
 * Wysyłki przez dostawcę dziś nie ma (regulamin pkt 12.4, bramka
 * SMS_PROVIDER_ENABLED w `@/lib/sms`); jej wartość dojdzie razem z nią.
 */
export const SMS_MODES = ["off", "phone"] as const;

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

/** Jeden segment SMS w podstawowej tabeli GSM-7. */
export const PHONE_SMS_MAX_LENGTH = 160;

/** Adres aplikacji, gdy `NEXT_PUBLIC_APP_URL` nie jest ustawiony (jak w `env.ts`). */
const DEFAULT_APP_ORIGIN = "http://localhost:3000";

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
}

/** Fragmenty treści po przygotowaniu (puste = pominięte). */
interface SmsParts {
  greeting: string;
  salon: string;
  link: string;
}

/** Składa treść szablonu z fragmentów; wynik przed normalizacją GSM-7. */
type TemplateFn = (parts: SmsParts, when: string) => string;

/**
 * Link do strony salonu z naszej domeny (`NEXT_PUBLIC_APP_URL` + `/s/<slug>`)
 * albo null, gdy slug jest pusty lub niepoprawny. Slug musi spełniać regułę
 * `isValidSalonSlug` — ta sama, którą egzekwuje baza — więc do treści SMS nie
 * trafi nic poza `[a-z0-9-]`.
 */
export function salonLinkForSms(slug: string | null | undefined): string | null {
  if (!slug || !isValidSalonSlug(slug)) return null;
  // Dostęp wprost do `process.env.NEXT_PUBLIC_APP_URL`: Next.js wstawia
  // wartość w kod klienta tylko przy takim zapisie.
  const origin = process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_ORIGIN;
  return salonShortUrl(origin, slug);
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

/** Przedrostek nazwy salonu w treści („wizyta w <salon>”). */
const SALON_PREFIX = " w ";

/** Fragment „ w <salon>” albo pusty napis. */
function salonPart(salon: string): string {
  return salon ? `${SALON_PREFIX}${salon}` : "";
}

/** Fragment „ Szczegóły: <link>” albo pusty napis. */
function linkPart(link: string): string {
  return link ? ` Szczegóły: ${link}` : "";
}

/**
 * Treść szablonu mieszcząca się w jednym segmencie (PHONE_SMS_MAX_LENGTH).
 * Przy najdłuższych danych (imię 30, salon 40, slug 50 znaków) całość się nie
 * mieści, więc fragmenty odpadają po kolei, od najmniej potrzebnego:
 * 1. powitanie (imię),
 * 2. nazwa salonu skrócona do wolnego miejsca, potem bez nazwy (link i tak
 *    prowadzi na stronę salonu),
 * 3. link — i z powrotem pełne fragmenty bez linku (gdy adres aplikacji jest
 *    tak długi, że sam link nie mieści się z terminem).
 * Ostatni wariant (sam termin) zawsze się mieści.
 */
function fitToSegment(template: TemplateFn, params: PhoneSmsParams): string {
  const when = formatWhen(params.startTime);
  const name = clientNameForSms(params.clientName ?? "");
  const greeting = name ? `${name}, ` : "";
  const salon = salonNameForSms(params.salonName);
  const link = salonLinkForSms(params.salonSlug) ?? "";

  const render = (parts: SmsParts) => toGsm7Basic(template(parts, when));
  const fits = (text: string) => text.length <= PHONE_SMS_MAX_LENGTH;

  for (const linkText of link ? [link, ""] : [""]) {
    const candidates: SmsParts[] = [
      { greeting, salon, link: linkText },
      { greeting: "", salon, link: linkText },
    ];
    if (salon) {
      // Miejsce na nazwę = limit minus treść bez nazwy i bez „ w ”.
      const withoutSalon = render({ greeting: "", salon: "", link: linkText });
      const room = PHONE_SMS_MAX_LENGTH - withoutSalon.length - SALON_PREFIX.length;
      const shortened = shortenSalonName(salon, room);
      if (shortened && shortened.length < salon.length) {
        candidates.push({ greeting: "", salon: shortened, link: linkText });
      }
      candidates.push({ greeting: "", salon: "", link: linkText });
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
    (p, when) => `Przypomnienie: ${p.greeting}wizyta${salonPart(p.salon)}: ${when}.${linkPart(p.link)}`,
    params
  );
}

/** Potwierdzenie rezerwacji. */
export function buildPhoneConfirmationSms(params: PhoneSmsParams): string {
  return fitToSegment(
    (p, when) =>
      `Potwierdzenie rezerwacji: ${p.greeting}wizyta${salonPart(p.salon)}: ${when}.${linkPart(p.link)}`,
    params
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
      `Zmiana terminu: ${p.greeting}wizyta${salonPart(p.salon)} - nowy termin: ${when}.${linkPart(p.link)}`,
    params
  );
}
