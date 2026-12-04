/**
 * Logika biznesowa dla GET /api/ai/business/daily-recommendations.
 *
 * Analizuje jutrzejszy dzien (wizyty, dostepnosc pracownikow, luki w grafiku,
 * magazyn, klienci wymagajacy uwagi, godziny szczytu, niepotwierdzone wizyty)
 * i buduje rekomendacje operacyjne wraz z podsumowaniem dnia.
 */

import { eq, and, gte, lte, sql, desc, asc } from "drizzle-orm";
import {
  appointments,
  clients,
  employees,
  services,
  timeBlocks,
  workSchedules,
  products,
  reviews,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { pluralPl } from "@/lib/dashboard-first-steps";
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  formatSalonDate,
  formatSalonTime,
  minutesOfDayInSalonZone,
  salonDayStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";

export interface DailyRecommendation {
  id: string;
  type: "schedule" | "client" | "preparation" | "opportunity" | "warning";
  priority: "high" | "medium" | "low";
  title: string;
  description: string;
  timeSlot?: string;
  actionLabel?: string;
  actionHref?: string;
}

export interface TomorrowSummary {
  date: string;
  dayOfWeek: string;
  totalAppointments: number;
  totalRevenue: number;
  employeesWorking: number;
  employeesOff: number;
  firstAppointment: string | null;
  lastAppointment: string | null;
  freeSlots: number;
}

/** Pelny ksztalt odpowiedzi GET /api/ai/business/daily-recommendations. */
export interface DailyRecommendationsResult {
  success: true;
  summary: TomorrowSummary;
  recommendations: DailyRecommendation[];
  generatedAt: string;
  tomorrowDate: string;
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

const MINUTES_PER_HOUR = 60;

/**
 * Granice czasowe jutrzejszego dnia + jego nazwa i numer dnia tygodnia.
 *
 * „Jutro” to następny dzień w kalendarzu salonu (Europe/Warsaw), a nie procesu:
 * serwer działa w UTC, więc o 00:30 w Warszawie UTC jest jeszcze wczoraj.
 * Doba trwa od północy salonu do ostatniej milisekundy przed następną północą —
 * w dni zmiany czasu 23 albo 25 godzin.
 */
export function getDailyDateBoundaries(now: Date) {
  const tomorrowKey = addDaysToDayKey(dayKeyInSalonZone(now), 1);
  const tomorrowStart = salonDayStart(tomorrowKey);
  const tomorrowEnd = new Date(
    salonDayStart(addDaysToDayKey(tomorrowKey, 1)).getTime() - 1
  );

  const tomorrowDayOfWeek = weekdayOfDayKey(tomorrowKey); // 0=Sunday
  const tomorrowDayName = DAY_NAMES[tomorrowDayOfWeek]!;

  return { now, tomorrowStart, tomorrowEnd, tomorrowDayOfWeek, tomorrowDayName };
}

type DailyDateBoundaries = ReturnType<typeof getDailyDateBoundaries>;

/** Pobiera rownolegle wszystkie dane potrzebne do rekomendacji dziennych. */
async function fetchDailyData(
  salonId: string,
  boundaries: DailyDateBoundaries
) {
  const { tomorrowStart, tomorrowEnd, tomorrowDayOfWeek } = boundaries;

  const [
    tomorrowAppointments,
    allEmployees,
    tomorrowTimeBlocks,
    tomorrowWorkSchedules,
    lowStockProducts,
    recentClientHistory,
  ] = await forSalon(salonId).raw((tx) => Promise.all([
    // Tomorrow's appointments. Bez notatek wizyt: rekomendacje ich nie używają,
    // a dane kartoteki czyta z warstwy AI tylko podsumowanie wizyty.
    tx
      .select({
        appointmentId: appointments.id,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        status: appointments.status,
        clientId: appointments.clientId,
        clientFirstName: clients.firstName,
        clientLastName: clients.lastName,
        clientPhone: clients.phone,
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
          gte(appointments.startTime, tomorrowStart),
          lte(appointments.startTime, tomorrowEnd),
          sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
        )
      )
      .orderBy(asc(appointments.startTime)),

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

    // Time blocks tomorrow (vacations, breaks)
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
          lte(timeBlocks.startTime, tomorrowEnd),
          gte(timeBlocks.endTime, tomorrowStart)
        )
      ),

    // Work schedules for tomorrow's day of week
    tx
      .select({
        employeeId: workSchedules.employeeId,
        startTime: workSchedules.startTime,
        endTime: workSchedules.endTime,
      })
      .from(workSchedules)
      .innerJoin(employees, eq(workSchedules.employeeId, employees.id))
      .where(
        and(
          eq(employees.salonId, salonId),
          eq(workSchedules.dayOfWeek, tomorrowDayOfWeek)
        )
      ),

    // Low stock products that may be needed tomorrow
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

    // Recent reviews from clients who have appointments tomorrow
    tx
      .select({
        clientId: reviews.clientId,
        rating: reviews.rating,
        comment: reviews.comment,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          sql`${reviews.rating} IS NOT NULL`
        )
      )
      .orderBy(desc(reviews.createdAt))
      .limit(50),
  ]));

  return {
    tomorrowAppointments,
    allEmployees,
    tomorrowTimeBlocks,
    tomorrowWorkSchedules,
    lowStockProducts,
    recentClientHistory,
  };
}

