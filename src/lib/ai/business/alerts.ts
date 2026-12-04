/**
 * Logika biznesowa dla GET /api/ai/business/alerts.
 *
 * Wykrywa problemy w danych salonu (spadki rezerwacji/przychodow, anulacje,
 * no-show, opinie, magazyn, retencja klientow, obciazenie pracownikow)
 * i buduje liste alertow posortowana wg waznosci.
 */

import { eq, and, gte, lte, sql, count, desc } from "drizzle-orm";
import {
  appointments,
  clients,
  employees,
  services,
  reviews,
  products,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { pluralPl } from "@/lib/dashboard-first-steps";

/**
 * Severity levels for business alerts.
 * - critical: Requires immediate attention (severe drops, major issues)
 * - warning: Notable problem that should be addressed soon
 * - info: Informational trend to monitor
 */
export type AlertSeverity = "critical" | "warning" | "info";

export interface BusinessAlert {
  id: string;
  severity: AlertSeverity;
  category: string;
  title: string;
  problem: string;
  impact: string;
  suggestions: string[];
  metric: {
    label: string;
    current: number | string;
    previous: number | string;
    changePercent: number;
    unit: string;
  };
  actionHref?: string;
  actionLabel?: string;
}

/** Pelny ksztalt odpowiedzi GET /api/ai/business/alerts. */
export interface BusinessAlertsResult {
  success: true;
  alerts: BusinessAlert[];
  totalAlerts: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  generatedAt: string;
  dataRange: {
    from: string;
    to: string;
  };
}

function computeChangePercent(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 100 * 10) / 10;
}

/** Granice czasowe uzywane w zapytaniach i w polu dataRange. */
function getAlertDateBoundaries(now: Date) {
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const sixtyDaysAgo = new Date(now);
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const fourteenDaysAgo = new Date(now);
  fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 14);
  const sevenDaysFromNow = new Date(now);
  sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

  return {
    now,
    thirtyDaysAgo,
    sixtyDaysAgo,
    sevenDaysAgo,
    fourteenDaysAgo,
    sevenDaysFromNow,
  };
}

type AlertDateBoundaries = ReturnType<typeof getAlertDateBoundaries>;

