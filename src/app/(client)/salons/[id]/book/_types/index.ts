// ---------------------------------------------------------------------------
// Types for the client booking flow
// ---------------------------------------------------------------------------

import type {
  SalonDetail,
  ServiceItem,
  ServiceVariant,
  AssignedEmployee,
  AvailableSlotsData,
} from "@/components/booking/types";
import type { SlotRequest, SlotRequestMissReason } from "@/lib/slot-announcements/slot-link";

// Re-export shared booking types used by sub-components
export type {
  SalonDetail,
  ServiceItem,
  ServiceVariant,
  AssignedEmployee,
  AvailableSlotsData,
};

// ---------------------------------------------------------------------------
// Termin z linku okienka, którego nie da się zaznaczyć
// ---------------------------------------------------------------------------

/** Powód komunikatu nad wyborem godziny: brak na liście wolnych albo termin minął. */
export type RequestedSlotIssueReason = SlotRequestMissReason | "past";

export interface RequestedSlotIssue {
  slot: SlotRequest;
  reason: RequestedSlotIssueReason;
}

// ---------------------------------------------------------------------------
// Client-specific deposit settings fetched from salon's client record
// ---------------------------------------------------------------------------

export interface ClientDepositSettings {
  found: boolean;
  clientId?: string;
  requireDeposit: boolean;
  depositType: string | null;
  depositValue: string | null;
}

// ---------------------------------------------------------------------------
// Promotion state types
// ---------------------------------------------------------------------------

export interface HappyHoursPromo {
  eligible: boolean;
  promotionId?: string;
  promotionName?: string;
  discountPercent?: number;
  startTime?: string;
  endTime?: string;
  reason?: string;
}

export interface FirstVisitPromo {
  eligible: boolean;
  promotionId?: string;
  promotionName?: string;
  discountPercent?: number;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Active promotion discriminator
// ---------------------------------------------------------------------------

export type ActivePromoType = "happy_hours" | "first_visit" | "none";

// ---------------------------------------------------------------------------
// Dane przelewu zadatku BLIK na telefon salonu — wylacznie z odpowiedzi 201
/** Link „Twoja wizyta” po rezerwacji online: `url` null = link nie powstał. */
export interface BookingVisitLinkState {
  url: string | null;
}

/** Pole `visitLink` odpowiedzi 201 → stan ekranu; brak pola = null (flaga wyłączona). */
export function toBookingVisitLink(json: unknown): BookingVisitLinkState | null {
  if (!json || typeof json !== "object" || !("visitLink" in json)) return null;
  const raw = (json as { visitLink?: unknown }).visitLink;
  return { url: typeof raw === "string" && /^https?:\/\/[^\s]+\/w\/[A-Za-z0-9_-]{22}$/.test(raw) ? raw : null };
}

// POST /api/deposits/blik-booking (kwota liczona przez serwer)
// ---------------------------------------------------------------------------

export interface BlikInstructions {
  appointmentId: string;
  startTime: string;
  endTime: string;
  depositAmount: number;
  phone: string;
  recipient: string;
  title: string;
}

// ---------------------------------------------------------------------------
// Derived pricing/deposit values exposed by the hook
// ---------------------------------------------------------------------------

export interface BookingDerived {
  selectedService: ServiceItem | null;
  selectedVariant: ServiceVariant | null;
  hasVariants: boolean;
  baseEffectivePrice: number;
  effectivePrice: number;
  effectiveDuration: number;
  happyHoursDiscountAmount: number;
  firstVisitDiscountAmount: number;
  bestDiscountAmount: number;
  activePromoType: ActivePromoType;
  depositRequired: boolean;
  depositAmount: number;
  depositPercentage: number;
  variantStepRequired: boolean;
  variantStepSatisfied: boolean;
  canShowVariantStep: boolean;
  canShowEmployeeStep: boolean;
  canShowDateStep: boolean;
  canShowSummaryStep: boolean;
}

// ---------------------------------------------------------------------------
// Hook return type
// ---------------------------------------------------------------------------

export interface UseBookingDataReturn {
  // Salon
  salon: SalonDetail | null;
  loadingSalon: boolean;

  // Selections
  selectedServiceId: string;
  selectedVariantId: string;
  selectedEmployeeId: string;
  selectedDate: string;
  selectedTimeSlot: string;
  expandedServices: Set<string>;

  // Employee data
  assignedEmployees: AssignedEmployee[];
  loadingEmployees: boolean;

  // Slots data
  slotsData: AvailableSlotsData | null;
  loadingSlots: boolean;

  // Booking state
  isBooking: boolean;
  bookingSuccess: boolean;
  isProcessingPayment: boolean;
  /** Dane przelewu po rezerwacji z zadatkiem BLIK; null poza ta sciezka. */
  blikInstructions: BlikInstructions | null;
  /**
   * Link „Twoja wizyta” z odpowiedzi rezerwacji (pole `visitLink`); null, gdy
   * odpowiedź go nie ma (flaga wyłączona) — ekran bez zmian.
   */
  visitLink: BookingVisitLinkState | null;

  /**
   * Termin z linku okienka (`?termin=`) albo z paska „Wolne dziś i jutro”,
   * którego nie da się zaznaczyć (zajęty, za krótki na usługę albo miniony):
   * komunikat nad wyborem godziny; null = brak.
   */
  requestedSlotIssue: RequestedSlotIssue | null;

  // Payment
  selectedPaymentMethod: string;
  blikPhoneNumber: string;
  blikPhoneError: string;

  // Guest info
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  /** Pole „wiadomości o wolnych terminach” (rejestr zgód), domyślnie niezaznaczone. */
  slotOffersConsent: boolean;

  // Promotions
  happyHoursPromo: HappyHoursPromo | null;
  firstVisitPromo: FirstVisitPromo | null;

  // Session
  isLoggedIn: boolean;
  /** Pole zgody na wiadomości: gość albo konto ze zweryfikowanym e-mailem. */
  canGiveSlotOffersConsent: boolean;

  // Derived values
  derived: BookingDerived;

  // Step card refs for auto-scroll
  variantStepRef: React.RefObject<HTMLDivElement | null>;
  employeeStepRef: React.RefObject<HTMLDivElement | null>;
  dateStepRef: React.RefObject<HTMLDivElement | null>;
  summaryStepRef: React.RefObject<HTMLDivElement | null>;

  // Handlers
  handleServiceSelect: (serviceId: string) => void;
  handleVariantSelect: (variantId: string) => void;
  handleEmployeeSelect: (empId: string) => void;
  handleDateChange: (newDate: string) => void;
  navigateDate: (direction: number) => void;
  handleBackToService: () => void;
  handleBackToEmployee: () => void;
  handleBackToDateTime: () => void;
  toggleServiceExpanded: (serviceId: string) => void;
  handleBookAppointment: () => Promise<void>;
  resetBooking: () => void;
  setSelectedPaymentMethod: (method: string) => void;
  setBlikPhoneNumber: (phone: string) => void;
  setBlikPhoneError: (error: string) => void;
  setGuestName: (name: string) => void;
  setGuestPhone: (phone: string) => void;
  setGuestEmail: (email: string) => void;
  setSlotOffersConsent: (checked: boolean) => void;
  setSelectedTimeSlot: (slot: string) => void;
  /** Wybór godziny z paska „Wolne dziś i jutro” na stronie rezerwacji. */
  applySlotRequest: (slot: SlotRequest) => void;
}
