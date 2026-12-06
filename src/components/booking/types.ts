// ---------------------------------------------------------------------------
// Shared types for Booking components
// ---------------------------------------------------------------------------

export interface ServiceVariant {
  id: string;
  serviceId: string;
  name: string;
  priceModifier: string | null;
  durationModifier: number | null;
}

export interface ServiceItem {
  id: string;
  name: string;
  basePrice: string;
  baseDuration: number;
  description: string | null;
  categoryId: string | null;
  categoryName: string | null;
  depositRequired: boolean;
  depositPercentage: number | null;
  variants: ServiceVariant[];
}

export interface ServiceCategory {
  id: string;
  name: string;
  sortOrder: number | null;
}

export interface EmployeeProfile {
  id: string;
  firstName: string;
  lastName: string;
  role: string;
  photoUrl: string | null;
  color: string | null;
  specialties: string[];
  averageRating: number | null;
  reviewCount: number;
  galleryCount: number;
}

export interface SalonDetail {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  industryType: string | null;
  services: ServiceItem[];
  categories: ServiceCategory[];
  employees: EmployeeProfile[];
  averageRating: number | null;
  /**
   * Czy salon przyjmuje rezerwacje online (GET /api/salons/[id]; tryb tylko
   * do odczytu, D2). `false` — strona rezerwacji pokazuje komunikat zamiast
   * kroków. Brak pola = otwarte: odmowę przy zapisie i tak daje serwer.
   */
  onlineBookingOpen?: boolean;
  /** Rejestr zgód włączony (flaga CONSENT_REGISTRY): pole zgody na wiadomości o wolnych terminach. */
  consentRegistryOn?: boolean;
  /**
   * Adres informacji salonu o przetwarzaniu danych (klauzula salonu, `settingsJson.privacyNoticeUrl`);
   * null/brak = pole zgody niewidoczne (treść okienka.zgoda.v1 zawiera ten odnośnik).
   */
  slotOffersNoticeUrl?: string | null;
}

export interface AssignedEmployee {
  id: string;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
  color: string | null;
}

export interface TimeSlot {
  time: string;
  available: boolean;
}

/**
 * Publiczna odpowiedź GET /api/available-slots (portal klienta): tylko wolne
 * godziny. Grafik pracownika i zajęte przedziały dostaje wyłącznie personel
 * salonu (panel, src/app/dashboard/booking/_types.ts).
 */
export interface AvailableSlotsData {
  date: string;
  duration: number;
  dayOff: boolean;
  slots: TimeSlot[];
  message?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const DAY_NAMES = [
  "Niedziela",
  "Poniedziałek",
  "Wtorek",
  "Środa",
  "Czwartek",
  "Piątek",
  "Sobota",
];

export const MONTH_ABBRS = [
  "sty",
  "lut",
  "mar",
  "kwi",
  "maj",
  "cze",
  "lip",
  "sie",
  "wrz",
  "paź",
  "lis",
  "gru",
];

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  if (remaining === 0) return `${hours}h`;
  return `${hours}h ${remaining}min`;
}

export function formatDateDisplay(dateStr: string): string {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T12:00:00");
  return `${DAY_NAMES[d.getDay()]}, ${d.getDate()} ${MONTH_ABBRS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Calculate end time string from start time + duration in minutes. */
export function calcEndTime(startTime: string, durationMinutes: number): string {
  const parts = startTime.split(":").map(Number);
  const h = parts[0] ?? 0;
  const m = parts[1] ?? 0;
  const total = h * 60 + m + durationMinutes;
  const endH = Math.floor(total / 60);
  const endM = total % 60;
  return `${endH.toString().padStart(2, "0")}:${endM.toString().padStart(2, "0")}`;
}
