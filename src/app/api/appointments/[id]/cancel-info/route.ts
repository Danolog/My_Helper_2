import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { isForeignAppointment } from "@/lib/appointment-access";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { depositVariantFor } from "@/lib/salon-cancellation";
import { appointments, clients, depositPayments, employees, services } from "@/lib/schema";
import { getSalonContext } from "@/lib/salon-context";
import { forSalon } from "@/lib/server/repository";
// GET /api/appointments/[id]/cancel-info - Get cancellation policy details for an appointment
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Kontekst z rolą: pracownik widzi tylko własne wizyty (ta sama reguła co
    // GET /api/appointments/[id]).
    const ctx = await getSalonContext();
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    const salonId = ctx.salonId;
    const { id } = await params;

    const [result, paidPayments] = await forSalon(salonId).raw(async (tx) => [
      await tx.select({
        appointment: appointments,
        client: clients,
        employee: employees,
        service: services,
      })
      .from(appointments)
      .leftJoin(clients, eq(appointments.clientId, clients.id))
      .leftJoin(employees, eq(appointments.employeeId, employees.id))
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .where(and(eq(appointments.id, id), eq(appointments.salonId, salonId)))
      .limit(1),
      // Wariant zadatku (RF3): online = płatność Stripe `succeeded`.
      await tx
        .select({ paymentMethod: depositPayments.paymentMethod })
        .from(depositPayments)
        .where(
          and(
            eq(depositPayments.appointmentId, id),
            eq(depositPayments.salonId, salonId),
            eq(depositPayments.status, "succeeded")
          )
        ),
    ] as const);

    const row = result[0];
    // Cudza wizyta pracownika (także konto bez rekordu employees) = ta sama
    // odpowiedź co nieistniejąca, zanim trafią tu dane klienta lub gościa.
    if (!row || isForeignAppointment(ctx, row.appointment.employeeId)) {
      return NextResponse.json(
        { success: false, error: "Appointment not found" },
        { status: 404 }
      );
    }

    const appointment = row.appointment;

    // Already cancelled?
    if (appointment.status === "cancelled") {
      return NextResponse.json(
        { success: false, error: "Wizyta jest już anulowana" },
        { status: 400 }
      );
    }

    // Calculate time difference for cancellation policy
    const now = new Date();
    const startTime = new Date(appointment.startTime);
    const hoursUntilAppointment = (startTime.getTime() - now.getTime()) / (1000 * 60 * 60);
    const isMoreThan24h = hoursUntilAppointment > 24;

    // Determine deposit handling
    const hasDeposit = appointment.depositAmount && parseFloat(appointment.depositAmount) > 0;
    const depositPaid = appointment.depositPaid;

    // refund-fix RF1: odwołanie przez salon zwraca zadatek w całości,
    // niezależnie od reguły 24 h ("forfeit" zostaje w typie dla zgodności UI).
    let depositAction: "refund" | "forfeit" | "none" = "none";
    if (hasDeposit && depositPaid) {
      depositAction = "refund";
    }

    return NextResponse.json({
      success: true,
      data: {
        appointmentId: appointment.id,
        status: appointment.status,
        // Adresat i pracownik do SMS z telefonu salonu po odwołaniu (te same dane,
        // które personel widzi w szczegółach wizyty).
        employeeId: appointment.employeeId,
        guestName: appointment.guestName,
        guestPhone: appointment.guestPhone,
        startTime: appointment.startTime,
        endTime: appointment.endTime,
        hoursUntilAppointment: Math.max(0, hoursUntilAppointment),
        isMoreThan24h,
        isPast: hoursUntilAppointment < 0,
        deposit: {
          amount: appointment.depositAmount ? parseFloat(appointment.depositAmount) : 0,
          paid: !!depositPaid,
          action: depositAction,
          variant: depositVariantFor(appointment.depositAmount, appointment.depositPaid, paidPayments),
        },
        client: row.client ? {
          id: row.client.id,
          name: `${row.client.firstName} ${row.client.lastName}`,
          // Samo imię do treści SMS (bez nazwiska).
          firstName: row.client.firstName,
          phone: row.client.phone,
          email: row.client.email,
        } : null,
        employee: row.employee ? {
          id: row.employee.id,
          name: `${row.employee.firstName} ${row.employee.lastName}`,
        } : null,
        service: row.service ? {
          id: row.service.id,
          name: row.service.name,
          price: row.service.basePrice,
        } : null,
      },
    });
  } catch (error) {
    // Tylko nazwa i kod błędu: treść błędu zapytania niesie parametry.
    logger.error("[Appointments API] Database error", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Failed to get cancellation info" },
      { status: 500 }
    );
  }
}
