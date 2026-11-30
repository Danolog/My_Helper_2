/**
 * Logika biznesowa dla GET /api/ai/business/trends.
 *
 * Liczy trendy miesiac-do-miesiaca i tydzien-do-tygodnia (przychody, wizyty,
 * klienci, popularnosc uslug, wyniki pracownikow, anulacje, oceny)
 * oraz generuje wnioski (insights) po polsku.
 */

import { eq, and, gte, lte, sql, count } from "drizzle-orm";
import { employeeLabelsForModel } from "@/lib/ai/employee-labels";
import { appointments, services, employees, clients, reviews } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

export type TrendDirection = "up" | "down" | "stable";

export interface TrendsPeriod {
  currentMonth: string;
  previousMonth: string;
  currentWeek: string;
  previousWeek: string;
}

export interface RevenueTrends {
  currentMonth: number;
  previousMonth: number;
  changePercent: number;
  trend: TrendDirection;
  weeklyCurrentRevenue: number;
  weeklyPreviousRevenue: number;
  weeklyChangePercent: number;
  weeklyTrend: TrendDirection;
  monthlyBreakdown: { month: string; revenue: number }[];
}

export interface AppointmentTrends {
  currentMonth: number;
  previousMonth: number;
  changePercent: number;
  trend: TrendDirection;
  weeklyCurrentCount: number;
  weeklyPreviousCount: number;
  weeklyChangePercent: number;
  weeklyTrend: TrendDirection;
}

export interface ClientTrends {
  newClientsThisMonth: number;
  newClientsPrevMonth: number;
  changePercent: number;
  trend: TrendDirection;
  totalClients: number;
  returningClientsThisMonth: number;
  returningClientsPrevMonth: number;
}

export interface ServicePopularityTrend {
  serviceName: string;
  currentCount: number;
  previousCount: number;
  changePercent: number;
  trend: TrendDirection;
}

export interface EmployeePerformanceTrend {
  /** Imię i nazwisko do interfejsu właściciela; nie trafia do tekstu dla modelu. */
  employeeName: string;
  /** Oznaczenie do tekstu dla modelu z `employeeLabelsForModel` (bez nazwiska). */
  employeeLabel: string;
  currentRevenue: number;
  previousRevenue: number;
  changePercent: number;
  trend: TrendDirection;
}

export interface CancellationTrends {
  currentRate: number;
  previousRate: number;
  trend: TrendDirection;
}

export interface RatingTrends {
  currentAvg: number;
  previousAvg: number;
  currentCount: number;
  previousCount: number;
  trend: TrendDirection;
}

export interface TrendInsight {
  type: "positive" | "negative" | "info";
  /** Treść do interfejsu właściciela (może zawierać imię i nazwisko pracownika). */
  message: string;
  /** Treść do tekstu dla modelu: pracownicy tylko jako `employeeLabel`. */
  messageForModel: string;
}

export interface BusinessTrendsData {
  period: TrendsPeriod;
  revenue: RevenueTrends;
  appointments: AppointmentTrends;
  clients: ClientTrends;
  servicePopularity: ServicePopularityTrend[];
  employeePerformance: EmployeePerformanceTrend[];
  cancellations: CancellationTrends;
  ratings: RatingTrends;
  insights: TrendInsight[];
}

/** Pelny ksztalt odpowiedzi GET /api/ai/business/trends. */
export interface BusinessTrendsResult {
  success: true;
  data: BusinessTrendsData;
}

/** Trend direction based on percentage change relative to a threshold. */
function classifyTrend(
  current: number,
  previous: number,
  threshold = 5
): TrendDirection {
  if (previous === 0) return current > 0 ? "up" : "stable";
  const changePercent = ((current - previous) / previous) * 100;
  if (changePercent > threshold) return "up";
  if (changePercent < -threshold) return "down";
  return "stable";
}

/** Percentage change between two values, handling zero denominator. */
function computeChange(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return ((current - previous) / previous) * 100;
}

