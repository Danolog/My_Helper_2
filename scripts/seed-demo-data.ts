/**
 * Dane salonu demo „Pracownia Urody Lena” jako czysta funkcja daty odniesienia.
 *
 * Bez połączenia z bazą i bez efektów ubocznych: ten sam wynik dla tej samej
 * daty (bez losowania), więc testy jednostkowe sprawdzają dokładnie to, co
 * zapisze seed (`scripts/seed-demo.ts`, zapis w `scripts/seed-demo-write.ts`).
 *
 * Zakres: 6 miesięcy historii i 14 dni do przodu, liczone od dnia odniesienia
 * w strefie salonu (Europe/Warsaw). Tyle potrzebuje asystent AI: okna 30 dni,
 * 30–60 dni (porównanie) i 60 dni (nieaktywne klientki), a raporty miesięczne
 * mają z czego policzyć trend.
 *
 * Gwarancje (pilnuje `__tests__/scripts/seed-demo-data.test.ts`):
 * - wizyty jednej pracownicy nie nachodzą na siebie (EXCLUDE appointments_no_overlap)
 *   i mieszczą się w jej grafiku danego dnia;
 * - klientki nie mają adresów e-mail, a każdy telefon pochodzi z puli
 *   TEST_PHONE_NUMBERS (`sendSms` blokuje ją przed dostawcą);
 * - wizyty jednej klientki też nie nachodzą na siebie (u różnych pracownic);
 * - w niedziele i polskie święta ustawowe salon jest zamknięty (`isPolishPublicHoliday`);
 * - wizyta trwająca w chwili seeda jest umówiona, nie zakończona;
 * - „zgubione” klientki nie mają żadnej wizyty w ostatnich 60 dniach ani w przyszłości.
 */

import type {
  appointments,
  clients,
  employeeServices,
  employees,
  products,
  promotions,
  reviews,
  salons,
  serviceCategories,
  serviceProducts,
  services,
  workSchedules,
} from "../src/lib/schema";
import { TEST_PHONE_NUMBERS } from "../src/lib/test-phone";
import {
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_NAME,
  DEMO_OWNER_USER_ID,
  DEMO_SALON_ID,
  DEMO_SALON_NAME,
  DEMO_SALON_SLUG,
} from "./seed-demo-constants";

// ---------------------------------------------------------------------------
// Zakres czasu
// ---------------------------------------------------------------------------

export const DEMO_TIME_ZONE = "Europe/Warsaw";
/** Ok. 6 miesięcy historii (26 tygodni). */
export const DEMO_HISTORY_DAYS = 182;
export const DEMO_FUTURE_DAYS = 14;
/** Próg „nieaktywnej” klientki w asystencie AI (src/lib/ai/business/alerts.ts). */
export const DEMO_INACTIVE_AFTER_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Stałe identyfikatory (idempotencja). Prefiks d… odróżnia dane demo od seed-test.
// ---------------------------------------------------------------------------

/** Rodzaj wiersza → dwie cyfry szesnastkowe w ostatnim członie UUID. */
const ID_KIND = {
  employee: 0x01,
  category: 0x02,
  service: 0x03,
  employeeService: 0x04,
  schedule: 0x05,
  client: 0x06,
  appointment: 0x07,
  review: 0x08,
  subscription: 0x09,
  product: 0x0a,
  serviceProduct: 0x0b,
  promotion: 0x0c,
} as const;

function demoId(kind: number, n: number): string {
  return `00000000-0000-4000-8000-d${kind.toString(16).padStart(2, "0")}${n.toString(16).padStart(9, "0")}`;
}

export const DEMO_SUBSCRIPTION_ID = demoId(ID_KIND.subscription, 1);

// ---------------------------------------------------------------------------
// Telefony: wyłącznie z puli testowej (src/lib/test-phone.ts, +48 000 600 700–899).
//   710 — salon, 720–899 — klientki (najwyżej 180). 700–709 zostają dla seed-test i E2E.
// ---------------------------------------------------------------------------

const SALON_PHONE_POOL_INDEX = 10; // +48 000 600 710
const FIRST_CLIENT_PHONE_POOL_INDEX = 20; // +48 000 600 720

function poolPhone(index: number): string {
  const phone = TEST_PHONE_NUMBERS[index];
  if (!phone) throw new Error(`[seed-demo-data] Poza pulą numerów testowych: indeks ${index}`);
  return displayPhone(phone);
}

/** E.164 "+48000600720" → "+48 000 600 720", jak numery wpisywane w panelu. */
function displayPhone(e164: string): string {
  return e164.replace(/^\+48(\d{3})(\d{3})(\d{3})$/, "+48 $1 $2 $3");
}

// ---------------------------------------------------------------------------
// Katalog salonu (fikcyjny)
// ---------------------------------------------------------------------------

type CategoryKey = "hair" | "nails" | "beauty";

const CATEGORIES: { key: CategoryKey; name: string }[] = [
  { key: "hair", name: "Fryzjerstwo" },
  { key: "nails", name: "Paznokcie" },
  { key: "beauty", name: "Kosmetyka" },
];

