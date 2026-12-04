/**
 * AI business suggestions — business logic for GET /api/ai/business/suggestions.
 *
 * The route stays thin (auth/plan/response); salon-scoped data aggregation
 * and rule-based suggestion analysis live here.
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
import { salonMonthStart } from "@/lib/salon-clock";
import { pluralPl } from "@/lib/dashboard-first-steps";

export interface Suggestion {
  id: string;
  type: "warning" | "opportunity" | "action" | "insight";
  priority: "high" | "medium" | "low";
  title: string;
  description: string;
  metric?: string;
  actionLabel?: string;
  actionHref?: string;
}

export interface BusinessSuggestionsResult {
  suggestions: Suggestion[];
  generatedAt: string;
  dataRange: {
    from: string;
    to: string;
  };
}

// ────────────────────────────────────────────────────────────
// Data aggregation (salon-scoped, single parallel batch)
// ────────────────────────────────────────────────────────────

type SuggestionsData = Awaited<ReturnType<typeof gatherSuggestionsData>>;

async function gatherSuggestionsData(
  salonId: string,
  now: Date,
  thirtyDaysAgo: Date,
  sixtyDaysAgo: Date,
  sevenDaysFromNow: Date,
) {
  // Gather all data in parallel
  const [
    recentAppointments,
    previousAppointments,
    appointmentsByStatus,
    revenueData,
    previousRevenueData,
    lowStockProducts,
    avgRating,
    recentReviews,
    totalClients,
    _newClientsThisMonth,
    upcomingAppointments,
    topServices,
    underperformingEmployees,
    noAppointmentClients,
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

    // Previous period appointments (30-60 days ago)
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

    // Appointments by status (last 30 days)
    tx
      .select({
        status: appointments.status,
        count: count(),
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, thirtyDaysAgo)
        )
      )
      .groupBy(appointments.status),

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

    // Previous period revenue (30-60 days ago)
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
      .limit(5),

    // Total clients
    tx
      .select({ count: count() })
      .from(clients)
      .where(eq(clients.salonId, salonId))
      .then((r) => r[0]?.count ?? 0),

    // New clients this month
    tx
      .select({ count: count() })
      .from(clients)
      .where(
        and(
          eq(clients.salonId, salonId),
          // Początek miesiąca w kalendarzu salonu, nie w strefie procesu (UTC).
          gte(clients.createdAt, salonMonthStart(now))
        )
      )
      .then((r) => r[0]?.count ?? 0),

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

    // Top services by count (last 30 days)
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

    // Underperforming employees (less than average appointments)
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

    // Clients with no appointments in last 60 days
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
  ]));

  return {
    recentAppointments,
    previousAppointments,
    appointmentsByStatus,
    revenueData,
    previousRevenueData,
    lowStockProducts,
    avgRating,
    recentReviews,
    totalClients,
    upcomingAppointments,
    topServices,
    underperformingEmployees,
    noAppointmentClients,
  };
}

// ────────────────────────────────────────────────────────────
// Rule-based suggestion analysis
// ────────────────────────────────────────────────────────────

function buildSuggestions(data: SuggestionsData): Suggestion[] {
  const {
    recentAppointments,
    previousAppointments,
    appointmentsByStatus,
    revenueData,
    previousRevenueData,
    lowStockProducts,
    avgRating,
    recentReviews,
    totalClients,
    upcomingAppointments,
    topServices,
    underperformingEmployees,
    noAppointmentClients,
  } = data;

  // Generate suggestions based on data analysis
  const suggestions: Suggestion[] = [];

  // 1. Cancellation rate analysis
  const statusMap: Record<string, number> = {};
  for (const s of appointmentsByStatus) {
    statusMap[s.status] = s.count;
  }
  const cancelledCount =
    (statusMap["cancelled"] ?? 0) + (statusMap["no_show"] ?? 0);
  const cancellationRate =
    recentAppointments > 0
      ? (cancelledCount / recentAppointments) * 100
      : 0;

  if (cancellationRate > 15) {
    suggestions.push({
      id: "high-cancellation",
      type: "warning",
      priority: "high",
      title: "Wysoki wskaźnik anulacji",
      description: `Wskaźnik anulacji wynosi ${cancellationRate.toFixed(1)}% (${cancelledCount} z ${recentAppointments} wizyt). Rozważ wprowadzenie systemu zadatków lub przypomnień SMS, aby zmniejszyć liczbę odwołanych wizyt.`,
      metric: `${cancellationRate.toFixed(1)}%`,
      actionLabel: "Zobacz raport anulacji",
      actionHref: "/dashboard/reports/cancellations",
    });
  } else if (cancellationRate > 10) {
    suggestions.push({
      id: "moderate-cancellation",
      type: "insight",
      priority: "medium",
      title: "Wskaźnik anulacji do poprawy",
      description: `Wskaźnik anulacji wynosi ${cancellationRate.toFixed(1)}%. Średnia branżowa to ok. 10%. Warto monitorować ten wskaźnik i rozważyć przypomnienia SMS.`,
      metric: `${cancellationRate.toFixed(1)}%`,
      actionLabel: "Konfiguruj powiadomienia",
      actionHref: "/dashboard/notifications",
    });
  }

  // 2. Revenue trend
  if (previousRevenueData > 0) {
    const revenueGrowth =
      ((revenueData - previousRevenueData) / previousRevenueData) * 100;
    if (revenueGrowth < -10) {
      suggestions.push({
        id: "revenue-decline",
        type: "warning",
        priority: "high",
        title: "Spadek przychodów",
        description: `Przychody spadły o ${Math.abs(revenueGrowth).toFixed(1)}% w porównaniu z poprzednim okresem (${revenueData.toFixed(0)} PLN vs ${previousRevenueData.toFixed(0)} PLN). Rozważ wprowadzenie promocji lub rozszerzenie oferty usług.`,
        metric: `${revenueGrowth.toFixed(1)}%`,
        actionLabel: "Zobacz raport przychodów",
        actionHref: "/dashboard/reports",
      });
    } else if (revenueGrowth > 10) {
      suggestions.push({
        id: "revenue-growth",
        type: "insight",
        priority: "low",
        title: "Wzrost przychodów!",
        description: `Przychody wzrosły o ${revenueGrowth.toFixed(1)}% w porównaniu z poprzednim okresem (${revenueData.toFixed(0)} PLN vs ${previousRevenueData.toFixed(0)} PLN). Utrzymuj dobre wyniki!`,
        metric: `+${revenueGrowth.toFixed(1)}%`,
      });
    }
  }

  // 3. Appointment volume trend
  if (previousAppointments > 0) {
    const appointmentGrowth =
      ((recentAppointments - previousAppointments) / previousAppointments) *
      100;
    if (appointmentGrowth < -15) {
      suggestions.push({
        id: "appointment-decline",
        type: "warning",
        priority: "high",
        title: "Spadek liczby wizyt",
        description: `Liczba wizyt spadła o ${Math.abs(appointmentGrowth).toFixed(1)}% (${recentAppointments} vs ${previousAppointments}). Rozważ kampanię marketingową lub promocję dla nowych klientów.`,
        metric: `${appointmentGrowth.toFixed(1)}%`,
        actionLabel: "Dodaj promocję",
        actionHref: "/dashboard/promotions",
      });
    }
  }

  // 4. Low stock alerts
  if (lowStockProducts.length > 0) {
    const productNames = lowStockProducts
      .slice(0, 3)
      .map((p) => p.name)
      .join(", ");
    suggestions.push({
      id: "low-stock",
      type: "action",
      priority: lowStockProducts.length >= 3 ? "high" : "medium",
      title: "Niski stan magazynowy",
      description: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt wymaga", "produkty wymagają", "produktów wymaga")} uzupełnienia: ${productNames}${lowStockProducts.length > 3 ? ` i ${lowStockProducts.length - 3} więcej` : ""}.`,
      metric: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt", "produkty", "produktów")}`,
      actionLabel: "Przejdź do magazynu",
      actionHref: "/dashboard/products",
    });
  }

  // 5. Review quality
  if (recentReviews.length > 0) {
    suggestions.push({
      id: "negative-reviews",
      type: "warning",
      priority: recentReviews.length >= 3 ? "high" : "medium",
      title: "Negatywne opinie klientów",
      description: `Otrzymano ${recentReviews.length} ${pluralPl(recentReviews.length, "opinię", "opinie", "opinii")} z oceną 3 lub niżej w ostatnich 30 dniach. Przejrzyj je i odpowiedz na uwagi klientów.`,
      metric: `${recentReviews.length} ${pluralPl(recentReviews.length, "opinia", "opinie", "opinii")}`,
      actionLabel: "Moderuj opinie",
      actionHref: "/dashboard/reviews",
    });
  }

  if (avgRating.average > 0 && avgRating.average < 4.0) {
    suggestions.push({
      id: "low-rating",
      type: "insight",
      priority: "medium",
      title: "Średnia ocena poniżej 4.0",
      description: `Średnia ocena salonu wynosi ${avgRating.average.toFixed(1)}/5.0. Dobry wynik branżowy to 4.5+. Rozważ wprowadzenie programu jakości usług.`,
      metric: `${avgRating.average.toFixed(1)}/5.0`,
    });
  }

  // 6. Inactive clients
  if (noAppointmentClients > 0 && totalClients > 0) {
    const inactivePercent = (noAppointmentClients / totalClients) * 100;
    if (inactivePercent > 30) {
      suggestions.push({
        id: "inactive-clients",
        type: "opportunity",
        priority: "medium",
        title: "Nieaktywni klienci",
        description: `${noAppointmentClients} ${pluralPl(noAppointmentClients, "klient", "klienci", "klientów")} (${inactivePercent.toFixed(0)}%) ${pluralPl(noAppointmentClients, "nie miał", "nie mieli", "nie miało")} wizyty od 60 dni. Rozważ wysłanie im kampanii SMS lub emailowej z ofertą specjalną.`,
        metric: `${noAppointmentClients} ${pluralPl(noAppointmentClients, "klient", "klienci", "klientów")}`,
        actionLabel: "Zobacz klientów",
        actionHref: "/dashboard/clients",
      });
    }
  }

  // 7. Low upcoming appointments
  if (upcomingAppointments < 5) {
    suggestions.push({
      id: "low-upcoming",
      type: "action",
      priority: "medium",
      title: "Mało wizyt na ten tydzień",
      description: `Na najbliższe 7 dni zaplanowano tylko ${upcomingAppointments} ${pluralPl(upcomingAppointments, "wizytę", "wizyty", "wizyt")}. Rozważ kontakt z klientami lub uruchomienie promocji last-minute.`,
      metric: `${upcomingAppointments} ${pluralPl(upcomingAppointments, "wizyta", "wizyty", "wizyt")}`,
      actionLabel: "Otwórz kalendarz",
      actionHref: "/dashboard/calendar",
    });
  }

  // 8. Top service opportunity
  const topService = topServices[0];
  if (topService && topService.count >= 5) {
    suggestions.push({
      id: "top-service",
      type: "opportunity",
      priority: "low",
      title: "Popularna usługa - szansa na wzrost",
      description: `Usługa "${topService.serviceName}" jest najpopularniejsza (${topService.count} wizyt w 30 dni). Rozważ wprowadzenie pakietów lub wariantów premium tej usługi.`,
      metric: `${topService.count} wizyt`,
      actionLabel: "Zarządzaj usługami",
      actionHref: "/dashboard/services",
    });
  }

  // 9. Employee workload balance
  if (underperformingEmployees.length >= 2) {
    const empCounts = underperformingEmployees.map((e) => e.count);
    const maxCount = Math.max(...empCounts);
    const minCount = Math.min(...empCounts);
    if (maxCount > 0 && minCount > 0 && maxCount / minCount > 2) {
      const busiest = underperformingEmployees.find(
        (e) => e.count === maxCount
      );
      const leastBusy = underperformingEmployees.find(
        (e) => e.count === minCount
      );
      if (busiest && leastBusy) {
        suggestions.push({
          id: "workload-imbalance",
          type: "insight",
          priority: "medium",
          title: "Nierówne obciążenie pracowników",
          description: `${busiest.firstName} ${busiest.lastName} ma ${busiest.count} wizyt, a ${leastBusy.firstName} ${leastBusy.lastName} tylko ${leastBusy.count}. Rozważ równomierniejsze rozkładanie rezerwacji.`,
          metric: `${maxCount}:${minCount}`,
          actionLabel: "Grafik pracowników",
          actionHref: "/dashboard/employees",
        });
      }
    }
  }

  // 10. No-show trend
  const noShowCount = statusMap["no_show"] ?? 0;
  if (noShowCount >= 3) {
    suggestions.push({
      id: "no-show-trend",
      type: "action",
      priority: "high",
      title: "Częste niestawianie się klientów",
      description: `${noShowCount} ${pluralPl(noShowCount, "klient nie stawił się", "klienci nie stawili się", "klientów nie stawiło się")} na wizyty w ostatnich 30 dniach. Rozważ wprowadzenie obowiązkowych zadatków lub potwierdzania wizyt SMS.`,
      metric: `${noShowCount} no-show`,
      actionLabel: "Konfiguruj zadatki",
      actionHref: "/dashboard/settings/payments",
    });
  }

  // Sort by priority: high > medium > low
  const priorityOrder = { high: 0, medium: 1, low: 2 };
  suggestions.sort(
    (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]
  );

  return suggestions;
}

// ────────────────────────────────────────────────────────────
// Public entry point
// ────────────────────────────────────────────────────────────

/**
 * Aggregate salon data for the last 30/60 days and generate rule-based
 * business suggestions. Errors propagate to the caller (route -> 500).
 */
export async function generateBusinessSuggestions(
  salonId: string,
): Promise<BusinessSuggestionsResult> {
  const now = new Date();
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const sixtyDaysAgo = new Date(now);
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
  const sevenDaysFromNow = new Date(now);
  sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

  const data = await gatherSuggestionsData(
    salonId,
    now,
    thirtyDaysAgo,
    sixtyDaysAgo,
    sevenDaysFromNow,
  );

  const suggestions = buildSuggestions(data);

  return {
    suggestions,
    generatedAt: now.toISOString(),
    dataRange: {
      from: thirtyDaysAgo.toISOString(),
      to: now.toISOString(),
    },
  };
}