/** Round a number to a given number of decimal places. */
function round(value: number, decimals = 1): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Returns the Monday of the week that contains the given date.
 * Uses ISO week definition (Monday = start of week).
 */
function getMonday(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  // getDay() returns 0 for Sunday, so shift to make Monday=0
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Format a date as YYYY-MM for monthly labels. */
function formatYearMonth(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Granice czasowe dla porownan miesiac/tydzien. */
function getTrendsDateBoundaries(now: Date) {
  // Current month: first day of this month to now
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  // Previous month: first day to last day of previous month
  const previousMonthStart = new Date(
    now.getFullYear(),
    now.getMonth() - 1,
    1
  );
  const previousMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  previousMonthEnd.setHours(23, 59, 59, 999);

  // Current week: Monday of this week to now
  const currentWeekStart = getMonday(now);

  // Previous week: Monday of previous week to Sunday of previous week
  const previousWeekStart = new Date(currentWeekStart);
  previousWeekStart.setDate(previousWeekStart.getDate() - 7);
  const previousWeekEnd = new Date(currentWeekStart);
  previousWeekEnd.setDate(previousWeekEnd.getDate() - 1);
  previousWeekEnd.setHours(23, 59, 59, 999);

  // Last 3 months boundary (for monthly breakdown)
  const threeMonthsAgoStart = new Date(
    now.getFullYear(),
    now.getMonth() - 2,
    1
  );

  return {
    now,
    currentMonthStart,
    previousMonthStart,
    previousMonthEnd,
    currentWeekStart,
    previousWeekStart,
    previousWeekEnd,
    threeMonthsAgoStart,
  };
}

type TrendsDateBoundaries = ReturnType<typeof getTrendsDateBoundaries>;

/** Wiersz przychodu pracownika z jednego miesiąca (wynik zapytania). */
export interface EmployeeRevenueRow {
  employeeId: string;
  firstName: string | null;
  lastName: string | null;
  revenue: string | null;
}

/**
 * Wyniki pracowników z bieżącego i poprzedniego miesiąca, posortowane malejąco
 * po przychodzie bieżącym. `employeeName` (imię i nazwisko) jest dla interfejsu;
 * `employeeLabel` dla modelu liczy `employeeLabelsForModel` na całej liście,
 * więc inicjał nazwiska pojawia się tylko przy powtórzonym imieniu.
 */
export function buildEmployeePerformance(
  currentRows: readonly EmployeeRevenueRow[],
  previousRows: readonly EmployeeRevenueRow[]
): EmployeePerformanceTrend[] {
  const currentById = new Map(currentRows.map((e) => [e.employeeId, e]));
  const previousById = new Map(previousRows.map((e) => [e.employeeId, e]));
  const employeeIds = Array.from(
    new Set([...currentById.keys(), ...previousById.keys()])
  );

  // Dane osoby z bieżącego miesiąca, a gdy jej tam nie ma — z poprzedniego.
  const people = employeeIds.map(
    (id) => currentById.get(id) ?? previousById.get(id)
  );
  const labels = employeeLabelsForModel(
    people.map((p) => ({
      firstName: p?.firstName ?? null,
      lastName: p?.lastName ?? null,
    }))
  );

  const performance = employeeIds.map((employeeId, i) => {
    const person = people[i];
    const currentRevenue = parseFloat(currentById.get(employeeId)?.revenue ?? "0");
    const previousRevenue = parseFloat(previousById.get(employeeId)?.revenue ?? "0");
    const fullName = [person?.firstName, person?.lastName]
      .filter((part): part is string => typeof part === "string" && part.trim() !== "")
      .join(" ");

    return {
      employeeName: fullName || "Nieznany pracownik",
      employeeLabel: labels[i]!,
      currentRevenue: round(currentRevenue, 2),
      previousRevenue: round(previousRevenue, 2),
      changePercent: round(computeChange(currentRevenue, previousRevenue)),
      trend: classifyTrend(currentRevenue, previousRevenue),
    };
  });

  performance.sort((a, b) => b.currentRevenue - a.currentRevenue);
  return performance;
}

/**
 * Wniosek o pracowniku z najwyższym przychodem w bieżącym miesiącu (lista
 * posortowana jak z `buildEmployeePerformance`). Interfejs dostaje imię
 * i nazwisko, model tylko `employeeLabel`. Brak przychodu daje `null`.
 */
export function topPerformerInsight(
  employeePerformance: readonly EmployeePerformanceTrend[]
): TrendInsight | null {
  const top = employeePerformance[0];
  if (!top || top.currentRevenue <= 0) return null;
  const prefix = "Najlepszy wynik przychodowy:";
  const amount = `(${top.currentRevenue} PLN)`;
  return {
    type: "info",
    message: `${prefix} ${top.employeeName} ${amount}`,
    messageForModel: `${prefix} ${top.employeeLabel} ${amount}`,
  };
}

/** Pobiera rownolegle wszystkie agregaty potrzebne do wyliczenia trendow. */
async function fetchTrendsData(
  salonId: string,
  boundaries: TrendsDateBoundaries
) {
  const {
    now,
    currentMonthStart,
    previousMonthStart,
    previousMonthEnd,
    currentWeekStart,
    previousWeekStart,
    previousWeekEnd,
    threeMonthsAgoStart,
  } = boundaries;

  const [
    // Revenue: current month
    revenueCurrentMonth,
    // Revenue: previous month
    revenuePreviousMonth,
    // Revenue: current week
    revenueCurrentWeek,
    // Revenue: previous week
    revenuePreviousWeek,
    // Revenue: monthly breakdown (last 3 months)
    revenueMonthlyBreakdown,
    // Appointments: current month count
    appointmentsCurrentMonth,
    // Appointments: previous month count
    appointmentsPreviousMonth,
    // Appointments: current week count
    appointmentsCurrentWeek,
    // Appointments: previous week count
    appointmentsPreviousWeek,
    // Clients: new this month
    newClientsCurrentMonth,
    // Clients: new previous month
    newClientsPreviousMonth,
    // Clients: total
    totalClients,
    // Clients: returning this month (had appointment this month AND before this month)
    returningClientsCurrentMonth,
    // Clients: returning previous month
    returningClientsPreviousMonth,
    // Service popularity: current month
    servicePopularityCurrentMonth,
    // Service popularity: previous month
    servicePopularityPreviousMonth,
    // Employee performance: current month revenue
    employeeRevenueCurrentMonth,
    // Employee performance: previous month revenue
    employeeRevenuePreviousMonth,
    // Cancellations: current month
    cancellationsCurrentMonth,
    // Cancellations: previous month
    cancellationsPreviousMonth,
    // Total appointments current month (for cancellation rate)
    totalApptsCurrentMonth,
    // Total appointments previous month (for cancellation rate)
    totalApptsPreviousMonth,
    // Ratings: current month average
    ratingsCurrentMonth,
    // Ratings: previous month average
    ratingsPreviousMonth,
  ] = await forSalon(salonId).raw((tx) => Promise.all([
    // Revenue: current month (completed appointments)
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Revenue: previous month
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Revenue: current week
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, currentWeekStart),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Revenue: previous week
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, previousWeekStart),
          lte(appointments.startTime, previousWeekEnd)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Revenue: monthly breakdown for last 3 months
    tx
      .select({
        month: sql<string>`TO_CHAR(${appointments.startTime}, 'YYYY-MM')`,
        revenue: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, threeMonthsAgoStart),
          lte(appointments.startTime, now)
        )
      )
      .groupBy(sql`TO_CHAR(${appointments.startTime}, 'YYYY-MM')`)
      .orderBy(sql`TO_CHAR(${appointments.startTime}, 'YYYY-MM')`),

    // Appointments: current month
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Appointments: previous month
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Appointments: current week
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentWeekStart),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Appointments: previous week
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousWeekStart),
          lte(appointments.startTime, previousWeekEnd)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Clients: new this month
    tx
      .select({ count: count() })
      .from(clients)
      .where(
        and(
          eq(clients.salonId, salonId),
          gte(clients.createdAt, currentMonthStart)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Clients: new previous month
    tx
      .select({ count: count() })
      .from(clients)
      .where(
        and(
          eq(clients.salonId, salonId),
          gte(clients.createdAt, previousMonthStart),
          lte(clients.createdAt, previousMonthEnd)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Clients: total
    tx
      .select({ count: count() })
      .from(clients)
      .where(eq(clients.salonId, salonId))
      .then((r) => r[0]?.count ?? 0),

    // Returning clients this month: clients who booked this month AND had
    // at least one completed appointment before this month
    tx
      .select({
        count:
          sql<number>`COUNT(DISTINCT ${appointments.clientId})`,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now),
          sql`${appointments.clientId} IN (
            SELECT DISTINCT "client_id"
            FROM "appointments"
            WHERE "salon_id" = ${salonId}
              AND "status" = 'completed'
              AND "start_time" < ${currentMonthStart.toISOString()}::timestamp
              AND "client_id" IS NOT NULL
          )`
        )
      )
      .then((r) => Number(r[0]?.count ?? 0)),

    // Returning clients previous month
    tx
      .select({
        count:
          sql<number>`COUNT(DISTINCT ${appointments.clientId})`,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd),
          sql`${appointments.clientId} IN (
            SELECT DISTINCT "client_id"
            FROM "appointments"
            WHERE "salon_id" = ${salonId}
              AND "status" = 'completed'
              AND "start_time" < ${previousMonthStart.toISOString()}::timestamp
              AND "client_id" IS NOT NULL
          )`
        )
      )
      .then((r) => Number(r[0]?.count ?? 0)),

    // Service popularity: current month (count per service)
    tx
      .select({
        serviceId: services.id,
        serviceName: services.name,
        count: count(),
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now)
        )
      )
      .groupBy(services.id, services.name),

    // Service popularity: previous month
    tx
      .select({
        serviceId: services.id,
        serviceName: services.name,
        count: count(),
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd)
        )
      )
      .groupBy(services.id, services.name),

    // Employee revenue: current month
    tx
      .select({
        employeeId: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        revenue: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(employees, eq(appointments.employeeId, employees.id))
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now)
        )
      )
      .groupBy(employees.id, employees.firstName, employees.lastName),

    // Employee revenue: previous month
    tx
      .select({
        employeeId: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        revenue: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric) - COALESCE(CAST(${appointments.discountAmount} AS numeric), 0)), 0)`,
      })
      .from(appointments)
      .innerJoin(employees, eq(appointments.employeeId, employees.id))
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd)
        )
      )
      .groupBy(employees.id, employees.firstName, employees.lastName),

    // Cancellations: current month (cancelled + no_show)
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now),
          sql`${appointments.status} IN ('cancelled', 'no_show')`
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Cancellations: previous month
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd),
          sql`${appointments.status} IN ('cancelled', 'no_show')`
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Total appointments current month (for cancellation rate denominator)
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, currentMonthStart),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Total appointments previous month (for cancellation rate denominator)
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, previousMonthStart),
          lte(appointments.startTime, previousMonthEnd)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Ratings: current month average
    tx
      .select({
        avg: sql<string>`COALESCE(AVG(${reviews.rating}), 0)`,
        count: count(),
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          gte(reviews.createdAt, currentMonthStart),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .then((r) => ({
        average: parseFloat(r[0]?.avg ?? "0"),
        count: r[0]?.count ?? 0,
      })),

    // Ratings: previous month average
    tx
      .select({
        avg: sql<string>`COALESCE(AVG(${reviews.rating}), 0)`,
        count: count(),
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          gte(reviews.createdAt, previousMonthStart),
          lte(reviews.createdAt, previousMonthEnd),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .then((r) => ({
        average: parseFloat(r[0]?.avg ?? "0"),
        count: r[0]?.count ?? 0,
      })),
  ]));

  return {
    revenueCurrentMonth,
    revenuePreviousMonth,
    revenueCurrentWeek,
    revenuePreviousWeek,
    revenueMonthlyBreakdown,
    appointmentsCurrentMonth,
    appointmentsPreviousMonth,
    appointmentsCurrentWeek,
    appointmentsPreviousWeek,
    newClientsCurrentMonth,
    newClientsPreviousMonth,
    totalClients,
    returningClientsCurrentMonth,
    returningClientsPreviousMonth,
    servicePopularityCurrentMonth,
    servicePopularityPreviousMonth,
    employeeRevenueCurrentMonth,
    employeeRevenuePreviousMonth,
    cancellationsCurrentMonth,
    cancellationsPreviousMonth,
    totalApptsCurrentMonth,
    totalApptsPreviousMonth,
    ratingsCurrentMonth,
    ratingsPreviousMonth,
  };
}

type TrendsData = Awaited<ReturnType<typeof fetchTrendsData>>;

/** Wylicza metryki pochodne, wnioski (insights) i etykiety okresow. */
function buildTrendsData(
  data: TrendsData,
  boundaries: TrendsDateBoundaries
): BusinessTrendsData {
  const {
    revenueCurrentMonth,
    revenuePreviousMonth,
    revenueCurrentWeek,
    revenuePreviousWeek,
    revenueMonthlyBreakdown,
    appointmentsCurrentMonth,
    appointmentsPreviousMonth,
    appointmentsCurrentWeek,
    appointmentsPreviousWeek,
    newClientsCurrentMonth,
    newClientsPreviousMonth,
    totalClients,
    returningClientsCurrentMonth,
    returningClientsPreviousMonth,
    servicePopularityCurrentMonth,
    servicePopularityPreviousMonth,
    employeeRevenueCurrentMonth,
    employeeRevenuePreviousMonth,
    cancellationsCurrentMonth,
    cancellationsPreviousMonth,
    totalApptsCurrentMonth,
    totalApptsPreviousMonth,
    ratingsCurrentMonth,
    ratingsPreviousMonth,
  } = data;

  const {
    now,
    previousMonthStart,
    currentWeekStart,
    previousWeekStart,
    previousWeekEnd,
  } = boundaries;

  // --- Compute derived metrics ---

  // Revenue trends
  const revenueMonthlyChange = computeChange(
    revenueCurrentMonth,
    revenuePreviousMonth
  );
  const revenueWeeklyChange = computeChange(
    revenueCurrentWeek,
    revenuePreviousWeek
  );

  const revenue = {
    currentMonth: round(revenueCurrentMonth, 2),
    previousMonth: round(revenuePreviousMonth, 2),
    changePercent: round(revenueMonthlyChange),
    trend: classifyTrend(revenueCurrentMonth, revenuePreviousMonth),
    weeklyCurrentRevenue: round(revenueCurrentWeek, 2),
    weeklyPreviousRevenue: round(revenuePreviousWeek, 2),
    weeklyChangePercent: round(revenueWeeklyChange),
    weeklyTrend: classifyTrend(revenueCurrentWeek, revenuePreviousWeek),
    monthlyBreakdown: revenueMonthlyBreakdown.map((row) => ({
      month: row.month,
      revenue: round(parseFloat(row.revenue), 2),
    })),
  };

  // Appointment trends
  const appointmentsMonthlyChange = computeChange(
    appointmentsCurrentMonth,
    appointmentsPreviousMonth
  );
  const appointmentsWeeklyChange = computeChange(
    appointmentsCurrentWeek,
    appointmentsPreviousWeek
  );

  const appointmentTrends = {
    currentMonth: appointmentsCurrentMonth,
    previousMonth: appointmentsPreviousMonth,
    changePercent: round(appointmentsMonthlyChange),
    trend: classifyTrend(appointmentsCurrentMonth, appointmentsPreviousMonth),
    weeklyCurrentCount: appointmentsCurrentWeek,
    weeklyPreviousCount: appointmentsPreviousWeek,
    weeklyChangePercent: round(appointmentsWeeklyChange),
    weeklyTrend: classifyTrend(
      appointmentsCurrentWeek,
      appointmentsPreviousWeek
    ),
  };

  // Client trends
  const clientChange = computeChange(
    newClientsCurrentMonth,
    newClientsPreviousMonth
  );

  const clientTrends = {
    newClientsThisMonth: newClientsCurrentMonth,
    newClientsPrevMonth: newClientsPreviousMonth,
    changePercent: round(clientChange),
    trend: classifyTrend(newClientsCurrentMonth, newClientsPreviousMonth),
    totalClients,
    returningClientsThisMonth: returningClientsCurrentMonth,
    returningClientsPrevMonth: returningClientsPreviousMonth,
  };

  // Service popularity trends - merge current and previous month data
  const serviceCurrentMap = new Map(
    servicePopularityCurrentMonth.map((s) => [s.serviceId, s])
  );
  const servicePreviousMap = new Map(
    servicePopularityPreviousMonth.map((s) => [s.serviceId, s])
  );

  // Combine all service IDs from both periods
  const allServiceIds = new Set([
    ...serviceCurrentMap.keys(),
    ...servicePreviousMap.keys(),
  ]);

  const servicePopularity = Array.from(allServiceIds).map((serviceId) => {
    const current = serviceCurrentMap.get(serviceId);
    const previous = servicePreviousMap.get(serviceId);
    const currentCount = current?.count ?? 0;
    const previousCount = previous?.count ?? 0;
    const serviceName =
      current?.serviceName ?? previous?.serviceName ?? "Nieznana usluga";

    return {
      serviceName,
      currentCount,
      previousCount,
      changePercent: round(computeChange(currentCount, previousCount)),
      trend: classifyTrend(currentCount, previousCount),
    };
  });

  // Sort by current count descending so most popular services appear first
  servicePopularity.sort((a, b) => b.currentCount - a.currentCount);

  const employeePerformance = buildEmployeePerformance(
    employeeRevenueCurrentMonth,
    employeeRevenuePreviousMonth
  );

  // Cancellation trends
  const currentCancellationRate =
    totalApptsCurrentMonth > 0
      ? (cancellationsCurrentMonth / totalApptsCurrentMonth) * 100
      : 0;
  const previousCancellationRate =
    totalApptsPreviousMonth > 0
      ? (cancellationsPreviousMonth / totalApptsPreviousMonth) * 100
      : 0;

  const cancellations = {
    currentRate: round(currentCancellationRate),
    previousRate: round(previousCancellationRate),
    trend: classifyTrend(currentCancellationRate, previousCancellationRate),
  };

  // Rating trends
  const ratings = {
    currentAvg: round(ratingsCurrentMonth.average, 2),
    previousAvg: round(ratingsPreviousMonth.average, 2),
    currentCount: ratingsCurrentMonth.count,
    previousCount: ratingsPreviousMonth.count,
    trend: classifyTrend(
      ratingsCurrentMonth.average,
      ratingsPreviousMonth.average
    ),
  };

  // --- Generate insights in Polish ---
  // Wnioski bez danych osobowych: ten sam tekst dla interfejsu i modelu
  // (`messageForModel` dopisywany na końcu); wniosek o pracowniku osobno.
  const insights: Omit<TrendInsight, "messageForModel">[] = [];

  // Revenue insights
  if (revenue.trend === "up") {
    insights.push({
      type: "positive",
      message: `Przychody wzrosly o ${Math.abs(revenue.changePercent)}% w porownaniu z poprzednim miesiacem`,
    });
  } else if (revenue.trend === "down") {
    insights.push({
      type: "negative",
      message: `Przychody spadly o ${Math.abs(revenue.changePercent)}% w porownaniu z poprzednim miesiacem`,
    });
  } else {
    insights.push({
      type: "info",
      message: "Przychody utrzymuja sie na stabilnym poziomie",
    });
  }

  // Appointment insights
  if (appointmentTrends.trend === "up") {
    insights.push({
      type: "positive",
      message: `Liczba wizyt wzrosla o ${Math.abs(appointmentTrends.changePercent)}% w porownaniu z poprzednim miesiacem`,
    });
  } else if (appointmentTrends.trend === "down") {
    insights.push({
      type: "negative",
      message: `Liczba wizyt spadla o ${Math.abs(appointmentTrends.changePercent)}% w porownaniu z poprzednim miesiacem`,
    });
  }

  // New client insights
  if (newClientsCurrentMonth > 0) {
    insights.push({
      type: "info",
      message: `Pozyskano ${newClientsCurrentMonth} nowych klientow w tym miesiacu`,
    });
  }

  if (clientTrends.trend === "up" && newClientsPreviousMonth > 0) {
    insights.push({
      type: "positive",
      message: `Pozyskiwanie klientow wzroslo o ${Math.abs(clientTrends.changePercent)}% wzgledem poprzedniego miesiaca`,
    });
  } else if (clientTrends.trend === "down") {
    insights.push({
      type: "negative",
      message: `Pozyskiwanie nowych klientow spadlo o ${Math.abs(clientTrends.changePercent)}% wzgledem poprzedniego miesiaca`,
    });
  }

  // Service popularity insights - highlight declining services
  for (const svc of servicePopularity) {
    if (svc.trend === "down" && svc.previousCount > 0) {
      insights.push({
        type: "negative",
        message: `Usluga '${svc.serviceName}' odnotowala spadek popularnosci o ${Math.abs(svc.changePercent)}%`,
      });
    }
  }

  // Highlight the most growing service
  const growingServices = servicePopularity.filter(
    (s) => s.trend === "up" && s.previousCount > 0
  );
  if (growingServices.length > 0) {
    const top = growingServices.sort(
      (a, b) => b.changePercent - a.changePercent
    )[0]!;
    insights.push({
      type: "positive",
      message: `Usluga '${top.serviceName}' zyskala na popularnosci - wzrost o ${top.changePercent}%`,
    });
  }

  // Cancellation insights
  if (cancellations.trend === "down") {
    insights.push({
      type: "positive",
      message: `Wskaznik anulacji spadl z ${cancellations.previousRate}% do ${cancellations.currentRate}%`,
    });
  } else if (cancellations.trend === "up") {
    insights.push({
      type: "negative",
      message: `Wskaznik anulacji wzrosl z ${cancellations.previousRate}% do ${cancellations.currentRate}%`,
    });
  }

  // Rating insights
  if (ratings.trend === "up") {
    insights.push({
      type: "positive",
      message: `Srednia ocena wzrosla z ${ratings.previousAvg} do ${ratings.currentAvg}`,
    });
  } else if (ratings.trend === "down") {
    insights.push({
      type: "negative",
      message: `Srednia ocena spadla z ${ratings.previousAvg} do ${ratings.currentAvg}`,
    });
  }

  const topPerformer = topPerformerInsight(employeePerformance);

  // --- Build period labels ---
  const period = {
    currentMonth: formatYearMonth(now),
    previousMonth: formatYearMonth(previousMonthStart),
    currentWeek: `${currentWeekStart.toISOString().split("T")[0]} - ${now.toISOString().split("T")[0]}`,
    previousWeek: `${previousWeekStart.toISOString().split("T")[0]} - ${previousWeekEnd.toISOString().split("T")[0]}`,
  };

  return {
    period,
    revenue,
    appointments: appointmentTrends,
    clients: clientTrends,
    servicePopularity,
    employeePerformance,
    cancellations,
    ratings,
    insights: [
      ...insights.map((i) => ({ ...i, messageForModel: i.message })),
      ...(topPerformer ? [topPerformer] : []),
    ],
  };
}

/**
 * Glowna funkcja: liczy trendy biznesowe salonu.
 * Zwraca pelny ksztalt odpowiedzi JSON trasy.
 */
export async function generateBusinessTrends(
  salonId: string
): Promise<BusinessTrendsResult> {
  const now = new Date();
  const boundaries = getTrendsDateBoundaries(now);
  const data = await fetchTrendsData(salonId, boundaries);

  return {
    success: true,
    data: buildTrendsData(data, boundaries),
  };
}