// basePrice w złotych (numeric(10,2) w schemacie), baseDuration w minutach.
const SERVICES: { category: CategoryKey; name: string; basePrice: string; baseDuration: number }[] = [
  { category: "hair", name: "Strzyżenie damskie", basePrice: "90", baseDuration: 60 },
  { category: "hair", name: "Koloryzacja całościowa", basePrice: "220", baseDuration: 120 },
  { category: "hair", name: "Modelowanie i układanie", basePrice: "70", baseDuration: 45 },
  { category: "hair", name: "Balayage", basePrice: "380", baseDuration: 150 },
  { category: "hair", name: "Rytuał odbudowy włosów", basePrice: "120", baseDuration: 45 },
  { category: "hair", name: "Tonowanie koloru", basePrice: "150", baseDuration: 60 },
  { category: "nails", name: "Manicure hybrydowy", basePrice: "110", baseDuration: 60 },
  { category: "nails", name: "Pedicure klasyczny", basePrice: "130", baseDuration: 60 },
  { category: "nails", name: "Przedłużanie paznokci żelem", basePrice: "180", baseDuration: 90 },
  { category: "nails", name: "Uzupełnienie żelu", basePrice: "150", baseDuration: 75 },
  { category: "nails", name: "Manicure klasyczny", basePrice: "70", baseDuration: 45 },
  { category: "beauty", name: "Oczyszczanie wodorowe twarzy", basePrice: "190", baseDuration: 60 },
  { category: "beauty", name: "Henna brwi i rzęs", basePrice: "60", baseDuration: 30 },
  { category: "beauty", name: "Lifting rzęs", basePrice: "150", baseDuration: 60 },
  { category: "beauty", name: "Peeling kawitacyjny", basePrice: "140", baseDuration: 45 },
];

/** Godziny pracy w minutach od północy; [początek, koniec). */
type Shift = readonly [start: number, end: number];
const WEEKDAY_EARLY: Shift = [9 * 60, 17 * 60];
const WEEKDAY_LATE: Shift = [10 * 60, 18 * 60];
const SATURDAY: Shift = [9 * 60, 14 * 60];

// Pierwsza to właścicielka (konto Better Auth). Grafik pn–pt + sobota krócej; niedziela wolna.
const EMPLOYEES: {
  firstName: string;
  lastName: string;
  color: string;
  role: string;
  categories: readonly CategoryKey[];
  weekday: Shift;
  isOwner: boolean;
}[] = [
  { firstName: "Lena", lastName: "Wiśniewska", color: "#c2410c", role: "owner", categories: ["hair"], weekday: WEEKDAY_EARLY, isOwner: true },
  { firstName: "Zofia", lastName: "Żurawska", color: "#0f766e", role: "employee", categories: ["nails"], weekday: WEEKDAY_LATE, isOwner: false },
  { firstName: "Małgorzata", lastName: "Kołodziej", color: "#7c3aed", role: "employee", categories: ["beauty"], weekday: WEEKDAY_EARLY, isOwner: false },
  { firstName: "Oliwia", lastName: "Kubiak", color: "#be185d", role: "employee", categories: ["nails", "hair"], weekday: WEEKDAY_LATE, isOwner: false },
];

