import type { WorkingDay } from "@/lib/salon-working-hours";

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
  /** Miasto i dzielnica salonu (migracja 0037). Opcjonalne: wpis cache katalogu sprzed tych pól ich nie ma. */
  city?: string | null;
  district?: string | null;
  industryType: string | null;
  services: ServiceItem[];
  categories: ServiceCategory[];
  employees: EmployeeProfile[];
  averageRating: number | null;
  /**
   * Godziny pracy z grafików zespołu (7 dni od poniedziałku albo pusta lista).
   * Opcjonalne: wpis cache katalogu sprzed tego pola go nie ma.
   */
  workingHours?: WorkingDay[];
  /**
   * Czy salon przyjmuje rezerwacje online (pełny dostęp wg subskrypcji; tryb
   * tylko do odczytu, D2). `false` — strona salonu i rezerwacji pokazuje
   * komunikat zamiast formularza. Brak pola (stara odpowiedź) = otwarte:
   * odmowę przy zapisie i tak daje serwer.
   */
  onlineBookingOpen?: boolean;
}

export interface CategorizedServiceGroup {
  categoryId: string | null;
  categoryName: string;
  services: ServiceItem[];
}
