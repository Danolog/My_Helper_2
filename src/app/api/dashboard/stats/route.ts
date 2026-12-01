import { NextResponse } from "next/server";
import { eq, and, gte, lte, not, inArray } from "drizzle-orm";
import { withApiHandler } from "@/lib/api-handler";
// ADR-001 R2b: własna weryfikacja własności salonu (ownerId → 403) — świadomie surowe db
import { db } from "@/lib/db";
import {
  appointments,
  clients,
  employees,
  services,
  salons,
  workSchedules,
} from "@/lib/schema";
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  salonDayEnd,
  salonDayStart,
  salonMonthStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";
/**
 * Granice „dziś”, 30 dni i bieżącego miesiąca w kalendarzu salonu
 * (Europe/Warsaw) jako chwile. Wcześniej data była warszawska, ale północ
 * liczona `new Date(y, m, d)` w strefie procesu (UTC), więc „dziś” zaczynało
 * się o 01:00/02:00 czasu salonu.
 */
function getWarsawDateBoundaries(now: Date = new Date()) {
  const todayKey = dayKeyInSalonZone(now);

  const todayStart = salonDayStart(todayKey);
  const todayEnd = salonDayEnd(todayKey);
  const thirtyDaysAgo = salonDayStart(addDaysToDayKey(todayKey, -30));
  const monthStart = salonMonthStart(now);
  // Ostatnia ms miesiąca = północ salonu 1. dnia następnego miesiąca − 1 ms.
  const monthEnd = new Date(salonMonthStart(now, 1).getTime() - 1);

  const todayDow = weekdayOfDayKey(todayKey);

  return { now, todayStart, todayEnd, thirtyDaysAgo, monthStart, monthEnd, todayDow };
}