/** Pobiera rownolegle wszystkie dane potrzebne do wykrywania problemow. */
async function fetchAlertsData(
  salonId: string,
  boundaries: AlertDateBoundaries
) {
  const {
    now,
    thirtyDaysAgo,
    sixtyDaysAgo,
    sevenDaysAgo,
    fourteenDaysAgo,
    sevenDaysFromNow,
  } = boundaries;

  // Gather all data in parallel for comprehensive problem detection
  const [
    // Appointments: current 30 days vs previous 30 days
    recentAppointmentCount,
    previousAppointmentCount,
    // Revenue: current 30 days vs previous 30 days
    recentRevenue,
    previousRevenue,
    // Recent week vs previous week appointments
    thisWeekAppointments,
    lastWeekAppointments,
    // Appointment statuses (for cancellation & no-show)
    appointmentsByStatus,
    // Previous period statuses (for cancellation rate comparison)
    previousAppointmentsByStatus,
    // Review quality
    recentLowReviews,
    avgRatingRecent,
    avgRatingPrevious,
    // Low stock products
    lowStockProducts,
    // Upcoming appointments (next 7 days)
    upcomingAppointments,
    // Inactive clients (no visit in 60 days)
    inactiveClientCount,
    totalClientCount,
    // Services declining in popularity
    servicesCurrent,
    servicesPrevious,
    // Employee workload
    employeeWorkload,
  ] = await forSalon(salonId).raw((tx) => Promise.all([
    // Recent appointments count (last 30 days)
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Previous 30-day period appointments
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, sixtyDaysAgo),
          lte(appointments.startTime, thirtyDaysAgo)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Revenue current 30 days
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

    // Revenue previous 30 days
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
          gte(appointments.startTime, sixtyDaysAgo),
          lte(appointments.startTime, thirtyDaysAgo)
        )
      )
      .then((r) => parseFloat(r[0]?.total ?? "0")),

    // This week appointments
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, sevenDaysAgo),
          lte(appointments.startTime, now)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Last week appointments
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, fourteenDaysAgo),
          lte(appointments.startTime, sevenDaysAgo)
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Current period appointment statuses
    tx
      .select({
        status: appointments.status,
        count: count(),
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo),
          lte(appointments.startTime, now)
        )
      )
      .groupBy(appointments.status),

    // Previous period appointment statuses
    tx
      .select({
        status: appointments.status,
        count: count(),
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, sixtyDaysAgo),
          lte(appointments.startTime, thirtyDaysAgo)
        )
      )
      .groupBy(appointments.status),

    // Recent low reviews (1-3 stars, last 30 days)
    tx
      .select({
        rating: reviews.rating,
        comment: reviews.comment,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          lte(reviews.rating, 3),
          gte(reviews.createdAt, thirtyDaysAgo)
        )
      )
      .orderBy(desc(reviews.createdAt))
      .limit(10),

    // Average rating last 30 days
    tx
      .select({
        avg: sql<string>`COALESCE(AVG(${reviews.rating}), 0)`,
        count: count(),
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          gte(reviews.createdAt, thirtyDaysAgo),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .then((r) => ({
        average: parseFloat(r[0]?.avg ?? "0"),
        total: r[0]?.count ?? 0,
      })),

    // Average rating previous 30 days
    tx
      .select({
        avg: sql<string>`COALESCE(AVG(${reviews.rating}), 0)`,
        count: count(),
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          gte(reviews.createdAt, sixtyDaysAgo),
          lte(reviews.createdAt, thirtyDaysAgo),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .then((r) => ({
        average: parseFloat(r[0]?.avg ?? "0"),
        total: r[0]?.count ?? 0,
      })),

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

    // Upcoming appointments (next 7 days)
    tx
      .select({ count: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, now),
          lte(appointments.startTime, sevenDaysFromNow),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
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
            AND ${appointments.startTime} >= ${sixtyDaysAgo.toISOString()}
            AND ${appointments.clientId} IS NOT NULL
          )`
        )
      )
      .then((r) => r[0]?.count ?? 0),

    // Total clients
    tx
      .select({ count: count() })
      .from(clients)
      .where(eq(clients.salonId, salonId))
      .then((r) => r[0]?.count ?? 0),

    // Service popularity current period
    tx
      .select({
        serviceName: services.name,
        serviceId: services.id,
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
      .groupBy(services.name, services.id),

    // Service popularity previous period
    tx
      .select({
        serviceName: services.name,
        serviceId: services.id,
        count: count(),
      })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, sixtyDaysAgo),
          lte(appointments.startTime, thirtyDaysAgo),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .groupBy(services.name, services.id),

    // Employee workload (appointments per employee)
    tx
      .select({
        firstName: employees.firstName,
        lastName: employees.lastName,
        count: count(),
      })
      .from(appointments)
      .innerJoin(employees, eq(appointments.employeeId, employees.id))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .groupBy(employees.firstName, employees.lastName)
      .orderBy(count()),
  ]));

  return {
    recentAppointmentCount,
    previousAppointmentCount,
    recentRevenue,
    previousRevenue,
    thisWeekAppointments,
    lastWeekAppointments,
    appointmentsByStatus,
    previousAppointmentsByStatus,
    recentLowReviews,
    avgRatingRecent,
    avgRatingPrevious,
    lowStockProducts,
    upcomingAppointments,
    inactiveClientCount,
    totalClientCount,
    servicesCurrent,
    servicesPrevious,
    employeeWorkload,
  };
}

type AlertsData = Awaited<ReturnType<typeof fetchAlertsData>>;

/** Buduje liste alertow na podstawie zebranych danych i sortuje wg waznosci. */
function buildAlerts(data: AlertsData): BusinessAlert[] {
  const {
    recentAppointmentCount,
    previousAppointmentCount,
    recentRevenue,
    previousRevenue,
    thisWeekAppointments,
    lastWeekAppointments,
    appointmentsByStatus,
    previousAppointmentsByStatus,
    recentLowReviews,
    avgRatingRecent,
    avgRatingPrevious,
    lowStockProducts,
    upcomingAppointments,
    inactiveClientCount,
    totalClientCount,
    servicesCurrent,
    servicesPrevious,
    employeeWorkload,
  } = data;

  // ── Generate alerts based on detected problems ──

  const alerts: BusinessAlert[] = [];

  // ─── 1. BOOKING DECLINE ALERT ───
  if (previousAppointmentCount > 0) {
    const bookingChange = computeChangePercent(
      recentAppointmentCount,
      previousAppointmentCount
    );
    if (bookingChange < -20) {
      alerts.push({
        id: "booking-severe-decline",
        severity: "critical",
        category: "Wizyty",
        title: "Znaczny spadek liczby rezerwacji",
        problem: `Liczba wizyt spadła o ${Math.abs(bookingChange)}% w porównaniu z poprzednim okresem (z ${previousAppointmentCount} do ${recentAppointmentCount} wizyt w ciągu 30 dni). To poważny trend spadkowy wymagający natychmiastowej reakcji.`,
        impact: `Przy utrzymaniu tego trendu możesz stracić ok. ${Math.round((previousAppointmentCount - recentAppointmentCount) * 1.5)} wizyt w następnym kwartale, co przekłada się na znaczny spadek przychodów.`,
        suggestions: [
          "Uruchom kampanię promocyjną dla stałych klientów (np. -15% na następną wizytę)",
          "Skontaktuj się z klientami, którzy dawno nie odwiedzili salonu - wyślij SMS z ofertą specjalną",
          "Sprawdź grafik pracowników - może brakuje wolnych terminów w popularnych godzinach",
          "Rozważ wprowadzenie nowej usługi lub pakietu, który przyciągnie nowych klientów",
          "Sprawdź opinie klientów - może jest problem z jakością usług",
        ],
        metric: {
          label: "Zmiana liczby wizyt",
          current: recentAppointmentCount,
          previous: previousAppointmentCount,
          changePercent: bookingChange,
          unit: "wizyt",
        },
        actionHref: "/dashboard/calendar",
        actionLabel: "Otwórz kalendarz",
      });
    } else if (bookingChange < -10) {
      alerts.push({
        id: "booking-moderate-decline",
        severity: "warning",
        category: "Wizyty",
        title: "Spadek liczby rezerwacji",
        problem: `Liczba wizyt spadła o ${Math.abs(bookingChange)}% (z ${previousAppointmentCount} do ${recentAppointmentCount}). Monitoruj ten trend - jeśli utrzyma się, będzie wymagał działania.`,
        impact: `Umiarkowany spadek rezerwacji może wskazywać na sezonowe wahania lub początek dłuższego trendu. Warto działać profilaktycznie.`,
        suggestions: [
          "Przypomnienie SMS do klientów o możliwości rezerwacji online",
          "Rozważ promocję last-minute na wolne terminy w najbliższym tygodniu",
          "Sprawdź, czy kalendarz ma wystarczająco dużo wolnych terminów",
        ],
        metric: {
          label: "Zmiana liczby wizyt",
          current: recentAppointmentCount,
          previous: previousAppointmentCount,
          changePercent: bookingChange,
          unit: "wizyt",
        },
        actionHref: "/dashboard/calendar",
        actionLabel: "Otwórz kalendarz",
      });
    }
  }

  // ─── 2. WEEKLY BOOKING DECLINE (short-term) ───
  if (lastWeekAppointments > 0) {
    const weeklyChange = computeChangePercent(
      thisWeekAppointments,
      lastWeekAppointments
    );
    if (weeklyChange < -25) {
      alerts.push({
        id: "weekly-booking-decline",
        severity: "warning",
        category: "Wizyty",
        title: "Gwałtowny spadek wizyt w tym tygodniu",
        problem: `Ten tydzień: ${thisWeekAppointments} wizyt vs ${lastWeekAppointments} w poprzednim tygodniu (spadek ${Math.abs(weeklyChange)}%). Krótkoterminowy spadek może wskazywać na problem z dostępnością terminów.`,
        impact: `Jeśli trend się utrzyma przez kolejne tygodnie, miesięczne przychody mogą znacząco spaść.`,
        suggestions: [
          "Sprawdź, czy nie ma problemów technicznych z systemem rezerwacji online",
          "Wyślij przypomnienia do klientów z wolnymi terminami na ten tydzień",
          "Rozważ ofertę last-minute dla wolnych terminów",
        ],
        metric: {
          label: "Tydzień do tygodnia",
          current: thisWeekAppointments,
          previous: lastWeekAppointments,
          changePercent: weeklyChange,
          unit: "wizyt",
        },
        actionHref: "/dashboard/calendar",
        actionLabel: "Sprawdź grafik",
      });
    }
  }

  // ─── 3. REVENUE DECLINE ALERT ───
  if (previousRevenue > 0) {
    const revenueChange = computeChangePercent(recentRevenue, previousRevenue);
    if (revenueChange < -20) {
      alerts.push({
        id: "revenue-severe-decline",
        severity: "critical",
        category: "Przychody",
        title: "Znaczny spadek przychodów",
        problem: `Przychody spadły o ${Math.abs(revenueChange)}% (z ${previousRevenue.toFixed(0)} PLN do ${recentRevenue.toFixed(0)} PLN). Różnica: ${Math.abs(recentRevenue - previousRevenue).toFixed(0)} PLN mniej niż w poprzednim okresie.`,
        impact: `Przy utrzymaniu tego trendu miesięczna strata wyniesie ok. ${Math.abs(recentRevenue - previousRevenue).toFixed(0)} PLN. W skali roku to ${(Math.abs(recentRevenue - previousRevenue) * 12).toFixed(0)} PLN.`,
        suggestions: [
          "Przeanalizuj, które usługi generują mniej przychodów, i rozważ ich modyfikacje",
          "Wprowadź usługi premium lub pakiety o wyższej wartości",
          "Sprawdź, czy spadek nie jest związany z obniżeniem cen u konkurencji",
          "Rozważ cross-selling produktów (szampony, odżywki) przy każdej wizycie",
          "Zorganizuj akcję lojalnościową zachęcającą do częstszych wizyt",
        ],
        metric: {
          label: "Zmiana przychodów",
          current: `${recentRevenue.toFixed(0)} PLN`,
          previous: `${previousRevenue.toFixed(0)} PLN`,
          changePercent: revenueChange,
          unit: "PLN",
        },
        actionHref: "/dashboard/reports",
        actionLabel: "Zobacz raporty",
      });
    } else if (revenueChange < -10) {
      alerts.push({
        id: "revenue-moderate-decline",
        severity: "warning",
        category: "Przychody",
        title: "Spadek przychodów",
        problem: `Przychody spadły o ${Math.abs(revenueChange)}% (${recentRevenue.toFixed(0)} PLN vs ${previousRevenue.toFixed(0)} PLN). Warto zwrócić uwagę na ten trend.`,
        impact: `Umiarkowany spadek może być sezonowy, ale warto go monitorować i podjąć działania zapobiegawcze.`,
        suggestions: [
          "Przeanalizuj popularne usługi - może warto dodać warianty premium",
          "Rozważ drobną podwyżkę cen lub wprowadzenie dodatkowych usług",
          "Sprawdź, czy nie straciłeś stałych klientów na rzecz konkurencji",
        ],
        metric: {
          label: "Zmiana przychodów",
          current: `${recentRevenue.toFixed(0)} PLN`,
          previous: `${previousRevenue.toFixed(0)} PLN`,
          changePercent: revenueChange,
          unit: "PLN",
        },
        actionHref: "/dashboard/reports",
        actionLabel: "Zobacz raporty",
      });
    }
  }

  // ─── 4. HIGH CANCELLATION RATE ───
  const currentStatusMap: Record<string, number> = {};
  for (const s of appointmentsByStatus) {
    currentStatusMap[s.status] = s.count;
  }
  const currentCancelled =
    (currentStatusMap["cancelled"] ?? 0) +
    (currentStatusMap["no_show"] ?? 0);
  const currentCancellationRate =
    recentAppointmentCount > 0
      ? (currentCancelled / recentAppointmentCount) * 100
      : 0;

  const prevStatusMap: Record<string, number> = {};
  for (const s of previousAppointmentsByStatus) {
    prevStatusMap[s.status] = s.count;
  }
  const prevCancelled =
    (prevStatusMap["cancelled"] ?? 0) + (prevStatusMap["no_show"] ?? 0);
  const prevCancellationRate =
    previousAppointmentCount > 0
      ? (prevCancelled / previousAppointmentCount) * 100
      : 0;

  if (currentCancellationRate > 15) {
    alerts.push({
      id: "high-cancellation-rate",
      severity: "critical",
      category: "Anulacje",
      title: "Bardzo wysoki wskaźnik anulacji",
      problem: `Wskaźnik anulacji wynosi ${currentCancellationRate.toFixed(1)}% (${currentCancelled} z ${recentAppointmentCount} wizyt). Średnia branżowa to 8-10%. Poprzedni okres: ${prevCancellationRate.toFixed(1)}%.`,
      impact: `Każda anulowana wizyta to stracony przychód i pusty termin. Przy ${currentCancelled} anulacjach tracisz potencjalne przychody z tych terminów.`,
      suggestions: [
        "Wprowadź obowiązkowe zadatki przy rezerwacji (np. 30% wartości usługi)",
        "Włącz automatyczne przypomnienia SMS 24h i 2h przed wizytą",
        "Wprowadź politykę opłaty za późne odwołanie (mniej niż 24h przed wizytą)",
        "Przeanalizuj przyczyny anulacji - może są problemy z dostępnością lub jakością",
      ],
      metric: {
        label: "Wskaźnik anulacji",
        current: `${currentCancellationRate.toFixed(1)}%`,
        previous: `${prevCancellationRate.toFixed(1)}%`,
        changePercent: computeChangePercent(
          currentCancellationRate,
          prevCancellationRate
        ),
        unit: "%",
      },
      actionHref: "/dashboard/reports/cancellations",
      actionLabel: "Raport anulacji",
    });
  } else if (currentCancellationRate > 10) {
    alerts.push({
      id: "elevated-cancellation-rate",
      severity: "warning",
      category: "Anulacje",
      title: "Podwyższony wskaźnik anulacji",
      problem: `Wskaźnik anulacji wynosi ${currentCancellationRate.toFixed(1)}% (norma branżowa: do 10%). Poprzedni okres: ${prevCancellationRate.toFixed(1)}%.`,
      impact: `Podwyższony wskaźnik anulacji może prowadzić do pustych terminów i utraty przychodów.`,
      suggestions: [
        "Włącz automatyczne przypomnienia SMS",
        "Rozważ wprowadzenie zadatków",
        "Sprawdź przyczyny odwołań w raporcie anulacji",
      ],
      metric: {
        label: "Wskaźnik anulacji",
        current: `${currentCancellationRate.toFixed(1)}%`,
        previous: `${prevCancellationRate.toFixed(1)}%`,
        changePercent: computeChangePercent(
          currentCancellationRate,
          prevCancellationRate
        ),
        unit: "%",
      },
      actionHref: "/dashboard/reports/cancellations",
      actionLabel: "Raport anulacji",
    });
  }

  // ─── 5. NO-SHOW PROBLEM ───
  const noShowCount = currentStatusMap["no_show"] ?? 0;
  if (noShowCount >= 3) {
    alerts.push({
      id: "no-show-problem",
      severity: noShowCount >= 5 ? "critical" : "warning",
      category: "Nieobecności",
      title: `${noShowCount} ${pluralPl(noShowCount, "klient nie stawił się", "klienci nie stawili się", "klientów nie stawiło się")} na wizyty`,
      problem: `W ostatnich 30 dniach ${noShowCount} ${pluralPl(noShowCount, "klient nie stawił się", "klienci nie stawili się", "klientów nie stawiło się")} na umówione wizyty bez odwołania. To strata czasu pracowników i potencjalnych przychodów.`,
      impact: `Każdy no-show to stracony termin, który mógł zostać wykorzystany przez innego klienta.`,
      suggestions: [
        "Wprowadź potwierdzanie wizyt SMS/telefonicznie dzień przed",
        "Dodaj obowiązkowe zadatki - klienci rzadziej opuszczają opłacone wizyty",
        "Stwórz listę klientów z historią no-show i wymagaj od nich przedpłaty",
        "Rozważ politykę 'trzech ostrzeżeń' - po 3 no-show wymagaj pełnej przedpłaty",
      ],
      metric: {
        label: "Nieobecności",
        current: noShowCount,
        previous: prevStatusMap["no_show"] ?? 0,
        changePercent: computeChangePercent(
          noShowCount,
          prevStatusMap["no_show"] ?? 0
        ),
        unit: "wizyt",
      },
      actionHref: "/dashboard/settings/payments",
      actionLabel: "Konfiguruj zadatki",
    });
  }

  // ─── 6. RATING DECLINE ───
  if (avgRatingPrevious.total > 0 && avgRatingRecent.total > 0) {
    if (avgRatingRecent.average < avgRatingPrevious.average - 0.3) {
      alerts.push({
        id: "rating-decline",
        severity:
          avgRatingRecent.average < 3.5 ? "critical" : "warning",
        category: "Opinie",
        title: "Spadek średniej oceny klientów",
        problem: `Średnia ocena spadła z ${avgRatingPrevious.average.toFixed(1)}/5 do ${avgRatingRecent.average.toFixed(1)}/5 (na podstawie ${avgRatingRecent.total} opinii). Klienci oceniają usługi gorzej niż poprzednio.`,
        impact: `Niższe oceny mogą odstraszać nowych klientów. Salony z oceną poniżej 4.0 tracą do 30% potencjalnych rezerwacji online.`,
        suggestions: [
          "Przejrzyj ostatnie opinie i zidentyfikuj powtarzające się problemy",
          "Porozmawiaj z pracownikami o jakości usług i obsługi klienta",
          "Odpowiedz na negatywne opinie - pokaż, że zależy Ci na klientach",
          "Rozważ dodatkowe szkolenie pracowników z obsługi klienta",
        ],
        metric: {
          label: "Średnia ocena",
          current: avgRatingRecent.average.toFixed(1),
          previous: avgRatingPrevious.average.toFixed(1),
          changePercent: computeChangePercent(
            avgRatingRecent.average,
            avgRatingPrevious.average
          ),
          unit: "/5",
        },
        actionHref: "/dashboard/reviews",
        actionLabel: "Moderuj opinie",
      });
    }
  }

  // ─── 7. NEGATIVE REVIEWS SPIKE ───
  if (recentLowReviews.length >= 3) {
    alerts.push({
      id: "negative-reviews-spike",
      severity: recentLowReviews.length >= 5 ? "critical" : "warning",
      category: "Opinie",
      title: `${recentLowReviews.length} ${pluralPl(recentLowReviews.length, "negatywna opinia", "negatywne opinie", "negatywnych opinii")} w ostatnim miesiącu`,
      problem: `Otrzymano ${recentLowReviews.length} ${pluralPl(recentLowReviews.length, "opinię", "opinie", "opinii")} z oceną 3 lub niżej. Negatywne opinie mogą zniechęcać potencjalnych klientów do rezerwacji.`,
      impact: `Badania pokazują, że 1 negatywna opinia wymaga 12 pozytywnych, aby zneutralizować wpływ na decyzje potencjalnych klientów.`,
      suggestions: [
        "Odpowiedz profesjonalnie na każdą negatywną opinię",
        "Skontaktuj się z niezadowolonymi klientami i zaproponuj naprawienie sytuacji",
        "Przeanalizuj powtarzające się skargi i wdróż poprawki",
        "Zachęcaj zadowolonych klientów do wystawiania pozytywnych opinii",
      ],
      metric: {
        label: "Negatywne opinie",
        current: recentLowReviews.length,
        previous: 0,
        changePercent: 0,
        unit: "opinii",
      },
      actionHref: "/dashboard/reviews",
      actionLabel: "Przejrzyj opinie",
    });
  }

  // ─── 8. LOW STOCK ALERT ───
  if (lowStockProducts.length > 0) {
    const productNames = lowStockProducts
      .slice(0, 3)
      .map((p) => p.name)
      .join(", ");
    alerts.push({
      id: "low-stock",
      severity: lowStockProducts.length >= 5 ? "critical" : "warning",
      category: "Magazyn",
      title: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt", "produkty", "produktów")} z niskim stanem magazynowym`,
      problem: `Następujące produkty wymagają uzupełnienia: ${productNames}${lowStockProducts.length > 3 ? ` i ${lowStockProducts.length - 3} więcej` : ""}. Brak produktów może uniemożliwić wykonywanie niektórych usług.`,
      impact: `Brak produktów w magazynie może prowadzić do odwołania wizyt lub obniżenia jakości usług.`,
      suggestions: [
        "Zamów brakujące produkty u dostawców",
        "Ustaw automatyczne alerty o niskim stanie magazynowym",
        "Przeanalizuj zużycie i ustaw optymalne minimalne stany",
      ],
      metric: {
        label: "Produkty z niskim stanem",
        current: lowStockProducts.length,
        previous: 0,
        changePercent: 0,
        unit: "produktów",
      },
      actionHref: "/dashboard/products",
      actionLabel: "Przejdź do magazynu",
    });
  }

  // ─── 9. LOW UPCOMING APPOINTMENTS ───
  if (upcomingAppointments < 3) {
    alerts.push({
      id: "low-upcoming-bookings",
      severity: upcomingAppointments === 0 ? "critical" : "warning",
      category: "Kalendarz",
      title:
        upcomingAppointments === 0
          ? "Brak wizyt na najbliższy tydzień!"
          : `Tylko ${upcomingAppointments} ${pluralPl(upcomingAppointments, "wizyta", "wizyty", "wizyt")} na najbliższy tydzień`,
      problem: `W najbliższych 7 dniach zaplanowano tylko ${upcomingAppointments} ${pluralPl(upcomingAppointments, "wizytę", "wizyty", "wizyt")}. To bardzo mało - kalendarz jest prawie pusty.`,
      impact: `Puste terminy to stracone przychody. Każdy niewykorzystany dzień to utrata potencjalnego zarobku.`,
      suggestions: [
        "Wyślij masowy SMS do klientów z ofertą specjalną na ten tydzień",
        "Opublikuj promocję last-minute w mediach społecznościowych",
        "Sprawdź, czy system rezerwacji online działa poprawnie",
        "Rozważ obniżkę cen na wolne terminy",
      ],
      metric: {
        label: "Zaplanowane wizyty (7 dni)",
        current: upcomingAppointments,
        previous: "-",
        changePercent: 0,
        unit: "wizyt",
      },
      actionHref: "/dashboard/calendar",
      actionLabel: "Otwórz kalendarz",
    });
  }

  // ─── 10. INACTIVE CLIENTS ───
  if (totalClientCount > 0) {
    const inactivePercent = (inactiveClientCount / totalClientCount) * 100;
    if (inactivePercent > 40) {
      alerts.push({
        id: "high-client-churn",
        severity: "warning",
        category: "Klienci",
        title: "Duży odsetek nieaktywnych klientów",
        problem: `${inactiveClientCount} z ${totalClientCount} klientów (${inactivePercent.toFixed(0)}%) nie odwiedziło salonu w ciągu ostatnich 60 dni. To sygnalizuje problem z retencją klientów.`,
        impact: `Pozyskanie nowego klienta kosztuje 5-7 razy więcej niż utrzymanie istniejącego. Warto działać, żeby odzyskać nieaktywnych klientów.`,
        suggestions: [
          "Wyślij kampanię 'tęskniliśmy za Tobą' z kodem rabatowym",
          "Zaoferuj darmową usługę dodatkową przy następnej wizycie",
          "Sprawdź przyczyny odejść - ankieta lub telefon do wybranych klientów",
          "Wprowadź program lojalnościowy nagradzający regularne wizyty",
        ],
        metric: {
          label: "Nieaktywni klienci",
          current: `${inactivePercent.toFixed(0)}%`,
          previous: "-",
          changePercent: 0,
          unit: "%",
        },
        actionHref: "/dashboard/clients",
        actionLabel: "Lista klientów",
      });
    }
  }

  // ─── 11. SERVICE POPULARITY DECLINE ───
  const servicePrevMap = new Map(
    servicesPrevious.map((s) => [s.serviceId, s])
  );
  for (const current of servicesCurrent) {
    const prev = servicePrevMap.get(current.serviceId);
    if (prev && prev.count >= 3) {
      const svcChange = computeChangePercent(current.count, prev.count);
      if (svcChange < -30) {
        alerts.push({
          id: `service-decline-${current.serviceId}`,
          severity: "warning",
          category: "Usługi",
          title: `Spadek popularności: ${current.serviceName}`,
          problem: `Usługa "${current.serviceName}" odnotowała spadek o ${Math.abs(svcChange)}% (z ${prev.count} do ${current.count} wizyt). To znaczący spadek popytu na tę usługę.`,
          impact: `Spadek popularności usługi może oznaczać zmiane preferencji klientów lub silniejszą konkurencję.`,
          suggestions: [
            `Rozważ modyfikację usługi "${current.serviceName}" lub dodanie nowego wariantu`,
            "Zapytaj klientów o powody - może trzeba zmienić podejście",
            "Sprawdź ceny u konkurencji dla tej usługi",
            "Rozważ promocję lub pakiet z tą usługą",
          ],
          metric: {
            label: current.serviceName,
            current: current.count,
            previous: prev.count,
            changePercent: svcChange,
            unit: "wizyt",
          },
          actionHref: "/dashboard/services",
          actionLabel: "Zarządzaj usługami",
        });
      }
    }
  }

  // ─── 12. EMPLOYEE WORKLOAD IMBALANCE ───
  if (employeeWorkload.length >= 2) {
    const counts = employeeWorkload.map((e) => e.count);
    const maxCount = Math.max(...counts);
    const minCount = Math.min(...counts);
    if (maxCount > 0 && minCount > 0 && maxCount / minCount > 3) {
      const busiest = employeeWorkload.find((e) => e.count === maxCount);
      const leastBusy = employeeWorkload.find((e) => e.count === minCount);
      if (busiest && leastBusy) {
        alerts.push({
          id: "workload-imbalance",
          severity: "info",
          category: "Pracownicy",
          title: "Nierówne obciążenie pracowników",
          problem: `${busiest.firstName} ${busiest.lastName} ma ${busiest.count} wizyt, podczas gdy ${leastBusy.firstName} ${leastBusy.lastName} tylko ${leastBusy.count}. Różnica ${(maxCount / minCount).toFixed(1)}x może prowadzić do wypalenia jednych i braku doświadczenia u drugich.`,
          impact: `Przeciążony pracownik może obniżać jakość usług, a niedostatecznie obciążony generuje koszt bez proporcjonalnego przychodu.`,
          suggestions: [
            "Przekieruj część rezerwacji do mniej obciążonych pracowników",
            "Sprawdź, czy grafiki pracy są równomiernie rozłożone",
            "Rozważ szkolenie mniej obciążonych pracowników w popularnych usługach",
          ],
          metric: {
            label: "Stosunek obciążenia",
            current: `${maxCount}:${minCount}`,
            previous: "-",
            changePercent: 0,
            unit: "wizyt",
          },
          actionHref: "/dashboard/employees",
          actionLabel: "Grafik pracowników",
        });
      }
    }
  }

  // Sort alerts by severity: critical > warning > info
  const severityOrder = { critical: 0, warning: 1, info: 2 };
  alerts.sort(
    (a, b) => severityOrder[a.severity] - severityOrder[b.severity]
  );

  return alerts;
}

/**
 * Glowna funkcja: generuje alerty biznesowe dla salonu.
 * Zwraca pelny ksztalt odpowiedzi JSON trasy.
 */
export async function generateBusinessAlerts(
  salonId: string
): Promise<BusinessAlertsResult> {
  const now = new Date();
  const boundaries = getAlertDateBoundaries(now);
  const data = await fetchAlertsData(salonId, boundaries);
  const alerts = buildAlerts(data);

  return {
    success: true,
    alerts,
    totalAlerts: alerts.length,
    criticalCount: alerts.filter((a) => a.severity === "critical").length,
    warningCount: alerts.filter((a) => a.severity === "warning").length,
    infoCount: alerts.filter((a) => a.severity === "info").length,
    generatedAt: now.toISOString(),
    dataRange: {
      from: boundaries.sixtyDaysAgo.toISOString(),
      to: now.toISOString(),
    },
  };
}