function shiftFor(employeeIndex: number, dayOfWeekNo: number): Shift | null {
  const emp = EMPLOYEES[employeeIndex];
  if (!emp || dayOfWeekNo === 0) return null; // niedziela wolna
  return dayOfWeekNo === 6 ? SATURDAY : emp.weekday;
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// Imiona i nazwiska fikcyjne, składane z dwóch list (bez prawdziwych osób z adresami).
const FIRST_NAMES = [
  "Agnieszka", "Katarzyna", "Magdalena", "Joanna", "Barbara", "Ewa", "Małgorzata", "Aleksandra",
  "Monika", "Dorota", "Natalia", "Paulina", "Weronika", "Justyna", "Iwona", "Łucja", "Halina",
  "Żaneta", "Anna", "Marta", "Karolina", "Julia", "Zuzanna", "Wiktoria", "Beata", "Renata",
  "Sylwia", "Kinga", "Emilia", "Alicja",
];
const LAST_NAMES = [
  "Dąbrowska", "Wójcik", "Kamińska", "Zielińska", "Szymańska", "Woźniak", "Kozłowska", "Jankowska",
  "Mazur", "Krawczyk", "Piotrowska", "Grabowska", "Pawłowska", "Michalska", "Król", "Wieczorek",
  "Jabłońska", "Nowakowska", "Adamczyk", "Dudek", "Zając", "Wróbel", "Sikora", "Baran",
  "Rutkowska", "Michalak", "Szewczyk", "Ostrowska", "Tomaszewska", "Pietrzak", "Marciniak",
];

export type DemoClientSegment = "regular" | "lost" | "single";

/**
 * Segmenty klientek. Stałe przychodzą na 2–3 rodzaje usług w rytmie 2–5 tygodni,
 * więc to one dają większość z ok. 1 500 wizyt; „zgubione” mają ostatnią wizytę
 * ponad 60 dni temu; pojedyncze były raz (część to nowe klientki z ostatnich tygodni).
 */
const SEGMENT_SIZES: Record<DemoClientSegment, number> = { regular: 85, lost: 25, single: 40 };

/** Bazowy odstęp między wizytami jednej klientki w danej kategorii (dni) + rozrzut 0–7 dni. */
const VISIT_INTERVAL_DAYS: Record<CategoryKey, number> = { hair: 30, nails: 17, beauty: 24 };
const INTERVAL_SPREAD_DAYS = 8;
/** Przed świętami klientki przychodzą częściej: krótszy odstęp, gdy wizyta wypada w grudniu. */
const DECEMBER_INTERVAL_FACTOR = 0.8;

const REGULAR_LINES: readonly (readonly CategoryKey[])[] = [
  ["hair", "nails", "beauty"],
  ["nails", "beauty"],
  ["hair", "nails"],
  ["hair", "beauty", "nails"],
  ["nails", "hair"],
];
const LOST_CLIENT_MAX_VISITS = 4;
/** Ostatnia planowana wizyta „zgubionej” klientki: 67–156 dni temu (przesunięcie ≤ 5 dni zostawia > 60). */
const LOST_LAST_VISIT_MIN_DAYS_AGO = 67;
const LOST_LAST_VISIT_SPREAD_DAYS = 90;

/**
 * Wizyta niemieszcząca się w grafiku (pełny dzień, niedziela, święto, koniec okna) przesuwa
 * się najwyżej o 5 dni: najpierw później, potem wcześniej. Dopiero potem wypada.
 * 5, nie 3: Boże Narodzenie z Wigilią i niedzielą zamyka salon na 4 dni z rzędu, a grudzień
 * jest najbardziej obłożony, więc ±3 dni nie mieszczą wszystkich próśb z tych dni.
 * „Zgubiona” klientka planowana ≥ 67 dni temu po przesunięciu zostaje > 60 dni temu.
 */
const SHIFT_ORDER = [0, 1, 2, 3, 4, 5, -1, -2, -3, -4, -5] as const;
const GAPS_AFTER_VISIT_MINUTES = [0, 15, 30, 15, 45] as const;

// Statusy wizyt z przeszłości: deterministyczny rzut 0–99 na wizytę.
const CANCELLED_PERCENT = 5;
const NO_SHOW_PERCENT = 3;

const PAYMENT_METHODS = ["card", "blik", "cash"] as const;

const REVIEW_COUNT = 25;
const REVIEW_RATINGS = [5, 5, 4, 5, 5, 5, 3, 5, 5, 4, 5, 5, 5, 5, 4, 5, 3, 5, 5, 5, 4, 5, 5, 5, 5] as const;
const REVIEW_COMMENTS: readonly (string | null)[] = [
  "Pani Lena wie, czego chcę, zanim to powiem. Kolor wyszedł piękny, wrócę na pewno.",
  "Hybryda trzyma się trzeci tydzień bez odprysku. Miła atmosfera i punktualnie.",
  "Bardzo przyjemny zabieg, skóra jak nowa. Polecam rezerwację online, szybko i wygodnie.",
  null,
  "Świetna henna, brwi wyglądają naturalnie.",
  "Przyszłam pierwszy raz i na pewno nie ostatni.",
  "Trochę czekałam na swoją kolej, ale efekt bardzo dobry.",
  null,
  "Pedicure na najwyższym poziomie, dziękuję!",
  "Balayage dokładnie taki, jak na zdjęciu, które pokazałam.",
];

const PRODUCTS: { name: string; category: string; unit: string; quantity: string; minQuantity: string; pricePerUnit: string }[] = [
  { name: "Farba do włosów 6.0", category: "Koloryzacja", unit: "szt.", quantity: "14", minQuantity: "5", pricePerUnit: "32.00" },
  { name: "Farba do włosów 8.1", category: "Koloryzacja", unit: "szt.", quantity: "3", minQuantity: "5", pricePerUnit: "32.00" },
  { name: "Oksydant 6%", category: "Koloryzacja", unit: "ml", quantity: "4200", minQuantity: "1000", pricePerUnit: "0.04" },
  { name: "Rozjaśniacz w proszku", category: "Koloryzacja", unit: "g", quantity: "1800", minQuantity: "500", pricePerUnit: "0.12" },
  { name: "Toner fioletowy", category: "Koloryzacja", unit: "ml", quantity: "900", minQuantity: "300", pricePerUnit: "0.10" },
  { name: "Szampon regenerujący", category: "Pielęgnacja włosów", unit: "ml", quantity: "6500", minQuantity: "2000", pricePerUnit: "0.03" },
  { name: "Odżywka odbudowująca", category: "Pielęgnacja włosów", unit: "ml", quantity: "800", minQuantity: "1000", pricePerUnit: "0.06" },
  { name: "Maska keratynowa", category: "Pielęgnacja włosów", unit: "ml", quantity: "1500", minQuantity: "500", pricePerUnit: "0.09" },
  { name: "Baza hybrydowa", category: "Paznokcie", unit: "szt.", quantity: "9", minQuantity: "3", pricePerUnit: "29.00" },
  { name: "Top hybrydowy", category: "Paznokcie", unit: "szt.", quantity: "8", minQuantity: "3", pricePerUnit: "29.00" },
  { name: "Lakier hybrydowy nude", category: "Paznokcie", unit: "szt.", quantity: "12", minQuantity: "4", pricePerUnit: "24.00" },
  { name: "Żel budujący", category: "Paznokcie", unit: "g", quantity: "250", minQuantity: "100", pricePerUnit: "0.60" },
  { name: "Pilniki jednorazowe", category: "Jednorazowe", unit: "szt.", quantity: "40", minQuantity: "50", pricePerUnit: "0.80" },
  { name: "Rękawiczki nitrylowe", category: "Jednorazowe", unit: "szt.", quantity: "600", minQuantity: "200", pricePerUnit: "0.15" },
  { name: "Ręczniki jednorazowe", category: "Jednorazowe", unit: "szt.", quantity: "350", minQuantity: "100", pricePerUnit: "0.30" },
  { name: "Płyn do oczyszczania wodorowego", category: "Kosmetyka", unit: "ml", quantity: "2400", minQuantity: "500", pricePerUnit: "0.08" },
  { name: "Henna do brwi brązowa", category: "Kosmetyka", unit: "g", quantity: "60", minQuantity: "15", pricePerUnit: "2.50" },
  { name: "Zestaw do liftingu rzęs", category: "Kosmetyka", unit: "szt.", quantity: "7", minQuantity: "2", pricePerUnit: "45.00" },
  { name: "Serum nawilżające", category: "Kosmetyka", unit: "ml", quantity: "450", minQuantity: "100", pricePerUnit: "0.40" },
  { name: "Krem do stóp", category: "Paznokcie", unit: "ml", quantity: "1200", minQuantity: "250", pricePerUnit: "0.05" },
];

/** Zużycie przy usługach (automatyczne odejmowanie przy zakończeniu wizyty): usługa → produkt. */
const SERVICE_PRODUCT_LINKS: { service: string; product: string; quantity: string }[] = [
  { service: "Koloryzacja całościowa", product: "Farba do włosów 6.0", quantity: "1" },
  { service: "Koloryzacja całościowa", product: "Oksydant 6%", quantity: "60" },
  { service: "Balayage", product: "Rozjaśniacz w proszku", quantity: "40" },
  { service: "Tonowanie koloru", product: "Toner fioletowy", quantity: "30" },
  { service: "Rytuał odbudowy włosów", product: "Maska keratynowa", quantity: "25" },
  { service: "Manicure hybrydowy", product: "Pilniki jednorazowe", quantity: "1" },
  { service: "Przedłużanie paznokci żelem", product: "Żel budujący", quantity: "8" },
  { service: "Oczyszczanie wodorowe twarzy", product: "Płyn do oczyszczania wodorowego", quantity: "30" },
  { service: "Henna brwi i rzęs", product: "Henna do brwi brązowa", quantity: "1" },
];

// ---------------------------------------------------------------------------
// Daty w strefie salonu. Kolumny timestamp przechowują chwilę w UTC (jak trasy
// aplikacji), więc godzinę ścienną Warszawy przeliczamy z uwzględnieniem DST.
// ---------------------------------------------------------------------------

/** Dzień kalendarzowy bez strefy; arytmetyka na Date.UTC jest wolna od DST. */
export type CalendarDay = { year: number; month: number; day: number };

// Formatery tworzone raz: generator przelicza kilka tysięcy dat na przebieg.
const WARSAW_PARTS_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: DEMO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const WARSAW_OFFSET_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: DEMO_TIME_ZONE, timeZoneName: "longOffset" });

