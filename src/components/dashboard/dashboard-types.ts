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

// Same token per status as the calendar blocks (calendar-event.tsx), same opaque surface:
// 15% of the token mixed into --card. Opaque on purpose: the badge also sits on the
// highlighted "next visit" row (--accent), and a translucent tint would take its colour
// from whatever is underneath. The explicit hover: repeats the surface because
// Badge variant="secondary" brings hover:bg-secondary/80, which twMerge keeps otherwise.
// Contrast (text-foreground on this surface, both themes) is pinned in
// __tests__/lib/theme-contrast.test.ts; token parity with the calendar in
// __tests__/lib/status-styles-parity.test.ts.
export const STATUS_STYLES: Record<string, string> = {
  scheduled: "bg-[color:color-mix(in_srgb,var(--warning)_15%,var(--card))] hover:bg-[color:color-mix(in_srgb,var(--warning)_15%,var(--card))] text-foreground",
  confirmed: "bg-[color:color-mix(in_srgb,var(--info)_15%,var(--card))] hover:bg-[color:color-mix(in_srgb,var(--info)_15%,var(--card))] text-foreground",
  completed: "bg-[color:color-mix(in_srgb,var(--success)_15%,var(--card))] hover:bg-[color:color-mix(in_srgb,var(--success)_15%,var(--card))] text-foreground",
  cancelled: "bg-muted hover:bg-muted text-muted-foreground line-through",
  no_show: "bg-[color:color-mix(in_srgb,var(--destructive)_15%,var(--card))] hover:bg-[color:color-mix(in_srgb,var(--destructive)_15%,var(--card))] text-foreground",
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

/** Kwota w złotych: „120 zł”, „89,50 zł” — grosze zawsze dwiema cyframi. */
export function formatPrice(amount: number): string {
  const fractionDigits = Number.isInteger(amount) ? 0 : 2;
  return `${amount.toLocaleString("pl-PL", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })} zł`;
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

/** Polski numer bez kierunkowego ma 9 cyfr; E.164 dopuszcza najwyżej 15. */
const MIN_PHONE_DIGITS = 9;
const MAX_PHONE_DIGITS = 15;

/**
 * Początek wpisu, który jest numerem: cyfry, „+” i separatory. Kończy się na
 * pierwszej literze albo innym znaku („wew. 12”, „, 700 800 900”), więc numer
 * wewnętrzny ani drugi numer nie dokleją się do pierwszego.
 */
const LEADING_PHONE_NUMBER = /^\+?[\d\s().-]+/;

/**
 * Adres `tel:` z numeru wpisanego przez salon („+48 600-100-200” → „tel:+48600100200”).
 * Do adresu trafiają tylko cyfry i opcjonalny „+” na początku. Null, gdy numer
 * ma mniej niż 9 albo więcej niż 15 cyfr — wtedy nie pokazujemy przycisku „Zadzwoń”.
 */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const leading = phone.trim().match(LEADING_PHONE_NUMBER)?.[0];
  if (!leading) return null;
  const digits = leading.replace(/\D/g, "");
  if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) return null;
  return `tel:${leading.startsWith("+") ? "+" : ""}${digits}`;
}
