/**
 * Link do rezerwacji konkretnego wolnego terminu (okienka): grafika do relacji
 * i pasek „Wolne dziś i jutro” prowadzą do formularza rezerwacji z zaznaczonym
 * dniem, godziną i — jeśli są znane — usługą i pracownikiem.
 *
 * Parametry jadą wyłącznie w adresie (jak źródło rezerwacji, `booking-source.ts`);
 * nic nie jest zapisywane w przeglądarce. Wartości spoza formatu są ignorowane
 * bez błędu: zły albo stary link otwiera zwykłą rezerwację. To, czy termin jest
 * wciąż wolny, rozstrzyga dopiero rezerwacja (te same reguły co zapis wizyty).
 *
 * Moduł jest czysty (bez bazy i Reacta).
 */
import { isValidUuid } from "@/lib/api-validation";
import { withBookingSource, type BookingSource } from "@/lib/booking-source";
import { dayKeyInSalonZone, isValidDayKey, minutesOfDayInSalonZone } from "@/lib/salon-clock";

// Nazwy parametrów ASCII, bo trafiają do linków.
/** Dzień i godzina: `?termin=2026-12-06T14:00` (zegar salonu). */
export const SLOT_TERM_PARAM = "termin";
/** Usługa: `?usluga=<uuid>`. */
export const SLOT_SERVICE_PARAM = "usluga"; // polish-diacritics-ignore
/** Pracownik: `?pracownik=<uuid>`. */
export const SLOT_EMPLOYEE_PARAM = "pracownik";

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Wolny termin wskazany w linku. */
export interface SlotRequest {
  /** `YYYY-MM-DD` w strefie salonu. */
  date: string;
  /** `HH:MM` na zegarze salonu. */
  time: string;
  serviceId: string | null;
  employeeId: string | null;
}

export function isValidSlotTime(value: string): boolean {
  return TIME_PATTERN.test(value);
}

/** Parametr podany dwa razy (tablica) jest pomijany — jak źródło rezerwacji. */
function singleValue(value: string | string[] | null | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function optionalUuid(value: string | string[] | null | undefined): string | null {
  const raw = singleValue(value)?.trim();
  return raw && isValidUuid(raw) ? raw.toLowerCase() : null;
}

/**
 * Termin z parametrów adresu albo null. Bez poprawnego `termin` całość jest
 * pomijana; zła usługa albo pracownik — tylko to pole (null).
 */
export function parseSlotRequest(
  get: (name: string) => string | string[] | null | undefined,
): SlotRequest | null {
  const term = singleValue(get(SLOT_TERM_PARAM))?.trim() ?? "";
  const [date = "", time = "", ...rest] = term.split("T");
  if (rest.length > 0 || !isValidDayKey(date) || !isValidSlotTime(time)) return null;
  return {
    date,
    time,
    serviceId: optionalUuid(get(SLOT_SERVICE_PARAM)),
    employeeId: optionalUuid(get(SLOT_EMPLOYEE_PARAM)),
  };
}

/** Termin z części zapytania adresu (`window.location.search` albo `URLSearchParams`). */
export function slotRequestFromSearch(search: string | URLSearchParams): SlotRequest | null {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  return parseSlotRequest((name) => params.get(name));
}

/**
 * Adres z dopisanym terminem (i źródłem, gdy podane). Zachowuje istniejące
 * parametry adresu. Brak usługi albo pracownika = parametr pominięty.
 */
export function withSlotRequest(
  href: string,
  slot: SlotRequest,
  source: BookingSource | null = null,
): string {
  const [path, query = ""] = href.split("?", 2) as [string, string?];
  const params = new URLSearchParams(query);
  params.set(SLOT_TERM_PARAM, `${slot.date}T${slot.time}`);
  if (slot.serviceId) params.set(SLOT_SERVICE_PARAM, slot.serviceId);
  else params.delete(SLOT_SERVICE_PARAM);
  if (slot.employeeId) params.set(SLOT_EMPLOYEE_PARAM, slot.employeeId);
  else params.delete(SLOT_EMPLOYEE_PARAM);
  return withBookingSource(`${path}?${params.toString()}`, source);
}

/**
 * Czy godzina z linku jest wolna według odpowiedzi wolnych terminów tego dnia
 * (`GET /api/available-slots`). Inny dzień albo dzień wolny pracownika = nie.
 */
export function isRequestedTimeFree(
  slotsData: { date: string; dayOff?: boolean; slots: readonly { time: string; available?: boolean }[] } | null,
  slot: Pick<SlotRequest, "date" | "time">,
): boolean {
  if (!slotsData || slotsData.date !== slot.date || slotsData.dayOff) return false;
  return slotsData.slots.some((s) => s.time === slot.time && s.available !== false);
}

/**
 * Czy termin z linku już minął na zegarze salonu: dzień wcześniejszy niż dziś
 * albo dziś o godzinie nie późniejszej niż teraz (ta sama granica co wolne
 * terminy w `available-slots`). Strefa przeglądarki nie ma znaczenia.
 */
export function hasSlotRequestPassed(slot: Pick<SlotRequest, "date" | "time">, now: Date): boolean {
  const today = dayKeyInSalonZone(now);
  if (slot.date !== today) return slot.date < today;
  const [hours = 0, minutes = 0] = slot.time.split(":").map(Number);
  return hours * 60 + minutes <= minutesOfDayInSalonZone(now);
}

/**
 * Dlaczego godziny z linku nie ma na liście wolnych terminów:
 * - `taken` — link wskazywał usługę, więc termin ktoś zajął;
 * - `service-may-not-fit` — link bez usługi (pasek, grafika „dowolna usługa”)
 *   liczył godziny dla najkrótszej usługi; wybrana usługa mogła się nie zmieścić
 *   albo termin zajęto. Bez dodatkowego zapytania tych przypadków nie odróżnimy.
 */
export type SlotRequestMissReason = "taken" | "service-may-not-fit";

export function slotRequestMissReason(slot: Pick<SlotRequest, "serviceId">): SlotRequestMissReason {
  return slot.serviceId === null ? "service-may-not-fit" : "taken";
}

/**
 * Pełny link okienka do grafiki i udostępnienia: krótki adres salonu
 * (`/s/<slug>`) z terminem i źródłem `okienko`; salon bez krótkiego adresu —
 * wprost formularz rezerwacji. `origin` bez ukośnika na końcu.
 */
export function slotAnnouncementUrl(
  origin: string,
  salon: { id: string; slug: string | null },
  slot: SlotRequest,
): string {
  const base = origin.replace(/\/+$/, "");
  const href = salon.slug ? `${base}/s/${salon.slug}` : `${base}/salons/${salon.id}/book`;
  return withSlotRequest(href, slot, SLOT_ANNOUNCEMENT_SOURCE);
}

/** Źródło rezerwacji z grafiki okienka (raport „Skąd przyszły rezerwacje”). */
export const SLOT_ANNOUNCEMENT_SOURCE: BookingSource = "okienko";

/** Wewnętrzna ścieżka formularza rezerwacji salonu z zaznaczonym terminem. */
export function slotBookingPath(salonId: string, slot: SlotRequest, source: BookingSource | null = null): string {
  return withSlotRequest(`/salons/${salonId}/book`, slot, source);
}
