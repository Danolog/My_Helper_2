// Shared types and helpers for dashboard components

export interface UserSalon {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
}

export interface TodayAppointment {
  id: string;
  startTime: string;
  endTime: string;
  status: string;
  notes: string | null;
  clientName: string;
  clientPhone: string | null;
  employeeId: string;
  employeeName: string;
  employeeColor: string | null;
  serviceName: string;
  servicePrice: number;
  serviceDuration: number;
}

export interface EmployeeToday {
  id: string;
  firstName: string;
  lastName: string;
  color: string | null;
  role: string;
  isWorkingToday: boolean;
  workStart: string | null;
  workEnd: string | null;
  appointmentCount: number;
}

export interface CancellationStats {
  totalThisMonth: number;
  cancelledThisMonth: number;
  noShowThisMonth: number;
  cancellationRate: number;
}

export interface Last30DaysStats {
  totalAppointments: number;
  completedAppointments: number;
  cancelledAppointments: number;
  revenue: number;
  avgPerDay: number;
  newClients: number;
}

export interface DashboardStats {
  todayAppointments: TodayAppointment[];
  employeesToday: EmployeeToday[];
  cancellationStats: CancellationStats;
  last30Days: Last30DaysStats;
}

/** Props shared by components that display stats data */
export interface StatsProps {
  stats: DashboardStats | null;
  statsLoading: boolean;
  statsError: string | null;
}

// ────────────────────────────────────────────────────────────
// Helper: format time from ISO string
// ────────────────────────────────────────────────────────────

export function formatTime(isoString: string): string {
  const d = new Date(isoString);
  return d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}

// ────────────────────────────────────────────────────────────
// Status badge color mapping
// ────────────────────────────────────────────────────────────

export const STATUS_STYLES: Record<string, string> = {
  scheduled: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  confirmed: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  completed: "bg-muted text-muted-foreground",
  cancelled: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  no_show: "bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300",
};

export const STATUS_LABELS: Record<string, string> = {
  scheduled: "Zaplanowana",
  confirmed: "Potwierdzona",
  completed: "Zakończona",
  cancelled: "Anulowana",
  no_show: "Nieobecność",
};

// ────────────────────────────────────────────────────────────
// Ekran „Dziś” (zadanie 3.4)
// ────────────────────────────────────────────────────────────

/** Strefa czasowa salonów — ta sama, w której /api/dashboard/stats liczy „dziś”. */
export const SALON_TIME_ZONE = "Europe/Warsaw";

/** „Poniedziałek, 30 listopada” — data pod nagłówkiem „Dziś”. */
export function formatTodayHeading(date: Date): string {
  const text = date.toLocaleDateString("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: SALON_TIME_ZONE,
  });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Kwota w złotych: „120 zł”, „89,50 zł”. */
export function formatPrice(amount: number): string {
  return `${amount.toLocaleString("pl-PL", { maximumFractionDigits: 2 })} zł`;
}

/** Wizyty, które już się odbyły albo się nie odbędą — nie są „następne”. */
const FINISHED_STATUSES: ReadonlySet<string> = new Set(["completed", "cancelled", "no_show"]);

/** Pierwsza wizyta, która zaczyna się po `now` i nie jest zamknięta. */
export function pickNextAppointment(
  appointments: readonly TodayAppointment[],
  now: Date,
): TodayAppointment | null {
  const nowMs = now.getTime();
  let next: TodayAppointment | null = null;
  for (const appt of appointments) {
    const startMs = new Date(appt.startTime).getTime();
    if (Number.isNaN(startMs) || startMs <= nowMs || FINISHED_STATUSES.has(appt.status)) continue;
    if (!next || startMs < new Date(next.startTime).getTime()) next = appt;
  }
  return next;
}

/**
 * Adres `tel:` z numeru wpisanego przez salon („+48 600-100-200” → „tel:+48600100200”).
 * Null, gdy w numerze nie ma cyfr — wtedy nie pokazujemy przycisku „Zadzwoń”.
 */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 0) return null;
  return `tel:${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}
