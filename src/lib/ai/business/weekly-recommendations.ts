/**
 * Logika biznesowa dla GET /api/ai/business/weekly-recommendations.
 *
 * Analizuje nadchodzacy tydzien (wizyty, urlopy, grafik, magazyn, opinie,
 * promocje, retencja) i buduje strategiczne rekomendacje tygodniowe
 * wraz z podsumowaniem i rozbiciem dziennym.
 */

import { eq, and, gte, lte, sql, count, desc, asc, notInArray } from "drizzle-orm";
import { FROZEN_PROMOTION_TYPES, isPromotionTypeFrozen } from "@/lib/features";
import {
  appointments,
  clients,
  employees,
  services,
  timeBlocks,
  workSchedules,
  products,
  reviews,
  promotions,
} from "@/lib/schema";
import { pluralPl } from "@/lib/dashboard-first-steps";
import { forSalon } from "@/lib/server/repository";
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  formatSalonDate,
  salonDayEnd,
  salonDayStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";

export interface WeeklyRecommendation {
  id: string;
  type: "strategy" | "staffing" | "marketing" | "revenue" | "preparation" | "warning";
  priority: "high" | "medium" | "low";
  title: string;
  description: string;
  dayOfWeek?: string;
  metric?: string;
  actionLabel?: string;
  actionHref?: string;
}

export interface WeeklySummary {
  weekStart: string;
  weekEnd: string;
  totalAppointments: number;
  estimatedRevenue: number;
  busiestDay: string | null;
  busiestDayCount: number;
  quietestDay: string | null;
  quietestDayCount: number;
  employeesOnVacation: number;
  daysWithNoAppointments: number;
}

export interface WeeklyDayBreakdown {
  date: string;
  dayName: string;
  appointmentCount: number;
  revenue: number;
}

/** Pelny ksztalt odpowiedzi GET /api/ai/business/weekly-recommendations. */
export interface WeeklyRecommendationsResult {
  success: true;
  summary: WeeklySummary;
  recommendations: WeeklyRecommendation[];
  dayBreakdown: WeeklyDayBreakdown[];
  generatedAt: string;
  weekRange: {
    start: string;
    end: string;
  };
}

