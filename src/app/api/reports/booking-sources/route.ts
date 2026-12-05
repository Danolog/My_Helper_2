import { NextResponse } from "next/server";
import { and, eq, gte, isNotNull, lte, or, sql, type SQL } from "drizzle-orm";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { buildBookingSourceRows } from "@/lib/reports/booking-sources";
import { requireReportSalon } from "@/lib/reports/require-report-salon";
import { salonRangeEnd, salonRangeStart } from "@/lib/salon-clock";
import { appointments } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * GET /api/reports/booking-sources?salonId=…&dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
 * „Skąd przyszły rezerwacje”: liczba rezerwacji online wg źródła z adresu.
 *
 * - Rezerwacja online = wizyta ze źródłem, z kontem klientki portalu
 *   (booked_by_user_id) albo z danymi gościa (guest_name). Wizyty dodane
 *   w panelu nie mają żadnego z tych pól, więc do raportu nie wchodzą.
 * - Okres po dacie złożenia rezerwacji (created_at, dzień w strefie salonu),
 *   nie po terminie wizyty: raport odpowiada na pytanie, co przyniosło
 *   rezerwacje w tym czasie. Odwołane też się liczą — rezerwacja przyszła.
 * - Dostęp jak w pozostałych raportach (`requireReportSalon`): właściciel albo
 *   personel z grantem „reports”; odczyt przez forSalon (RLS salonu) z jawnym
 *   warunkiem salon_id. Do odpowiedzi trafiają tylko liczby, bez danych klientek.
 */
export async function GET(request: Request) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const salonGuard = await requireReportSalon(request);
    if (salonGuard.error) return salonGuard.error;
    const salonId = salonGuard.salonId;

    const { searchParams } = new URL(request.url);
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");

    const conditions: SQL[] = [
      eq(appointments.salonId, salonId),
      or(
        isNotNull(appointments.bookingSource),
        isNotNull(appointments.bookedByUserId),
        isNotNull(appointments.guestName),
      )!,
    ];
    if (dateFrom) conditions.push(gte(appointments.createdAt, salonRangeStart(dateFrom)));
    if (dateTo) conditions.push(lte(appointments.createdAt, salonRangeEnd(dateTo)));

    const rows = await forSalon(salonId).raw((tx) =>
      tx
        .select({
          source: appointments.bookingSource,
          count: sql<number>`count(*)::int`,
        })
        .from(appointments)
        .where(and(...conditions))
        .groupBy(appointments.bookingSource),
    );

    const { total, withSource, bySource } = buildBookingSourceRows(rows);

    return NextResponse.json({
      success: true,
      data: {
        summary: {
          onlineBookings: total,
          withSource,
          withoutSource: total - withSource,
        },
        bySource,
        filters: { salonId, dateFrom: dateFrom || null, dateTo: dateTo || null },
      },
    });
  } catch (error) {
    logger.error("[Booking Sources Report API] Database error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się przygotować raportu źródeł rezerwacji" },
      { status: 500 },
    );
  }
}