function warsawParts(instant: Date): { day: CalendarDay; minutes: number } {
  const parts = WARSAW_PARTS_FORMAT.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const day = { year: get("year"), month: get("month"), day: get("day") };
  const minutes = get("hour") * 60 + get("minute");
  if (!day.year || !day.month || !day.day || Number.isNaN(minutes)) {
    throw new Error(`[seed-demo-data] Nie udało się ustalić daty w ${DEMO_TIME_ZONE}`);
  }
  return { day, minutes };
}

function addDays(d: CalendarDay, days: number): CalendarDay {
  const shifted = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** 0 = niedziela … 6 = sobota (jak workSchedules.dayOfWeek). */
function dayOfWeek(d: CalendarDay): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}

/** Przesunięcie Warszawy względem UTC w minutach w danej chwili (+60 zimą, +120 latem). */
function warsawOffsetMinutes(instant: Date): number {
  const label = WARSAW_OFFSET_FORMAT.formatToParts(instant).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(label);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

/** Godzina ścienna w Warszawie → chwila UTC. Godziny pracy omijają nocną zmianę czasu. */
function warsawWallTime(d: CalendarDay, minutesFromMidnight: number): Date {
  const asIfUtc = Date.UTC(d.year, d.month - 1, d.day, 0, minutesFromMidnight);
  return new Date(asIfUtc - warsawOffsetMinutes(new Date(asIfUtc)) * 60_000);
}

// ---------------------------------------------------------------------------
// Święta ustawowe (ustawa z 18.01.1951 o dniach wolnych od pracy). Salon jest
// wtedy zamknięty jak w niedzielę: polska właścicielka od razu zauważyłaby
// wizyty 25.12, a dane odświeżamy co miesiąc, więc trafią w każdy okres roku.
// ---------------------------------------------------------------------------

/** Święta o stałej dacie: [miesiąc, dzień]. */
const FIXED_HOLIDAYS: readonly (readonly [month: number, day: number])[] = [
  [1, 1], // Nowy Rok
  [1, 6], // Trzech Króli
  [5, 1], // Święto Pracy
  [5, 3], // Święto Konstytucji 3 Maja
  [8, 15], // Wniebowzięcie NMP
  [11, 1], // Wszystkich Świętych
  [11, 11], // Święto Niepodległości
  [12, 25], // Boże Narodzenie (pierwszy dzień)
  [12, 26], // Boże Narodzenie (drugi dzień)
];
/** Wigilia jest dniem wolnym od pracy od 2025 r. (nowelizacja z 2024 r.). */
const CHRISTMAS_EVE_FROM_YEAR = 2025;
/** Święta ruchome w dniach od Wielkanocy: sama Wielkanoc, Poniedziałek Wielkanocny, Zielone Świątki, Boże Ciało. */
const EASTER_OFFSETS_DAYS = [0, 1, 49, 60] as const;

/** Niedziela Wielkanocna w kalendarzu gregoriańskim (algorytm Meeusa/Jonesa/Butchera). */
function easterSunday(year: number): CalendarDay {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

/** Czy dzień jest polskim świętem ustawowym (dniem wolnym od pracy). */
export function isPolishPublicHoliday(d: CalendarDay): boolean {
  if (FIXED_HOLIDAYS.some(([month, day]) => d.month === month && d.day === day)) return true;
  if (d.year >= CHRISTMAS_EVE_FROM_YEAR && d.month === 12 && d.day === 24) return true;
  const easter = easterSunday(d.year);
  return EASTER_OFFSETS_DAYS.some((offset) => {
    const holiday = addDays(easter, offset);
    return holiday.month === d.month && holiday.day === d.day;
  });
}

/** Deterministyczny „rzut” 0–99 (mnożenie Knutha), bez Math.random. */
function roll(seed: number): number {
  return (Math.imul(seed + 1, 2654435761) >>> 0) % 100;
}

// ---------------------------------------------------------------------------
// Wynik
// ---------------------------------------------------------------------------

type WithId<T> = T & { id: string };

export type DemoAppointmentStatus = "scheduled" | "confirmed" | "completed" | "cancelled" | "no_show";

export type DemoClient = { segment: DemoClientSegment; row: WithId<typeof clients.$inferInsert> };

export type DemoSalonData = {
  referenceDate: Date;
  salon: WithId<typeof salons.$inferInsert>;
  categories: WithId<typeof serviceCategories.$inferInsert>[];
  services: WithId<typeof services.$inferInsert>[];
  employees: WithId<typeof employees.$inferInsert>[];
  employeeServices: WithId<typeof employeeServices.$inferInsert>[];
  workSchedules: WithId<typeof workSchedules.$inferInsert>[];
  clients: DemoClient[];
  appointments: WithId<typeof appointments.$inferInsert & { status: DemoAppointmentStatus; startTime: Date; endTime: Date }>[];
  reviews: WithId<typeof reviews.$inferInsert>[];
  products: WithId<typeof products.$inferInsert>[];
  serviceProducts: WithId<typeof serviceProducts.$inferInsert>[];
  promotions: WithId<typeof promotions.$inferInsert>[];
  /** Plan wskazany po slugu: zapis czyta jego id z subscription_plans, niczego tam nie zmienia. */
  subscription: { id: string; planSlug: "pro"; status: "active" };
  /** Wizyty, które nie zmieściły się w grafiku nawet po przesunięciu (oczekiwane 0). */
  unplacedVisits: number;
};

type VisitRequest = { clientIndex: number; category: CategoryKey; dayOffset: number; serviceIndex: number };

function servicesOf(category: CategoryKey): number[] {
  return SERVICES.flatMap((svc, index) => (svc.category === category ? [index] : []));
}

function pickService(category: CategoryKey, n: number): number {
  const options = servicesOf(category);
  const index = options[n % options.length];
  if (index === undefined) throw new Error(`[seed-demo-data] Brak usług w kategorii ${category}`);
  return index;
}

function segmentOf(clientIndex: number): DemoClientSegment {
  if (clientIndex < SEGMENT_SIZES.regular) return "regular";
  if (clientIndex < SEGMENT_SIZES.regular + SEGMENT_SIZES.lost) return "lost";
  return "single";
}

const CATEGORY_CYCLE: readonly CategoryKey[] = ["hair", "nails", "beauty"];

/** Kiedy która klientka chce przyjść (dzień względem dziś); grafik rozstrzyga potem godzinę. */
function visitRequests(today: CalendarDay): VisitRequest[] {
  const requests: VisitRequest[] = [];
  const regulars = SEGMENT_SIZES.regular;
  const lost = SEGMENT_SIZES.lost;
  const singles = SEGMENT_SIZES.single;

  for (let c = 0; c < regulars; c++) {
    const lines = REGULAR_LINES[c % REGULAR_LINES.length] ?? [];
    lines.forEach((category, line) => {
      const interval = VISIT_INTERVAL_DAYS[category] + ((c * 7 + line * 3) % INTERVAL_SPREAD_DAYS);
      let dayOffset = -DEMO_HISTORY_DAYS + ((c * 13 + line * 5) % interval);
      let n = c + line;
      while (dayOffset <= DEMO_FUTURE_DAYS) {
        requests.push({ clientIndex: c, category, dayOffset, serviceIndex: pickService(category, n++) });
        const inDecember = addDays(today, dayOffset).month === 12;
        dayOffset += inDecember ? Math.round(interval * DECEMBER_INTERVAL_FACTOR) : interval;
      }
    });
  }

  for (let j = 0; j < lost; j++) {
    const category = CATEGORY_CYCLE[j % CATEGORY_CYCLE.length]!;
    const interval = VISIT_INTERVAL_DAYS[category] + (j % 5);
    let dayOffset = -(LOST_LAST_VISIT_MIN_DAYS_AGO + ((j * 7) % LOST_LAST_VISIT_SPREAD_DAYS));
    for (let v = 0; v < LOST_CLIENT_MAX_VISITS && dayOffset >= -DEMO_HISTORY_DAYS; v++) {
      requests.push({ clientIndex: regulars + j, category, dayOffset, serviceIndex: pickService(category, j + v) });
      dayOffset -= interval;
    }
  }

  // Pojedyncze: równo rozłożone na całe okno, także kilka rezerwacji na najbliższe dni.
  const span = DEMO_HISTORY_DAYS + DEMO_FUTURE_DAYS;
  for (let j = 0; j < singles; j++) {
    const category = CATEGORY_CYCLE[j % CATEGORY_CYCLE.length]!;
    requests.push({
      clientIndex: regulars + lost + j,
      category,
      dayOffset: -DEMO_HISTORY_DAYS + Math.floor(((j + 0.5) * span) / singles),
      serviceIndex: pickService(category, j * 2),
    });
  }

  return requests.sort((a, b) => a.dayOffset - b.dayOffset || a.clientIndex - b.clientIndex || a.serviceIndex - b.serviceIndex);
}

type PlacedVisit = VisitRequest & { day: CalendarDay; dayOffset: number; employeeIndex: number; start: number; end: number };

/**
 * Układa prośby w grafiku. Każda pracownica ma na każdy dzień własny kursor czasu,
 * który tylko rośnie, więc jej wizyty nie nachodzą na siebie, a koniec wizyty
 * nie wychodzi poza zmianę. Klientka ma osobną listę zajętych godzin na dzień:
 * wizyta nachodząca na inną jej wizytę (u innej pracownicy) zaczyna się dopiero
 * po tamtej. Święta i niedziele są zamknięte. Brak miejsca → sąsiedni dzień
 * roboczy (SHIFT_ORDER).
 */
function placeVisits(today: CalendarDay, requests: VisitRequest[]): { placed: PlacedVisit[]; unplaced: number } {
  const cursors = new Map<string, number>();
  /** "dzień:klientka" → zajęte przedziały [start, end) tej klientki w minutach. */
  const clientBusy = new Map<string, Shift[]>();
  const placed: PlacedVisit[] = [];
  let unplaced = 0;

  for (const request of requests) {
    const duration = SERVICES[request.serviceIndex]?.baseDuration ?? 0;
    let done = false;
    for (const shift of SHIFT_ORDER) {
      if (done) break;
      const dayOffset = request.dayOffset + shift;
      if (dayOffset > DEMO_FUTURE_DAYS || dayOffset < -DEMO_HISTORY_DAYS) continue;
      const day = addDays(today, dayOffset);
      if (isPolishPublicHoliday(day)) continue;
      const weekday = dayOfWeek(day);
      const busyKey = `${dayOffset}:${request.clientIndex}`;
      const busy = clientBusy.get(busyKey) ?? [];
      for (const [employeeIndex, emp] of EMPLOYEES.entries()) {
        if (!emp.categories.includes(request.category)) continue;
        const hours = shiftFor(employeeIndex, weekday);
        if (!hours) continue;
        const key = `${dayOffset}:${employeeIndex}`;
        const start = startAfterClientBusy(cursors.get(key) ?? hours[0], duration, busy);
        const end = start + duration;
        if (end > hours[1]) continue;
        const gap = GAPS_AFTER_VISIT_MINUTES[placed.length % GAPS_AFTER_VISIT_MINUTES.length] ?? 0;
        cursors.set(key, end + gap);
        clientBusy.set(busyKey, [...busy, [start, end]]);
        placed.push({ ...request, day, dayOffset, employeeIndex, start, end });
        done = true;
        break;
      }
    }
    if (!done) unplaced++;
  }
  return { placed, unplaced };
}

/**
 * Najwcześniejszy początek od `from`, przy którym wizyta [start, start + duration)
 * nie nachodzi na żaden zajęty przedział klientki. Przesunięcie za koniec jednego
 * przedziału może wpaść na następny, więc sprawdzamy do skutku (przedziałów jest kilka).
 */
function startAfterClientBusy(from: number, duration: number, busy: readonly Shift[]): number {
  let start = from;
  for (;;) {
    const clash = busy.find(([s, e]) => start < e && s < start + duration);
    if (!clash) return start;
    start = clash[1];
  }
}

function pastStatus(seed: number): DemoAppointmentStatus {
  const r = roll(seed);
  if (r < CANCELLED_PERCENT) return "cancelled";
  if (r < CANCELLED_PERCENT + NO_SHOW_PERCENT) return "no_show";
  return "completed";
}

/**
 * Pełne dane salonu demo dla chwili `referenceDate` (zwykle „teraz”).
 * Wynik zależy wyłącznie od argumentu.
 */
export function buildDemoSalonData(referenceDate: Date): DemoSalonData {
  const now = new Date(referenceDate.getTime());
  const { day: today, minutes: nowMinutes } = warsawParts(now);
  const salonCreatedAt = warsawWallTime(addDays(today, -DEMO_HISTORY_DAYS - 30), 9 * 60);

  const categoryIds = CATEGORIES.map((_, i) => demoId(ID_KIND.category, i + 1));
  const categoryIdByKey = new Map(CATEGORIES.map((c, i) => [c.key, categoryIds[i]!]));
  const serviceIds = SERVICES.map((_, i) => demoId(ID_KIND.service, i + 1));
  const employeeIds = EMPLOYEES.map((_, i) => demoId(ID_KIND.employee, i + 1));
  const productIds = PRODUCTS.map((_, i) => demoId(ID_KIND.product, i + 1));

  const clientCount = SEGMENT_SIZES.regular + SEGMENT_SIZES.lost + SEGMENT_SIZES.single;
  const clientIds = Array.from({ length: clientCount }, (_, i) => demoId(ID_KIND.client, i + 1));

  // --- wizyty -------------------------------------------------------------
  const { placed, unplaced } = placeVisits(today, visitRequests(today));
  const ordered = [...placed].sort(
    (a, b) => a.dayOffset - b.dayOffset || a.start - b.start || a.employeeIndex - b.employeeIndex,
  );

  let upcoming = 0;
  const appointmentRows: DemoSalonData["appointments"] = ordered.map((visit, i) => {
    const svc = SERVICES[visit.serviceIndex]!;
    const startTime = warsawWallTime(visit.day, visit.start);
    const endTime = warsawWallTime(visit.day, visit.end);
    // „Odbyta” = zakończona przed chwilą seeda. Wizyta trwająca teraz jest jeszcze umówiona:
    // status „zakończona” z płatnością przed końcem wizyty byłby na pokazie fałszywy.
    const isPast = visit.dayOffset < 0 || (visit.dayOffset === 0 && visit.end <= nowMinutes);
    const status: DemoAppointmentStatus = isPast ? pastStatus(i) : upcoming++ % 2 === 0 ? "confirmed" : "scheduled";
    const completed = status === "completed";
    // Rezerwacja ok. tydzień przed terminem, ale nigdy „w przyszłości” względem chwili seeda.
    const createdAt = new Date(Math.min(startTime.getTime() - 7 * DAY_MS, now.getTime()));
    return {
      id: demoId(ID_KIND.appointment, i + 1),
      salonId: DEMO_SALON_ID,
      clientId: clientIds[visit.clientIndex]!,
      employeeId: employeeIds[visit.employeeIndex]!,
      serviceId: serviceIds[visit.serviceIndex]!,
      startTime,
      endTime,
      status,
      paidAmount: completed ? svc.basePrice : null,
      paymentMethod: completed ? PAYMENT_METHODS[i % PAYMENT_METHODS.length]! : null,
      createdAt,
      updatedAt: createdAt,
    };
  });

  // --- klientki -------------------------------------------------------------
  const firstVisit = new Map<number, Date>();
  for (const [i, visit] of ordered.entries()) {
    if (!firstVisit.has(visit.clientIndex)) firstVisit.set(visit.clientIndex, appointmentRows[i]!.createdAt!);
  }
  const clientRows: DemoClient[] = clientIds.map((id, i) => {
    const createdAt = firstVisit.get(i) ?? salonCreatedAt;
    return {
      segment: segmentOf(i),
      row: {
        id,
        salonId: DEMO_SALON_ID,
        firstName: FIRST_NAMES[i % FIRST_NAMES.length]!,
        lastName: LAST_NAMES[(i * 7) % LAST_NAMES.length]!,
        phone: poolPhone(FIRST_CLIENT_PHONE_POOL_INDEX + i),
        email: null,
        createdAt,
        updatedAt: createdAt,
      },
    };
  });

  // --- opinie: równo rozłożone po zakończonych wizytach starszych niż doba ---
  const reviewable = appointmentRows.filter(
    (a) => a.status === "completed" && a.endTime.getTime() < now.getTime() - DAY_MS,
  );
  const step = reviewable.length / REVIEW_COUNT;
  const reviewRows: DemoSalonData["reviews"] = [];
  for (let r = 0; r < REVIEW_COUNT && reviewable.length > 0; r++) {
    const a = reviewable[Math.min(reviewable.length - 1, Math.floor(r * step + step / 2))]!;
    if (reviewRows.some((x) => x.appointmentId === a.id)) continue;
    reviewRows.push({
      id: demoId(ID_KIND.review, r + 1),
      salonId: DEMO_SALON_ID,
      clientId: a.clientId,
      employeeId: a.employeeId,
      appointmentId: a.id,
      rating: REVIEW_RATINGS[r % REVIEW_RATINGS.length]!,
      comment: REVIEW_COMMENTS[r % REVIEW_COMMENTS.length] ?? null,
      status: "approved",
      createdAt: new Date(a.endTime.getTime() + 3 * HOUR_MS),
    });
  }

  // --- zespół i katalog -----------------------------------------------------
  const employeeServiceRows: DemoSalonData["employeeServices"] = [];
  const scheduleRows: DemoSalonData["workSchedules"] = [];
  EMPLOYEES.forEach((emp, e) => {
    SERVICES.forEach((svc, s) => {
      if (!emp.categories.includes(svc.category)) return;
      employeeServiceRows.push({
        id: demoId(ID_KIND.employeeService, employeeServiceRows.length + 1),
        employeeId: employeeIds[e]!,
        serviceId: serviceIds[s]!,
      });
    });
    for (let weekday = 1; weekday <= 6; weekday++) {
      const hours = shiftFor(e, weekday);
      if (!hours) continue;
      scheduleRows.push({
        id: demoId(ID_KIND.schedule, (e + 1) * 10 + weekday),
        employeeId: employeeIds[e]!,
        dayOfWeek: weekday,
        startTime: hhmm(hours[0]),
        endTime: hhmm(hours[1]),
      });
    }
  });

  const productIdByName = new Map(PRODUCTS.map((p, i) => [p.name, productIds[i]!]));
  const serviceIdByName = new Map(SERVICES.map((s, i) => [s.name, serviceIds[i]!]));
  const serviceProductRows: DemoSalonData["serviceProducts"] = SERVICE_PRODUCT_LINKS.map((link, i) => {
    const serviceId = serviceIdByName.get(link.service);
    const productId = productIdByName.get(link.product);
    if (!serviceId || !productId) throw new Error(`[seed-demo-data] Zła para usługa–produkt: ${link.service} / ${link.product}`);
    return { id: demoId(ID_KIND.serviceProduct, i + 1), serviceId, productId, defaultQuantity: link.quantity };
  });

  // Dwie proste promocje (typy spoza FROZEN_PROMOTION_TYPES), aktywne wokół dnia odniesienia.
  const promotionRows: DemoSalonData["promotions"] = [
    {
      id: demoId(ID_KIND.promotion, 1),
      salonId: DEMO_SALON_ID,
      name: "Sezonowa pielęgnacja włosów −15%",
      type: "percentage",
      value: "15",
      startDate: warsawWallTime(addDays(today, -7), 0),
      endDate: warsawWallTime(addDays(today, 21), 0),
      conditionsJson: {},
      isActive: true,
      createdAt: warsawWallTime(addDays(today, -8), 10 * 60),
    },
    {
      id: demoId(ID_KIND.promotion, 2),
      salonId: DEMO_SALON_ID,
      name: "20 zł taniej na pedicure",
      type: "fixed",
      value: "20",
      startDate: warsawWallTime(addDays(today, -3), 0),
      endDate: warsawWallTime(addDays(today, 27), 0),
      conditionsJson: {},
      isActive: true,
      createdAt: warsawWallTime(addDays(today, -4), 10 * 60),
    },
  ];

  return {
    referenceDate: now,
    salon: {
      id: DEMO_SALON_ID,
      name: DEMO_SALON_NAME,
      phone: poolPhone(SALON_PHONE_POOL_INDEX),
      email: "kontakt@pracownia-lena.example.com",
      // Adres jawnie fikcyjny: salon pokazujemy publicznie, a prawdziwa ulica
      // z kodem pocztowym mogłaby wskazać istniejący lokal.
      address: "ul. Przykładowa 1, 00-000 Miasto",
      // Miasto pod przyszły przewodnik po mieście; ulica i kod zostają fikcyjne.
      city: "Szczecin",
      industryType: "beauty_salon",
      ownerId: DEMO_OWNER_USER_ID,
      slug: DEMO_SALON_SLUG,
    },
    categories: CATEGORIES.map((c, i) => ({ id: categoryIds[i]!, salonId: DEMO_SALON_ID, name: c.name, sortOrder: i })),
    services: SERVICES.map((svc, i) => ({
      id: serviceIds[i]!,
      salonId: DEMO_SALON_ID,
      categoryId: categoryIdByKey.get(svc.category) ?? null,
      name: svc.name,
      basePrice: svc.basePrice,
      baseDuration: svc.baseDuration,
      isActive: true,
    })),
    employees: EMPLOYEES.map((emp, i) => ({
      id: employeeIds[i]!,
      salonId: DEMO_SALON_ID,
      firstName: emp.firstName,
      lastName: emp.lastName,
      color: emp.color,
      role: emp.role,
      isActive: true,
      userId: emp.isOwner ? DEMO_OWNER_USER_ID : null,
    })),
    employeeServices: employeeServiceRows,
    workSchedules: scheduleRows,
    clients: clientRows,
    appointments: appointmentRows,
    reviews: reviewRows,
    products: PRODUCTS.map((p, i) => ({ id: productIds[i]!, salonId: DEMO_SALON_ID, ...p })),
    serviceProducts: serviceProductRows,
    promotions: promotionRows,
    subscription: { id: DEMO_SUBSCRIPTION_ID, planSlug: "pro", status: "active" },
    unplacedVisits: unplaced,
  };
}

/** Konto właścicielki demo (Better Auth). Nazwa i e-mail w seed-demo-constants. */
export const DEMO_OWNER = { userId: DEMO_OWNER_USER_ID, name: DEMO_OWNER_NAME, email: DEMO_OWNER_EMAIL } as const;