const DAY_NAMES = [
  "Niedziela",
  "Poniedziałek",
  "Wtorek",
  "Środa",
  "Czwartek",
  "Piątek",
  "Sobota",
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Granice czasowe: nadchodzacy tydzien + okresy historyczne do porownan.
 * Dni liczone w kalendarzu salonu (Europe/Warsaw), nie w strefie procesu (UTC):
 * „jutro” zaczyna sie o polnocy salonu, a tydzien konczy ostatnia ms 7. dnia
 * (doba 23 h albo 25 h w dni zmiany czasu).
 */
export function getWeeklyDateBoundaries(now: Date) {
  const todayKey = dayKeyInSalonZone(now);

  // Calculate the upcoming 7 days (starting tomorrow)
  const weekStartKey = addDaysToDayKey(todayKey, 1);
  const weekStart = salonDayStart(weekStartKey);
  const weekEnd = salonDayEnd(addDaysToDayKey(weekStartKey, 6));

  // Last 30 days for historical comparison (okno kroczace od teraz, nie granica dnia)
  const thirtyDaysAgo = new Date(now.getTime() - 30 * MS_PER_DAY);

  // Previous week for comparison
  const prevWeekStart = salonDayStart(addDaysToDayKey(todayKey, -6));

  return { now, weekStartKey, weekStart, weekEnd, thirtyDaysAgo, prevWeekStart };
}

type WeeklyDateBoundaries = ReturnType<typeof getWeeklyDateBoundaries>;

/** Pobiera rownolegle wszystkie dane potrzebne do rekomendacji tygodniowych. */
async function fetchWeeklyData(
  salonId: string,
  boundaries: WeeklyDateBoundaries
) {
  const { now, weekStart, weekEnd, thirtyDaysAgo, prevWeekStart } = boundaries;
  // Zamrożone typy promocji nie istnieją dla modelu (B2.1): odfiltrowane już
  // w SQL, żeby nie zajmowały miejsc w limit(5).
  const frozenPromotionTypes = FROZEN_PROMOTION_TYPES.filter(isPromotionTypeFrozen);

  const [
    weekAppointments,
    prevWeekAppointmentCount,
    weekTimeBlocks,
    _allEmployees,
    allWorkSchedules,
    lowStockProducts,
    avgRating,
    recentCancellations,
    recentRevenue,
    prevPeriodRevenue,
    topServicesLast30,
    activePromotions,
    totalClients,
    inactiveClients,
  ] = await forSalon(salonId).raw((tx) => Promise.all([
    // Appointments for the upcoming week with full details
    tx
      .select({
        appointmentId: appointments.id,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        status: appointments.status,
        clientId: appointments.clientId,
        clientFirstName: clients.firstName,
        clientLastName: clients.lastName,
        employeeId: appointments.employeeId,
        employeeFirstName: employees.firstName,
        employeeLastName: employees.lastName,
        serviceName: services.name,
        servicePrice: services.basePrice,
        serviceDuration: services.baseDuration,
      })
      .from(appointments)
      .leftJoin(clients, eq(appointments.clientId, clients.id))
      .innerJoin(employees, eq(appointments.employeeId, employees.id))
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, weekStart),
          lte(appointments.startTime, weekEnd),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .orderBy(asc(appointments.startTime)),

    // Previous week appointment count for comparison
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, prevWeekStart),
          lte(appointments.startTime, now),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Time blocks (vacations, breaks) for the upcoming week
    tx
      .select({
        employeeId: timeBlocks.employeeId,
        startTime: timeBlocks.startTime,
        endTime: timeBlocks.endTime,
        blockType: timeBlocks.blockType,
        reason: timeBlocks.reason,
        employeeFirstName: employees.firstName,
        employeeLastName: employees.lastName,
      })
      .from(timeBlocks)
      .innerJoin(employees, eq(timeBlocks.employeeId, employees.id))
      .where(
        and(
          eq(employees.salonId, salonId),
          lte(timeBlocks.startTime, weekEnd),
          gte(timeBlocks.endTime, weekStart)
        )
      ),

    // All active employees
    tx
      .select({
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
      })
      .from(employees)
      .where(
        and(
          eq(employees.salonId, salonId),
          eq(employees.isActive, true)
        )
      ),

    // Work schedules for all days
    tx
      .select({
        employeeId: workSchedules.employeeId,
        dayOfWeek: workSchedules.dayOfWeek,
        startTime: workSchedules.startTime,
        endTime: workSchedules.endTime,
      })
      .from(workSchedules)
      .innerJoin(employees, eq(workSchedules.employeeId, employees.id))
      .where(eq(employees.salonId, salonId)),

    // Low stock products
    tx
      .select({
        name: products.name,
        quantity: products.quantity,
        minQuantity: products.minQuantity,
        unit: products.unit,
      })
      .from(products)
      .where(
        and(
          eq(products.salonId, salonId),
          sql`CAST(${products.quantity} AS numeric) <= COALESCE(CAST(${products.minQuantity} AS numeric), 5)`
        )
      )
      .limit(10),

    // Average rating
    tx
      .select({
        avg: sql<string>`COALESCE(AVG(${reviews.rating}), 0)`,
        count: count(),
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .then((r) => ({
        average: parseFloat(r[0]?.avg ?? "0"),
        totalReviews: r[0]?.count ?? 0,
      })),

    // Cancellations last 30 days
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo),
          sql`${appointments.status} IN ('cancelled', 'no_show')`
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Revenue from completed appointments (last 30 days)
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(appointments.startTime, thirtyDaysAgo),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Revenue from previous 30-day period (for trend)
    tx
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${services.basePrice} AS numeric)), 0)`,
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          eq(appointments.status, "completed"),
          gte(
            appointments.startTime,
            new Date(thirtyDaysAgo.getTime() - 30 * 24 * 60 * 60 * 1000)
          ),
          lte(appointments.startTime, thirtyDaysAgo)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // Top services last 30 days
    tx
      .select({
        serviceName: services.name,
        count: count(),
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .groupBy(services.name)
      .orderBy(desc(count()))
      .limit(5),

    // Active promotions
    tx
      .select({
        id: promotions.id,
        name: promotions.name,
        type: promotions.type,
        startDate: promotions.startDate,
        endDate: promotions.endDate,
      })
      .from(promotions)
      .where(
        and(
          eq(promotions.salonId, salonId),
          eq(promotions.isActive, true),
          frozenPromotionTypes.length > 0
            ? notInArray(promotions.type, [...frozenPromotionTypes])
            : undefined,
          sql`(${promotions.startDate} IS NULL OR ${promotions.startDate} <= ${weekEnd.toISOString()})`,
          sql`(${promotions.endDate} IS NULL OR ${promotions.endDate} >= ${weekStart.toISOString()})`
        )
      )
      .limit(5),

    // Total clients count
    tx
      .select({ count: count() })
      .from(clients)
      .where(eq(clients.salonId, salonId))
      .then((r) => r[0]?.count ?? 0),

    // Inactive clients (no appointment in 60 days)
    tx
      .select({ count: count() })
      .from(clients)
      .where(
        and(
          eq(clients.salonId, salonId),
          sql`${clients.id} NOT IN (
            SELECT DISTINCT ${appointments.clientId}
            FROM ${appointments}
            WHERE ${appointments.salonId} = ${salonId}
            AND ${appointments.startTime} >= ${new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString()}
            AND ${appointments.clientId} IS NOT NULL
          )`
        )
      )
      .then((r) => r[0]?.count ?? 0),
  ]));

  return {
    weekAppointments,
    prevWeekAppointmentCount,
    weekTimeBlocks,
    allEmployees: _allEmployees,
    allWorkSchedules,
    lowStockProducts,
    avgRating,
    recentCancellations,
    recentRevenue,
    prevPeriodRevenue,
    topServicesLast30,
    // Druga linia obrony, gdyby filtr SQL się rozjechał z rejestrem.
    activePromotions: activePromotions.filter((p) => !isPromotionTypeFrozen(p.type)),
    totalClients,
    inactiveClients,
  };
}

type WeeklyData = Awaited<ReturnType<typeof fetchWeeklyData>>;

/**
 * Analizuje dane tygodnia: buduje podsumowanie, rekomendacje
 * (posortowane wg priorytetu) i rozbicie dzienne.
 */
function buildWeeklyAnalysis(
  data: WeeklyData,
  boundaries: WeeklyDateBoundaries
): {
  summary: WeeklySummary;
  recommendations: WeeklyRecommendation[];
  dayBreakdown: WeeklyDayBreakdown[];
} {
  const { weekStartKey, weekStart, weekEnd } = boundaries;
  const {
    weekAppointments,
    prevWeekAppointmentCount,
    weekTimeBlocks,
    allWorkSchedules,
    lowStockProducts,
    avgRating,
    recentCancellations,
    recentRevenue,
    prevPeriodRevenue,
    topServicesLast30,
    activePromotions,
    totalClients,
    inactiveClients,
  } = data;

  // ────────────────────────────────────────────────────────────
  // Analyze weekly data
  // ────────────────────────────────────────────────────────────

  // Group appointments by day of week
  const appointmentsByDay: Record<string, typeof weekAppointments> = {};
  // Klucze to dni salonu: wizyta 00:30 w Warszawie (22:30Z) nalezy do swojego
  // dnia, a nie do poprzedniego dnia kalendarza UTC.
  for (let i = 0; i < 7; i++) {
    appointmentsByDay[addDaysToDayKey(weekStartKey, i)] = [];
  }

  for (const apt of weekAppointments) {
    const dayKey = dayKeyInSalonZone(apt.startTime);
    if (appointmentsByDay[dayKey]) {
      appointmentsByDay[dayKey]!.push(apt);
    }
  }

  // Calculate per-day stats
  const dayStats = Object.entries(appointmentsByDay).map(([dateStr, apts]) => {
    const dayOfWeek = weekdayOfDayKey(dateStr);
    const dayName = DAY_NAMES[dayOfWeek] ?? "Nieznany";
    const revenue = apts.reduce(
      (sum, apt) => sum + (apt.servicePrice ? parseFloat(apt.servicePrice) : 0),
      0
    );
    return {
      dateStr,
      dayName,
      dayOfWeek,
      appointmentCount: apts.length,
      revenue,
      appointments: apts,
    };
  });

  // Find busiest/quietest days
  const sortedByCount = [...dayStats].sort(
    (a, b) => b.appointmentCount - a.appointmentCount
  );
  const busiestDay = sortedByCount[0];
  const quietestDay = sortedByCount[sortedByCount.length - 1];

  // Calculate total estimated revenue
  const totalWeekRevenue = weekAppointments.reduce(
    (sum, apt) => sum + (apt.servicePrice ? parseFloat(apt.servicePrice) : 0),
    0
  );

  // Employees on vacation this week
  const vacationEmployeeIds = new Set(
    weekTimeBlocks
      .filter((tb) => tb.blockType === "vacation" || tb.blockType === "personal")
      .map((tb) => tb.employeeId)
  );

  // Days with zero appointments
  const emptyDays = dayStats.filter((d) => d.appointmentCount === 0);

  // Build summary
  const summary: WeeklySummary = {
    weekStart: formatSalonDate(weekStart, {
      day: "numeric",
      month: "long",
    }),
    weekEnd: formatSalonDate(weekEnd, {
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
    totalAppointments: weekAppointments.length,
    estimatedRevenue: totalWeekRevenue,
    busiestDay: busiestDay && busiestDay.appointmentCount > 0 ? busiestDay.dayName : null,
    busiestDayCount: busiestDay ? busiestDay.appointmentCount : 0,
    quietestDay: quietestDay ? quietestDay.dayName : null,
    quietestDayCount: quietestDay ? quietestDay.appointmentCount : 0,
    employeesOnVacation: vacationEmployeeIds.size,
    daysWithNoAppointments: emptyDays.length,
  };

  // ────────────────────────────────────────────────────────────
  // Generate strategic weekly recommendations
  // ────────────────────────────────────────────────────────────
  const recommendations: WeeklyRecommendation[] = [];

  // 1. WEEK OVERVIEW - Appointment volume comparison
  const weekVolumeDiff = weekAppointments.length - prevWeekAppointmentCount;
  const weekVolumePct =
    prevWeekAppointmentCount > 0
      ? ((weekVolumeDiff / prevWeekAppointmentCount) * 100).toFixed(0)
      : "N/A";

  if (weekAppointments.length === 0) {
    recommendations.push({
      id: "empty-week",
      type: "warning",
      priority: "high",
      title: "Brak zaplanowanych wizyt na przyszły tydzień",
      description: `Na okres ${summary.weekStart} - ${summary.weekEnd} nie ma jeszcze żadnych rezerwacji. Pilnie uruchom kampanię marketingową lub kontakt z klientami, aby wypełnić grafik.`,
      actionLabel: "Dodaj promocję",
      actionHref: "/dashboard/promotions",
    });
  } else {
    const trend =
      weekVolumeDiff > 0
        ? `o ${weekVolumeDiff} więcej niż w ubiegłym tygodniu (+${weekVolumePct}%)`
        : weekVolumeDiff < 0
        ? `o ${Math.abs(weekVolumeDiff)} mniej niż w ubiegłym tygodniu (${weekVolumePct}%)`
        : "tyle samo co w ubiegłym tygodniu";

    recommendations.push({
      id: "week-overview",
      type: "strategy",
      priority: weekVolumeDiff < -3 ? "high" : "low",
      title: `${weekAppointments.length} ${pluralPl(weekAppointments.length, "wizyta zaplanowana", "wizyty zaplanowane", "wizyt zaplanowanych")} na przyszły tydzień`,
      description: `Na okres ${summary.weekStart} - ${summary.weekEnd} zaplanowano ${weekAppointments.length} ${pluralPl(weekAppointments.length, "wizytę", "wizyty", "wizyt")} z szacowanym przychodem ${totalWeekRevenue.toFixed(0)} PLN - ${trend}. ${busiestDay && busiestDay.appointmentCount > 0 ? `Najintensywniejszy dzień: ${busiestDay.dayName} (${busiestDay.appointmentCount} ${pluralPl(busiestDay.appointmentCount, "wizyta", "wizyty", "wizyt")}).` : ""}`,
      metric: `${totalWeekRevenue.toFixed(0)} PLN`,
      actionLabel: "Otwórz kalendarz",
      actionHref: "/dashboard/calendar",
    });
  }

  // 2. EMPTY DAYS - Opportunity to fill gaps
  if (emptyDays.length > 0 && emptyDays.length < 7) {
    // Check which of those days have employees scheduled
    const emptyDayNames = emptyDays
      .filter((d) => {
        // Check if any employee works that day
        return allWorkSchedules.some((ws) => ws.dayOfWeek === d.dayOfWeek);
      })
      .map((d) => d.dayName);

    if (emptyDayNames.length > 0) {
      recommendations.push({
        id: "empty-days",
        type: "marketing",
        priority: "high",
        title: `${emptyDayNames.length} ${pluralPl(emptyDayNames.length, "dzień", "dni", "dni")} bez wizyt w przyszłym tygodniu`,
        description: `${emptyDayNames.join(", ")} - brak zaplanowanych wizyt mimo dostępnych pracowników. Rozważ promocje last-minute lub kontakt z klientami, którzy dawno nie odwiedzili salonu.`,
        metric: `${emptyDayNames.length} ${pluralPl(emptyDayNames.length, "dzień", "dni", "dni")}`,
        actionLabel: "Uruchom promocję",
        actionHref: "/dashboard/promotions",
      });
    }
  }

  // 3. STAFFING - Vacation/absence impact
  if (vacationEmployeeIds.size > 0) {
    const vacEmployeeNames = [
      ...new Set(
        weekTimeBlocks
          .filter(
            (tb) => tb.blockType === "vacation" || tb.blockType === "personal"
          )
          .map((tb) => `${tb.employeeFirstName} ${tb.employeeLastName}`)
      ),
    ];

    // Check if vacationing employees have appointments
    const conflictApts = weekAppointments.filter((apt) =>
      vacationEmployeeIds.has(apt.employeeId)
    );

    recommendations.push({
      id: "vacation-impact",
      type: "staffing",
      priority: conflictApts.length > 0 ? "high" : "medium",
      title: `${vacEmployeeNames.length} ${pluralPl(vacEmployeeNames.length, "pracownik nieobecny", "pracownicy nieobecni", "pracowników nieobecnych")} w przyszłym tygodniu`,
      description: `Nieobecni: ${vacEmployeeNames.join(", ")}. ${conflictApts.length > 0 ? `UWAGA: ${conflictApts.length} ${pluralPl(conflictApts.length, "wizyta jest przypisana", "wizyty są przypisane", "wizyt jest przypisanych")} do nieobecnych pracowników - wymagają przeniesienia!` : "Upewnij się, że pozostali pracownicy mogą obsłużyć wszystkie wizyty."}`,
      ...(conflictApts.length > 0 ? { metric: `${conflictApts.length} ${pluralPl(conflictApts.length, "konflikt", "konflikty", "konfliktów")}` } : {}),
      actionLabel: "Grafik pracowników",
      actionHref: "/dashboard/employees",
    });
  }

  // 4. WORKLOAD BALANCE - Check if appointments are evenly distributed across the week
  const workDays = dayStats.filter((d) =>
    allWorkSchedules.some((ws) => ws.dayOfWeek === d.dayOfWeek)
  );
  if (workDays.length >= 3) {
    const avgPerDay =
      weekAppointments.length / workDays.length;
    const overloadedDays = workDays.filter(
      (d) => d.appointmentCount > avgPerDay * 1.5 && d.appointmentCount >= 5
    );
    const underloadedDays = workDays.filter(
      (d) => d.appointmentCount < avgPerDay * 0.5 && d.appointmentCount >= 0
    );

    if (overloadedDays.length > 0 && underloadedDays.length > 0) {
      recommendations.push({
        id: "workload-balance",
        type: "strategy",
        priority: "medium",
        title: "Nierówny rozkład wizyt w tygodniu",
        description: `${overloadedDays.map((d) => `${d.dayName} (${d.appointmentCount})`).join(", ")} ${overloadedDays.length === 1 ? "ma" : "mają"} dużo więcej wizyt niż ${underloadedDays.map((d) => `${d.dayName} (${d.appointmentCount})`).join(", ")}. Rozważ oferowanie zniżek w mniej popularne dni, aby wyrównać obciążenie.`,
        metric: `${busiestDay?.appointmentCount}:${quietestDay?.appointmentCount}`,
        actionLabel: "Dodaj promocję",
        actionHref: "/dashboard/promotions",
      });
    }
  }

  // 5. REVENUE STRATEGY - Weekly revenue projection vs trends
  if (prevPeriodRevenue > 0) {
    const revenueGrowth =
      ((recentRevenue - prevPeriodRevenue) / prevPeriodRevenue) * 100;

    if (revenueGrowth < -10) {
      recommendations.push({
        id: "revenue-strategy",
        type: "revenue",
        priority: "high",
        title: "Trend spadkowy przychodów - zaplanuj działania",
        description: `Przychody spadły o ${Math.abs(revenueGrowth).toFixed(0)}% w ostatnich 30 dniach (${recentRevenue.toFixed(0)} vs ${prevPeriodRevenue.toFixed(0)} PLN). W tym tygodniu zaplanuj: promocje na popularne usługi, kampanie reaktywacyjne dla nieaktywnych klientów lub pakiety usług premium.`,
        metric: `${revenueGrowth.toFixed(0)}%`,
        actionLabel: "Zobacz raporty",
        actionHref: "/dashboard/reports",
      });
    } else if (revenueGrowth > 15) {
      recommendations.push({
        id: "revenue-momentum",
        type: "revenue",
        priority: "low",
        title: "Utrzymaj pozytywny trend przychodów",
        description: `Przychody wzrosły o ${revenueGrowth.toFixed(0)}% w ostatnim miesiącu. Wykorzystaj ten moment - rozważ wprowadzenie programu lojalnościowego lub usługi premium, aby utrzymać wzrost.`,
        metric: `+${revenueGrowth.toFixed(0)}%`,
        actionLabel: "Zarządzaj usługami",
        actionHref: "/dashboard/services",
      });
    }
  }

  // 6. CANCELLATION RISK - Based on recent cancellation rate
  if (recentCancellations > 0 && weekAppointments.length > 0) {
    // Calculate expected cancellations based on recent rate
    const recentTotal = recentCancellations + weekAppointments.length;
    const cancRate = (recentCancellations / recentTotal) * 100;
    const expectedCancels = Math.round(
      (cancRate / 100) * weekAppointments.length
    );

    if (expectedCancels >= 2) {
      recommendations.push({
        id: "cancellation-risk",
        type: "warning",
        priority: "medium",
        title: "Prognoza anulacji na ten tydzień",
        description: `Na podstawie wskaźnika anulacji ${cancRate.toFixed(0)}% z ostatnich 30 dni szacujemy ~${expectedCancels} anulacji w tym tygodniu. Rozważ wysłanie przypomnień SMS na 24 h przed wizytą i wprowadzenie obowiązkowych zadatków.`,
        metric: `~${expectedCancels} prognoza`,
        actionLabel: "Konfiguruj przypomnienia",
        actionHref: "/dashboard/notifications",
      });
    }
  }

  // 7. INACTIVE CLIENTS - Reactivation opportunity
  if (inactiveClients > 0 && totalClients > 0) {
    const inactivePct = (inactiveClients / totalClients) * 100;
    if (inactivePct > 25) {
      recommendations.push({
        id: "client-reactivation",
        type: "marketing",
        priority: "medium",
        title: "Reaktywuj nieaktywnych klientów",
        description: `${inactiveClients} ${pluralPl(inactiveClients, "klient", "klientów", "klientów")} (${inactivePct.toFixed(0)}%) nie ${inactiveClients === 1 ? "odwiedził" : "odwiedziło"} salonu od 60 dni. Zaplanuj w tym tygodniu kampanię SMS lub e-mail z ofertą specjalną "Wracamy do formy" - to może wypełnić wolne terminy.`,
        metric: `${inactiveClients} ${pluralPl(inactiveClients, "klient", "klientów", "klientów")}`,
        actionLabel: "Lista klientów",
        actionHref: "/dashboard/clients",
      });
    }
  }

  // 8. LOW STOCK - Prepare inventory for the week
  if (lowStockProducts.length > 0) {
    const productNames = lowStockProducts
      .slice(0, 3)
      .map((p) => `${p.name} (${p.quantity} ${p.unit || "szt."})`)
      .join(", ");

    recommendations.push({
      id: "inventory-prep",
      type: "preparation",
      priority: lowStockProducts.length >= 3 ? "high" : "medium",
      title: "Uzupełnij magazyn przed początkiem tygodnia",
      description: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt ma", "produkty mają", "produktów ma")} niski stan: ${productNames}${lowStockProducts.length > 3 ? ` i ${lowStockProducts.length - 3} więcej` : ""}. Zamów produkty teraz, aby uniknąć problemów w trakcie tygodnia.`,
      metric: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt", "produkty", "produktów")}`,
      actionLabel: "Przejdź do magazynu",
      actionHref: "/dashboard/products",
    });
  }

  // 9. TOP SERVICE FOCUS - Strategic suggestion based on popular services
  const topService = topServicesLast30[0];
  if (topService && topService.count >= 5) {
    const weekTopServiceApts = weekAppointments.filter(
      (a) => a.serviceName === topService.serviceName
    );

    recommendations.push({
      id: "service-strategy",
      type: "strategy",
      priority: "low",
      title: `Promuj najpopularniejszą usługę: ${topService.serviceName}`,
      description: `"${topService.serviceName}" to hit ostatnich 30 dni (${topService.count} ${pluralPl(topService.count, "rezerwacja", "rezerwacje", "rezerwacji")}). Na ten tydzień zaplanowano ${weekTopServiceApts.length} ${pluralPl(weekTopServiceApts.length, "taką wizytę", "takie wizyty", "takich wizyt")}. Rozważ pakiet "tydzień ${topService.serviceName}" ze zniżką lub dodanie wariantu premium.`,
      metric: `${topService.count} rez./mies.`,
      actionLabel: "Zarządzaj usługami",
      actionHref: "/dashboard/services",
    });
  }

  // 10. RATING STRATEGY - If rating is below target
  if (avgRating.totalReviews >= 5 && avgRating.average < 4.5) {
    recommendations.push({
      id: "rating-improvement",
      type: "strategy",
      priority: avgRating.average < 4.0 ? "high" : "low",
      title: "Plan poprawy opinii klientów",
      description: `Średnia ocena salonu wynosi ${avgRating.average.toFixed(1)}/5.0 (${avgRating.totalReviews} ${pluralPl(avgRating.totalReviews, "opinia", "opinie", "opinii")}). W tym tygodniu skup się na: personalizacji obsługi, pytaniu zadowolonych klientów o opinie i szybkim reagowaniu na uwagi.`,
      metric: `${avgRating.average.toFixed(1)}/5.0`,
      actionLabel: "Moderuj opinie",
      actionHref: "/dashboard/reviews",
    });
  }

  // 11. ACTIVE PROMOTIONS - Remind about running promotions
  if (activePromotions.length > 0) {
    const promoNames = activePromotions
      .slice(0, 3)
      .map((p) => p.name)
      .join(", ");

    recommendations.push({
      id: "active-promotions",
      type: "marketing",
      priority: "low",
      title: `${activePromotions.length} ${pluralPl(activePromotions.length, "aktywna promocja", "aktywne promocje", "aktywnych promocji")} w tym tygodniu`,
      description: `Trwające promocje: ${promoNames}${activePromotions.length > 3 ? ` i ${activePromotions.length - 3} więcej` : ""}. Upewnij się, że pracownicy znają warunki i informują klientów o dostępnych ofertach.`,
      actionLabel: "Zarządzaj promocjami",
      actionHref: "/dashboard/promotions",
    });
  }

  // Sort: high > medium > low priority
  const priorityOrder = { high: 0, medium: 1, low: 2 };
  recommendations.sort(
    (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]
  );

  return {
    summary,
    recommendations,
    dayBreakdown: dayStats.map((d) => ({
      date: d.dateStr,
      dayName: d.dayName,
      appointmentCount: d.appointmentCount,
      revenue: d.revenue,
    })),
  };
}

/**
 * Glowna funkcja: generuje rekomendacje tygodniowe dla salonu.
 * Zwraca pelny ksztalt odpowiedzi JSON trasy.
 */
export async function generateWeeklyRecommendations(
  salonId: string
): Promise<WeeklyRecommendationsResult> {
  const now = new Date();
  const boundaries = getWeeklyDateBoundaries(now);
  const data = await fetchWeeklyData(salonId, boundaries);
  const { summary, recommendations, dayBreakdown } = buildWeeklyAnalysis(
    data,
    boundaries
  );

  return {
    success: true,
    summary,
    recommendations,
    dayBreakdown,
    generatedAt: now.toISOString(),
    weekRange: {
      start: boundaries.weekStart.toISOString(),
      end: boundaries.weekEnd.toISOString(),
    },
  };
}
