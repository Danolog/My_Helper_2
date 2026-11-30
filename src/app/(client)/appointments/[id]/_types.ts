import { STATUS_BADGE } from "@/lib/status-tint";
import {
  Timer,
  CalendarCheck,
  CheckCircle2,
  CalendarX,
  AlertCircle,
} from "lucide-react";

export type TreatmentInfo = {
  id: string;
  recipe: string | null;
  techniques: string | null;
  notes: string | null;
  materialsJson: unknown;
};

export type DepositPaymentInfo = {
  amount: string;
  currency: string;
  paymentMethod: string;
  blikPhoneNumber: string | null;
  status: string;
  paidAt: string | null;
};

export type AppointmentDetail = {
  id: string;
  salonId: string;
  salonName: string;
  salonAddress: string | null;
  salonPhone: string | null;
  salonEmail: string | null;
  employeeName: string;
  employeeColor: string | null;
  serviceName: string;
  serviceDescription: string | null;
  servicePrice: string | null;
  serviceDuration: number | null;
  variantName: string | null;
  variantPriceModifier: string | null;
  variantDurationModifier: number | null;
  startTime: string;
  endTime: string;
  status: string;
  notes: string | null;
  depositAmount: string | null;
  depositPaid: boolean | null;
  createdAt: string;
  treatment: TreatmentInfo | null;
  depositPayment: DepositPaymentInfo | null;
};

export type ReviewInfo = {
  id: string;
  rating: number;
  comment: string | null;
  /** 'pending', 'approved', 'rejected' */
  status: string;
  createdAt: string;
};

export type CancelInfo = {
  appointmentId: string;
  status: string;
  startTime: string;
  endTime: string;
  hoursUntilAppointment: number;
  isMoreThan24h: boolean;
  isPast: boolean;
  canCancel: boolean;
  deposit: {
    amount: number;
    paid: boolean;
    /** "salon": zadatek rozliczany poza MyHelper — zwrot ustala salon. */
    action: "refund" | "forfeit" | "salon" | "none";
    settledBySalon: boolean;
  };
  employee: { name: string } | null;
  service: { name: string; price: string } | null;
  salon: { name: string; phone: string | null } | null;
};

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function formatTime(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleTimeString("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  if (remaining === 0) return `${hours}h`;
  return `${hours}h ${remaining}min`;
}

export function formatDateTime(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleDateString("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatTimeRemaining(hours: number): string {
  if (hours < 1) {
    const minutes = Math.round(hours * 60);
    return `${minutes} min`;
  }
  if (hours < 48) {
    return `${Math.round(hours)}h`;
  }
  const days = Math.round(hours / 24);
  return `${days} dni`;
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------

// Kolor statusu z jednego źródła (src/lib/status-tint.ts), tego samego co kalendarz salonu
// i ekran „Dziś”, więc klient widzi wizytę w tym samym kolorze co salon.
export const STATUS_CONFIG = {
  scheduled: {
    icon: Timer,
    label: "Zaplanowana",
    className: STATUS_BADGE.scheduled,
  },
  confirmed: {
    icon: CalendarCheck,
    label: "Potwierdzona",
    className: STATUS_BADGE.confirmed,
  },
  completed: {
    icon: CheckCircle2,
    label: "Zakonczona",
    className: STATUS_BADGE.completed,
  },
  cancelled: {
    icon: CalendarX,
    label: "Anulowana",
    className: STATUS_BADGE.cancelled,
  },
  no_show: {
    icon: AlertCircle,
    label: "Nieobecność",
    className: STATUS_BADGE.no_show,
  },
} as const;

export type KnownStatus = keyof typeof STATUS_CONFIG;

export function isKnownStatus(status: string): status is KnownStatus {
  return status in STATUS_CONFIG;
}

export function isUpcoming(startTime: string, status: string): boolean {
  return (
    new Date(startTime) > new Date() &&
    status !== "cancelled" &&
    status !== "completed" &&
    status !== "no_show"
  );
}

/** Calculate effective price from base + variant modifier */
export function computeEffectivePrice(appointment: AppointmentDetail): number {
  const basePrice = appointment.servicePrice
    ? parseFloat(appointment.servicePrice)
    : 0;
  const variantMod = appointment.variantPriceModifier
    ? parseFloat(appointment.variantPriceModifier)
    : 0;
  return basePrice + variantMod;
}

/** Calculate effective duration from base + variant modifier */
export function computeEffectiveDuration(
  appointment: AppointmentDetail,
): number {
  const baseDuration = appointment.serviceDuration || 0;
  const variantMod = appointment.variantDurationModifier || 0;
  return baseDuration + variantMod;
}