// GET /api/dashboard/stats - Dashboard overview data
// Returns: today's appointments, employees working today, cancellation stats, and 30-day stats
export const GET = withApiHandler(
  {
    auth: "user",
    logLabel: "[Dashboard Stats API] GET",
    errorMessage: "Nie udało się pobrać statystyk dashboardu",
  },
  async ({ request, auth }) => {
    const { user } = auth!; // auth: "user" gwarantuje sesje

    const { searchParams } = new URL(request.url);
    const salonId = searchParams.get("salonId");

    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "salonId is required" },
        { status: 400 }
      );
    }

    // Verify the authenticated user owns the requested salon
    const [salon] = await db
      .select({ id: salons.id })
      .from(salons)
      .where(and(eq(salons.id, salonId), eq(salons.ownerId, user.id)))
      .limit(1);

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Brak dostępu do tego salonu" },
        { status: 403 }
      );
    }

    // Date boundaries using Europe/Warsaw timezone
    const { todayStart, todayEnd, thirtyDaysAgo, monthStart, monthEnd, todayDow } =
      getWarsawDateBoundaries();

    // ─── Run independent queries in parallel ──────────────────
    const [todayAppointments, salonEmployees, monthAppointments, last30Appointments, newClients30d] =
      await Promise.all([
        // Today's appointments
        db
          .select({
            id: appointments.id,
            startTime: appointments.startTime,
            endTime: appointments.endTime,
            status: appointments.status,
            notes: appointments.notes,
            clientFirstName: clients.firstName,
            clientLastName: clients.lastName,
            clientPhone: clients.phone,
            employeeId: employees.id,
            employeeFirstName: employees.firstName,
            employeeLastName: employees.lastName,
            employeeColor: employees.color,
            serviceName: services.name,
            servicePrice: services.basePrice,
            serviceDuration: services.baseDuration,
          })
          .from(appointments)
          .leftJoin(clients, eq(appointments.clientId, clients.id))
          .leftJoin(employees, eq(appointments.employeeId, employees.id))
          .leftJoin(services, eq(appointments.serviceId, services.id))
          .where(
            and(
              eq(appointments.salonId, salonId),
              gte(appointments.startTime, todayStart),
              lte(appointments.startTime, todayEnd),
              not(eq(appointments.status, "cancelled"))
            )
          )
          .orderBy(appointments.startTime),

        // Active employees for this salon
        db
          .select({
            id: employees.id,
            firstName: employees.firstName,
            lastName: employees.lastName,
            color: employees.color,
            role: employees.role,
          })
          .from(employees)
          .where(
            and(eq(employees.salonId, salonId), eq(employees.isActive, true))
          ),

        // Cancellation statistics (this month)
        db
          .select({
            status: appointments.status,
          })
          .from(appointments)
          .where(
            and(
              eq(appointments.salonId, salonId),
              gte(appointments.startTime, monthStart),
              lte(appointments.startTime, monthEnd)
            )
          ),

        // Last 30 days statistics
        db
          .select({
            status: appointments.status,
            servicePrice: services.basePrice,
            discountAmount: appointments.discountAmount,
          })
          .from(appointments)
          .leftJoin(services, eq(appointments.serviceId, services.id))
          .where(
            and(
              eq(appointments.salonId, salonId),
              gte(appointments.startTime, thirtyDaysAgo),
              lte(appointments.startTime, todayEnd)
            )
          ),

        // New clients last 30 days
        db
          .select({ id: clients.id })
          .from(clients)
          .where(
            and(
              eq(clients.salonId, salonId),
              gte(clients.createdAt, thirtyDaysAgo)
            )
          ),
      ]);

    // ─── Employees working today (depends on salonEmployees) ──
    const employeeIds = salonEmployees.map((e) => e.id);
    let todaySchedules: { employeeId: string; startTime: string; endTime: string }[] = [];
    if (employeeIds.length > 0) {
      todaySchedules = await db
        .select({
          employeeId: workSchedules.employeeId,
          startTime: workSchedules.startTime,
          endTime: workSchedules.endTime,
        })
        .from(workSchedules)
        .where(
          and(
            inArray(workSchedules.employeeId, employeeIds),
            eq(workSchedules.dayOfWeek, todayDow)
          )
        );
    }

    // Map schedules to employees
    const scheduleMap = new Map(
      todaySchedules.map((s) => [s.employeeId, s])
    );

    const employeesToday = salonEmployees.map((emp) => {
      const schedule = scheduleMap.get(emp.id);
      const appointmentCount = todayAppointments.filter(
        (a) => a.employeeId === emp.id
      ).length;
      return {
        ...emp,
        isWorkingToday: !!schedule,
        workStart: schedule?.startTime ?? null,
        workEnd: schedule?.endTime ?? null,
        appointmentCount,
      };
    });

    // ─── Process cancellation statistics ──────────────────────
    const totalThisMonth = monthAppointments.length;
    const cancelledThisMonth = monthAppointments.filter(
      (a) => a.status === "cancelled"
    ).length;
    const noShowThisMonth = monthAppointments.filter(
      (a) => a.status === "no_show"
    ).length;
    const cancellationRate =
      totalThisMonth > 0
        ? ((cancelledThisMonth + noShowThisMonth) / totalThisMonth) * 100
        : 0;

    // ─── Process last 30 days statistics ──────────────────────
    const total30d = last30Appointments.length;
    const completed30d = last30Appointments.filter(
      (a) => a.status === "completed"
    ).length;
    const cancelled30d = last30Appointments.filter(
      (a) => a.status === "cancelled"
    ).length;

    // Revenue from completed appointments
    let revenue30d = 0;
    for (const a of last30Appointments) {
      if (a.status === "completed" && a.servicePrice) {
        const price = parseFloat(a.servicePrice);
        const discount = a.discountAmount ? parseFloat(a.discountAmount) : 0;
        revenue30d += price - discount;
      }
    }

    // Average per day (last 30 days)
    const avgPerDay = total30d > 0 ? Math.round(total30d / 30) : 0;

    return NextResponse.json({
      success: true,
      data: {
        todayAppointments: todayAppointments.map((a) => ({
          id: a.id,
          startTime: a.startTime,
          endTime: a.endTime,
          status: a.status,
          notes: a.notes,
          clientName:
            a.clientFirstName && a.clientLastName
              ? `${a.clientFirstName} ${a.clientLastName}`
              : "Brak klienta",
          clientPhone: a.clientPhone,
          employeeId: a.employeeId,
          employeeName:
            a.employeeFirstName && a.employeeLastName
              ? `${a.employeeFirstName} ${a.employeeLastName}`
              : "Nieprzypisany",
          employeeColor: a.employeeColor,
          serviceName: a.serviceName || "Brak usługi",
          servicePrice: a.servicePrice ? parseFloat(a.servicePrice) : 0,
          serviceDuration: a.serviceDuration || 0,
        })),
        employeesToday,
        cancellationStats: {
          totalThisMonth,
          cancelledThisMonth,
          noShowThisMonth,
          cancellationRate: Math.round(cancellationRate * 10) / 10,
        },
        last30Days: {
          totalAppointments: total30d,
          completedAppointments: completed30d,
          cancelledAppointments: cancelled30d,
          revenue: Math.round(revenue30d * 100) / 100,
          avgPerDay,
          newClients: newClients30d.length,
        },
      },
    });
  }
);