type DailyData = Awaited<ReturnType<typeof fetchDailyData>>;

/**
 * Analizuje dane jutrzejszego dnia: buduje podsumowanie i rekomendacje
 * (posortowane wg priorytetu).
 */
function buildDailyAnalysis(
  data: DailyData,
  boundaries: DailyDateBoundaries
): { summary: TomorrowSummary; recommendations: DailyRecommendation[] } {
  const { tomorrowStart, tomorrowDayName } = boundaries;
  const {
    tomorrowAppointments,
    allEmployees,
    tomorrowTimeBlocks,
    tomorrowWorkSchedules,
    lowStockProducts,
    recentClientHistory,
  } = data;

  // Process data and generate recommendations
  const recommendations: DailyRecommendation[] = [];

  // Calculate summary
  const totalRevenue = tomorrowAppointments.reduce((sum, apt) => {
    return sum + (apt.servicePrice ? parseFloat(apt.servicePrice) : 0);
  }, 0);

  // Determine who's working tomorrow
  const scheduledEmployeeIds = new Set(
    tomorrowWorkSchedules.map((ws) => ws.employeeId)
  );
  // Employees on vacation/time off
  const offEmployeeIds = new Set(
    tomorrowTimeBlocks
      .filter(
        (tb) =>
          tb.blockType === "vacation" ||
          tb.blockType === "personal"
      )
      .map((tb) => tb.employeeId)
  );

  const employeesWorking = allEmployees.filter(
    (emp) => scheduledEmployeeIds.has(emp.id) && !offEmployeeIds.has(emp.id)
  );
  const employeesOff = allEmployees.filter(
    (emp) => offEmployeeIds.has(emp.id) || !scheduledEmployeeIds.has(emp.id)
  );

  // First and last appointments
  const firstApt =
    tomorrowAppointments.length > 0 ? tomorrowAppointments[0] : null;
  const lastApt =
    tomorrowAppointments.length > 0
      ? tomorrowAppointments[tomorrowAppointments.length - 1]
      : null;

  const formatTime = (date: Date) => {
    return formatSalonTime(date);
  };

  const summary: TomorrowSummary = {
    date: formatSalonDate(tomorrowStart, {
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
    dayOfWeek: tomorrowDayName,
    totalAppointments: tomorrowAppointments.length,
    totalRevenue,
    employeesWorking: employeesWorking.length,
    employeesOff: employeesOff.length,
    firstAppointment: firstApt ? formatTime(firstApt.startTime) : null,
    lastAppointment: lastApt ? formatTime(lastApt.endTime) : null,
    freeSlots: 0, // Calculated below
  };

  // ─── Recommendation #1: Schedule overview ───
  if (tomorrowAppointments.length === 0) {
    recommendations.push({
      id: "empty-schedule",
      type: "warning",
      priority: "high",
      title: "Brak zaplanowanych wizyt na jutro",
      description: `Na ${tomorrowDayName.toLowerCase()} (${summary.date}) nie ma jeszcze żadnych zarezerwowanych wizyt. Rozważ kontakt z klientami lub uruchomienie promocji last-minute, aby wypełnić grafik.`,
      actionLabel: "Otwórz kalendarz",
      actionHref: "/dashboard/calendar",
    });
  } else {
    recommendations.push({
      id: "schedule-overview",
      type: "schedule",
      priority: "low",
      title: `${tomorrowAppointments.length} ${pluralPl(tomorrowAppointments.length, "wizyta zaplanowana", "wizyty zaplanowane", "wizyt zaplanowanych")} na jutro`,
      description: `Na ${tomorrowDayName.toLowerCase()} (${summary.date}) zaplanowano ${tomorrowAppointments.length} ${pluralPl(tomorrowAppointments.length, "wizytę", "wizyty", "wizyt")} z szacowanym przychodem ${totalRevenue.toFixed(0)} PLN. ${firstApt ? `Pierwsza wizyta o ${formatTime(firstApt.startTime)}, ostatnia kończy się o ${formatTime(lastApt!.endTime)}.` : ""}`,
      actionLabel: "Zobacz kalendarz",
      actionHref: "/dashboard/calendar",
    });
  }

  // ─── Recommendation #2: Employee availability ───
  if (offEmployeeIds.size > 0) {
    const offEmployeeNames = tomorrowTimeBlocks
      .filter(
        (tb) =>
          tb.blockType === "vacation" || tb.blockType === "personal"
      )
      .map(
        (tb) =>
          `${tb.employeeFirstName} ${tb.employeeLastName} (${tb.reason || tb.blockType})`
      );

    const uniqueOffNames = [...new Set(offEmployeeNames)];

    recommendations.push({
      id: "employee-availability",
      type: "warning",
      priority: "high",
      title: `${uniqueOffNames.length} ${pluralPl(uniqueOffNames.length, "pracownik nieobecny", "pracownicy nieobecni", "pracowników nieobecnych")} jutro`,
      description: `Nieobecni: ${uniqueOffNames.join(", ")}. Upewnij się, że ich wizyty zostały przeniesione lub że inni pracownicy mogą ich zastąpić.`,
      actionLabel: "Grafik pracowników",
      actionHref: "/dashboard/employees",
    });
  }

  // ─── Recommendation #3: Workload distribution ───
  if (tomorrowAppointments.length > 0) {
    const appointmentsByEmployee: Record<
      string,
      { name: string; count: number }
    > = {};
    for (const apt of tomorrowAppointments) {
      const key = apt.employeeId;
      if (!appointmentsByEmployee[key]) {
        appointmentsByEmployee[key] = {
          name: `${apt.employeeFirstName} ${apt.employeeLastName}`,
          count: 0,
        };
      }
      appointmentsByEmployee[key].count++;
    }

    const empEntries = Object.values(appointmentsByEmployee);
    if (empEntries.length >= 2) {
      const maxLoad = Math.max(...empEntries.map((e) => e.count));
      const minLoad = Math.min(...empEntries.map((e) => e.count));

      if (maxLoad > 0 && minLoad >= 0 && maxLoad - minLoad >= 3) {
        const busiest = empEntries.find((e) => e.count === maxLoad);
        const leastBusy = empEntries.find((e) => e.count === minLoad);

        recommendations.push({
          id: "workload-balance",
          type: "opportunity",
          priority: "medium",
          title: "Nierówny rozkład wizyt jutro",
          description: `${busiest?.name} ma ${maxLoad} wizyt, a ${leastBusy?.name} tylko ${minLoad}. Rozważ przekierowanie nowych rezerwacji do mniej obciążonego pracownika.`,
          actionLabel: "Otwórz kalendarz",
          actionHref: "/dashboard/calendar",
        });
      }
    }
  }

  // ─── Recommendation #4: Time gaps detection ───
  if (tomorrowAppointments.length >= 2) {
    const aptsByEmployee: Record<
      string,
      { name: string; apts: typeof tomorrowAppointments }
    > = {};
    for (const apt of tomorrowAppointments) {
      const key = apt.employeeId;
      if (!aptsByEmployee[key]) {
        aptsByEmployee[key] = {
          name: `${apt.employeeFirstName} ${apt.employeeLastName}`,
          apts: [],
        };
      }
      aptsByEmployee[key].apts.push(apt);
    }

    let totalGapMinutes = 0;
    let gapCount = 0;

    for (const empData of Object.values(aptsByEmployee)) {
      const sortedApts = empData.apts.sort(
        (a, b) => a.startTime.getTime() - b.startTime.getTime()
      );
      for (let i = 0; i < sortedApts.length - 1; i++) {
        const gapMs =
          sortedApts[i + 1]!.startTime.getTime() -
          sortedApts[i]!.endTime.getTime();
        const gapMin = gapMs / 60000;
        if (gapMin >= 60) {
          totalGapMinutes += gapMin;
          gapCount++;
        }
      }
    }

    if (gapCount > 0) {
      const totalGapHours = Math.round(totalGapMinutes / 60);
      summary.freeSlots = gapCount;

      recommendations.push({
        id: "time-gaps",
        type: "opportunity",
        priority: "medium",
        title: `${gapCount} ${pluralPl(gapCount, "wolne okno", "wolne okna", "wolnych okien")} w grafiku jutro`,
        description: `Wykryto ${gapCount} ${pluralPl(gapCount, "przerwę", "przerwy", "przerw")} między wizytami (łącznie ok. ${totalGapHours}h). To dobry moment na przyjęcie wizyt walk-in lub rezerwacji last-minute.`,
        actionLabel: "Dodaj wizytę",
        actionHref: "/dashboard/booking",
      });
    }
  }

  // ─── Recommendation #5: Low stock warning ───
  if (lowStockProducts.length > 0) {
    const productNames = lowStockProducts
      .slice(0, 3)
      .map((p) => `${p.name} (${p.quantity} ${p.unit || "szt."})`)
      .join(", ");

    recommendations.push({
      id: "low-stock-prep",
      type: "preparation",
      priority: lowStockProducts.length >= 3 ? "high" : "medium",
      title: "Uzupełnij magazyn przed jutrzejszymi wizytami",
      description: `${lowStockProducts.length} ${pluralPl(lowStockProducts.length, "produkt ma", "produkty mają", "produktów ma")} niski stan: ${productNames}${lowStockProducts.length > 3 ? ` i ${lowStockProducts.length - 3} więcej` : ""}. Upewnij się, że będą dostępne na jutro.`,
      actionLabel: "Przejdź do magazynu",
      actionHref: "/dashboard/products",
    });
  }

  // ─── Recommendation #6: VIP/returning client attention ───
  if (tomorrowAppointments.length > 0) {
    // Check for clients with reviews (loyal clients)
    const clientIdsWithReviews = new Set(
      recentClientHistory
        .filter((r) => r.clientId)
        .map((r) => r.clientId)
    );

    const returningClients = tomorrowAppointments.filter(
      (apt) =>
        apt.clientId && clientIdsWithReviews.has(apt.clientId)
    );

    // Check for clients with low ratings (need extra attention)
    const lowRatingClients = recentClientHistory
      .filter(
        (r) =>
          r.rating !== null &&
          r.rating <= 3 &&
          tomorrowAppointments.some((apt) => apt.clientId === r.clientId)
      );

    if (lowRatingClients.length > 0) {
      const affectedApts = tomorrowAppointments.filter((apt) =>
        lowRatingClients.some((r) => r.clientId === apt.clientId)
      );
      const clientNames = [
        ...new Set(
          affectedApts
            .filter((a) => a.clientFirstName)
            .map(
              (a) => `${a.clientFirstName} ${a.clientLastName}`
            )
        ),
      ].slice(0, 3);

      recommendations.push({
        id: "attention-clients",
        type: "client",
        priority: "high",
        title: "Klienci wymagający szczególnej uwagi",
        description: `${clientNames.join(", ")} ${clientNames.length === 1 ? "wystawił(a)" : "wystawili"} wcześniej niską ocenę. Poświęć im dodatkową uwagę jutro, aby poprawić ich doświadczenie.`,
        actionLabel: "Zobacz opinie",
        actionHref: "/dashboard/reviews",
      });
    } else if (returningClients.length > 0) {
      const clientNames = [
        ...new Set(
          returningClients
            .filter((a) => a.clientFirstName)
            .map(
              (a) => `${a.clientFirstName} ${a.clientLastName}`
            )
        ),
      ].slice(0, 3);

      recommendations.push({
        id: "returning-clients",
        type: "client",
        priority: "low",
        title: `${returningClients.length} ${pluralPl(returningClients.length, "powracający klient", "powracający klienci", "powracających klientów")} jutro`,
        description: `Stali klienci: ${clientNames.join(", ")}${returningClients.length > 3 ? ` i ${returningClients.length - 3} więcej` : ""}. Pamiętaj o personalizacji obsługi!`,
        actionLabel: "Lista klientów",
        actionHref: "/dashboard/clients",
      });
    }
  }

  // ─── Recommendation #7: First appointment preparation ───
  if (firstApt) {
    const aptTime = formatTime(firstApt.startTime);
    const prepTime = new Date(firstApt.startTime);
    prepTime.setMinutes(prepTime.getMinutes() - 15);
    const prepTimeStr = formatTime(prepTime);

    recommendations.push({
      id: "first-appointment-prep",
      type: "preparation",
      priority: "medium",
      title: `Przygotuj salon do ${aptTime}`,
      description: `Pierwsza wizyta jutro o ${aptTime} (${firstApt.serviceName || "usługa"} dla ${firstApt.clientFirstName ? `${firstApt.clientFirstName} ${firstApt.clientLastName}` : "klienta walk-in"} z ${firstApt.employeeFirstName} ${firstApt.employeeLastName}). Zalecane otwarcie salonu o ${prepTimeStr} - 15 minut przed wizytą.`,
      timeSlot: aptTime,
    });
  }

  // ─── Recommendation #8: Peak hours analysis ───
  if (tomorrowAppointments.length >= 3) {
    const hourBuckets: Record<number, number> = {};
    for (const apt of tomorrowAppointments) {
      // Godzina na zegarze salonu; getHours() na serwerze dałby godzinę UTC.
      const hour = Math.floor(
        minutesOfDayInSalonZone(apt.startTime) / MINUTES_PER_HOUR
      );
      hourBuckets[hour] = (hourBuckets[hour] || 0) + 1;
    }

    const peakHour = Object.entries(hourBuckets).reduce(
      (max, [hour, count]) =>
        count > max.count ? { hour: parseInt(hour), count } : max,
      { hour: 0, count: 0 }
    );

    if (peakHour.count >= 3) {
      recommendations.push({
        id: "peak-hour",
        type: "schedule",
        priority: "medium",
        title: `Szczyt wizyt o ${peakHour.hour}:00`,
        description: `O godzinie ${peakHour.hour}:00 zaplanowanych jest ${peakHour.count} wizyt jednocześnie. Upewnij się, że wystarczy stanowisk i produktów na obsługę wszystkich klientów.`,
        timeSlot: `${peakHour.hour}:00`,
      });
    }
  }

  // ─── Recommendation #9: Unconfirmed appointments ───
  const unconfirmedApts = tomorrowAppointments.filter(
    (apt) => apt.status === "scheduled"
  );
  if (unconfirmedApts.length > 0) {
    const confirmedCount =
      tomorrowAppointments.length - unconfirmedApts.length;
    recommendations.push({
      id: "unconfirmed-appointments",
      type: "warning",
      priority: unconfirmedApts.length >= 3 ? "high" : "medium",
      title: `${unconfirmedApts.length} ${pluralPl(unconfirmedApts.length, "wizyta niepotwierdzona", "wizyty niepotwierdzone", "wizyt niepotwierdzonych")}`,
      description: `${unconfirmedApts.length} z ${tomorrowAppointments.length} jutrzejszych wizyt nie zostało potwierdzonych (${confirmedCount} potwierdzonych). Rozważ wysłanie przypomnień SMS, aby zmniejszyć ryzyko no-show.`,
      actionLabel: "Konfiguruj powiadomienia",
      actionHref: "/dashboard/notifications",
    });
  }

  // Sort recommendations: high > medium > low priority
  const priorityOrder = { high: 0, medium: 1, low: 2 };
  recommendations.sort(
    (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]
  );

  return { summary, recommendations };
}

/**
 * Glowna funkcja: generuje rekomendacje na jutro dla salonu.
 * Zwraca pelny ksztalt odpowiedzi JSON trasy.
 */
export async function generateDailyRecommendations(
  salonId: string
): Promise<DailyRecommendationsResult> {
  const now = new Date();
  const boundaries = getDailyDateBoundaries(now);
  const data = await fetchDailyData(salonId, boundaries);
  const { summary, recommendations } = buildDailyAnalysis(data, boundaries);

  return {
    success: true,
    summary,
    recommendations,
    generatedAt: now.toISOString(),
    tomorrowDate: boundaries.tomorrowStart.toISOString(),
  };
}
