import { z } from "zod";

/**
 * Miasto i dzielnica salonu (kolumny `salons.city` i `salons.district`, migracja 0037).
 * Dane pod przyszły przewodnik po mieście: dziś salon wpisuje je w ustawieniach (i miasto
 * w kreatorze), a wizytówka pokazuje je przy adresie. Katalog salonów nie czyta tych pól.
 *
 * Jedna reguła dla formularza i API: przycięcie brzegów, jedna spacja między słowami,
 * myślnik bez spacji wokół („Bielsko - Biała” → „Bielsko-Biała”), wielka pierwsza litera.
 * Reszty nazwy nie zmieniamy (`Nowe Miasto` i `Nowe miasto` zostają, jak je wpisano;
 * `Kędzierzyn-Koźle` nie traci wielkiej litery po myślniku). Pusty wpis = brak wartości (null).
 * Plik bez zależności serwerowych: czyta go też panel.
 *
 * Limity długości odpowiadają CHECK-om w bazie (`salons_city_format`, `salons_district_format`);
 * baza pilnuje tylko długości i braku spacji na brzegach, znaki sprawdza aplikacja.
 */

export const SALON_CITY_MIN_LENGTH = 2;
export const SALON_CITY_MAX_LENGTH = 60;
export const SALON_DISTRICT_MIN_LENGTH = 2;
export const SALON_DISTRICT_MAX_LENGTH = 80;

/**
 * Górna granica surowego wpisu przed normalizacją: zapas na spacje, które normalizacja
 * zwija, a jednocześnie bariera przed bardzo długą treścią w żądaniu.
 */
const RAW_INPUT_MAX_LENGTH = 200;

export const SALON_CITY_INVALID_MESSAGE = `Miasto: od ${SALON_CITY_MIN_LENGTH} do ${SALON_CITY_MAX_LENGTH} znaków, litery, spacje i myślniki.`;
export const SALON_DISTRICT_INVALID_MESSAGE = `Dzielnica: od ${SALON_DISTRICT_MIN_LENGTH} do ${SALON_DISTRICT_MAX_LENGTH} znaków, litery, cyfry, spacje i myślniki.`;

/**
 * Dozwolone znaki: litery dowolnego alfabetu (z polskimi), cyfry (dzielnice typu
 * „Osiedle 1000-lecia”), spacja, myślnik, kropka („Św.”), apostrof i nawiasy.
 * Pierwszy znak to litera albo cyfra, ostatni nie jest spacją ani myślnikiem.
 */
const PLACE_NAME_PATTERN = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} .'’()-]*[\p{L}\p{M}\p{N}.)])?$/u;
const HAS_LETTER = /\p{L}/u;

/** Łączniki, które autokorekta wstawia zamiast zwykłego myślnika (‐ ‑ ‒ – — ―). */
const DASH_VARIANTS = /[\u{2010}-\u{2015}]/gu;

/**
 * Nazwa miejsca po normalizacji albo null, gdy po przycięciu nic nie zostaje.
 * Nie sprawdza poprawności: to robi `isValidSalonPlaceName` (i schemat Zod niżej).
 */
export function normalizeSalonPlaceName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const collapsed = input
    .normalize("NFC")
    .replace(DASH_VARIANTS, "-")
    .replace(/\s+/g, " ")
    .replace(/ ?- ?/g, "-")
    .trim();
  if (collapsed === "") return null;
  return collapsed.charAt(0).toLocaleUpperCase("pl-PL") + collapsed.slice(1);
}

/** Czy znormalizowana nazwa mieści się w limitach i ma tylko dozwolone znaki. */
export function isValidSalonPlaceName(
  value: string,
  minLength: number,
  maxLength: number
): boolean {
  const length = [...value].length;
  return (
    length >= minLength &&
    length <= maxLength &&
    PLACE_NAME_PATTERN.test(value) &&
    HAS_LETTER.test(value)
  );
}

/**
 * Pole schematu: pominięte = bez zmian (zapis częściowy), null albo pusty napis = null,
 * inny napis po normalizacji musi przejść `isValidSalonPlaceName`. W `data` z parseBody
 * leży wartość po normalizacji, gotowa do zapisu.
 */
function placeNameField(minLength: number, maxLength: number, message: string) {
  return z
    .string({ message })
    .max(RAW_INPUT_MAX_LENGTH, { message })
    .transform(normalizeSalonPlaceName)
    .refine((value) => value === null || isValidSalonPlaceName(value, minLength, maxLength), {
      message,
    })
    .nullable()
    .optional();
}

export const salonCityField = placeNameField(
  SALON_CITY_MIN_LENGTH,
  SALON_CITY_MAX_LENGTH,
  SALON_CITY_INVALID_MESSAGE
);
export const salonDistrictField = placeNameField(
  SALON_DISTRICT_MIN_LENGTH,
  SALON_DISTRICT_MAX_LENGTH,
  SALON_DISTRICT_INVALID_MESSAGE
);

/**
 * Czy tekst zawiera frazę jako całe słowa (granica: nie-litera i nie-cyfra), bez względu
 * na wielkość liter. Dzięki temu „Bytom” nie pasuje do „ul. Bytomska 3”, a pasuje do
 * „41-900 Bytom”. Własna granica zamiast \b, bo \b nie rozpoznaje polskich liter.
 * Granica z przodu to grupa, nie lookbehind: ten kod działa w przeglądarce klienta, a Safari
 * starsze niż 16.4 rzuca SyntaxError przy tworzeniu wyrażenia z lookbehind.
 */
function containsWholeWords(text: string, phrase: string): boolean {
  const escaped = phrase
    .toLocaleLowerCase("pl-PL")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/ +/g, "\\s+");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(
    text.toLocaleLowerCase("pl-PL")
  );
}

/**
 * Miejscowość do wizytówki: „Dzielnica, Miasto”, samo miasto albo sama dzielnica.
 * Miasto pomijamy, gdy adres już je zawiera (adres bywa wpisany z miastem, np.
 * „ul. Kwiatowa 15, 70-001 Szczecin”), żeby wizytówka nie powtarzała nazwy.
 * null, gdy nie ma czego pokazać.
 */
export function formatSalonLocality(
  city: string | null | undefined,
  district: string | null | undefined,
  address?: string | null
): string | null {
  const cityInAddress = !!city && !!address && containsWholeWords(address, city);
  const parts = [district || null, cityInAddress ? null : city || null].filter(
    (part): part is string => !!part
  );
  return parts.length > 0 ? parts.join(", ") : null;
}
