import { NextResponse } from "next/server";
import { eq, and, inArray } from "drizzle-orm";
import { validateBody, bookPackageSchema } from "@/lib/api-validation";
import {
  appointmentConflictWhere,
  dbErrorCode,
  isAppointmentSlotTaken,
  overlapsRange,
} from "@/lib/appointment-overlap";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { depositGuardResponse } from "@/lib/deposit-guard";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { getSalonContext } from "@/lib/salon-context";
import { assertSalonRefs } from "@/lib/salon-refs";
import { appointments, promotions, services, timeBlocks } from "@/lib/schema";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
import { requireWritablePlanFeature } from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
/**
 * POST /api/appointments/book-package
 * Book all services in a package promotion as sequential appointments
 *
 * Body:
 *   promotionId - ID of the package promotion
 *   employeeId - Employee to book with
 *   clientId - Optional client ID
 *   date - Booking date (YYYY-MM-DD)
 *   startTime - Start time for the first service (ISO string)
 */
export async function POST(request: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("complexPromotions");
  if (frozen) return frozen;

  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const body = await request.json();
    const validationError = validateBody(bookPackageSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }
    const { promotionId, employeeId, clientId, startTime } = body;

    // Tenant isolation (ADR-001): trasa wołana z dashboardu właściciela —
    // salon z sesji; promocja/usługi/terminy muszą należeć do tego salonu.
    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }
    // Tryb tylko do odczytu, potem plan: pakiet to rabat, rabaty tylko w Pro
    // (druga linia na wypadek odmrożenia, jak trasy check*).
    const writeRefusal = await requireWritablePlanFeature(salonId, "promotions");
    if (writeRefusal) return writeRefusal;
    const repo = forSalon(salonId);

    // P1 (audyt bezpieczeństwa): klient i pracownik z body musza nalezec do salonu z sesji —
    // inaczej pakiet podpinalby cudzego klienta albo blokowal kalendarz
    // pracownika innego salonu (overlap/timeBlocks filtruja po employeeId).
    // Wykonawca pakietu musi przyjmować klientów (recepcja → ten sam 400).
    const refsError = await assertSalonRefs(salonId, { clientId, employeeId, employeeMustTakeBookings: true });
    if (refsError) return refsError;

    // 1. Get the package promotion (scoped to the caller's salon)
    const promotion = await repo.findOne(promotions, promotionId);

    if (!promotion) {
      return NextResponse.json(
        { success: false, error: "Promotion not found" },
        { status: 404 }
      );
    }

    if (promotion.type !== "package") {
      return NextResponse.json(
        { success: false, error: "Promotion is not a package type" },
        { status: 400 }
      );
    }

    if (!promotion.isActive) {
      return NextResponse.json(
        { success: false, error: "Package promotion is not active" },
        { status: 400 }
      );
    }

    // Check date validity
    const now = new Date();
    if (promotion.startDate && new Date(promotion.startDate) > now) {
      return NextResponse.json(
        { success: false, error: "Package promotion has not started yet" },
        { status: 400 }
      );
    }
    if (promotion.endDate && new Date(promotion.endDate) < now) {
      return NextResponse.json(
        { success: false, error: "Package promotion has expired" },
        { status: 400 }
      );
    }

    // 2. Get package service IDs from conditions
    const conditions = (promotion.conditionsJson as Record<string, unknown>) || {};
    const packageServiceIds = (conditions.packageServiceIds as string[]) || [];

    if (packageServiceIds.length < 2) {
      return NextResponse.json(
        { success: false, error: "Package must contain at least 2 services" },
        { status: 400 }
      );
    }

    // 3. Fetch all services in the package (scoped to the salon)
    const packageServices = await repo.listOwned(
      services,
      inArray(services.id, packageServiceIds)
    );

    if (packageServices.length !== packageServiceIds.length) {
      return NextResponse.json(
        { success: false, error: "One or more services in the package no longer exist" },
        { status: 400 }
      );
    }

    // Order services in same order as packageServiceIds
    const orderedServices = packageServiceIds
      .map((id) => packageServices.find((s) => s.id === id))
      .filter((s): s is typeof packageServices[0] => s !== undefined);

    // 4. Calculate sequential time slots for all services
    const packagePrice = parseFloat(promotion.value);
    const totalIndividualPrice = orderedServices.reduce(
      (sum, svc) => sum + parseFloat(svc.basePrice),
      0
    );
    const totalDuration = orderedServices.reduce(
      (sum, svc) => sum + svc.baseDuration,
      0
    );

    let currentStart = new Date(startTime);
    const appointmentSlots = orderedServices.map((svc) => {
      const start = new Date(currentStart);
      const end = new Date(start.getTime() + svc.baseDuration * 60000);
      currentStart = end; // Next service starts when this one ends
      return { service: svc, start, end };
    });

    // 5. Check for overlapping appointments for the entire duration
    // #63: ta sama reguła co /api/appointments — usługa z zadatkiem nie
    // powstaje bez wpłaty, chyba że rezerwuje personel TEGO salonu
    // (rozpoznany jak w create-session). Moduł jest zamrożony; reguła działa
    // na wypadek odmrożenia. Każda usługa pakietu osobno, przed kolizjami.
    const staffCtx = await getSalonContext();
    const isSalonStaff = staffCtx?.salonId === salonId;
    // #193: pakiet zarezerwowany przez personel salonu należy do klienta
    // z kartoteki, nie do konta personelu (portal klienta szuka wizyt po
    // booked_by_user_id). Konto spoza personelu — jak dotąd z sesji.
    const bookedByUserId: string | null = isSalonStaff
      ? null
      : authResult.user.id || null;
    if (!isSalonStaff) {
      for (const slot of appointmentSlots) {
        const depositError = await depositGuardResponse({
          salonId,
          serviceId: slot.service.id,
          startTime: slot.start,
          sessionUser: authResult.user ?? null,
        });
        if (depositError) return depositError;
      }
    }

    const firstStart = appointmentSlots[0]!.start;
    const lastEnd = appointmentSlots[appointmentSlots.length - 1]!.end;

    // Pakiet o zerowym łącznym czasie (usługi z baseDuration 0 w bazie) to
    // przedział pusty — nie trafiłby w warunek kolizji półotwartej (#165).
    if (!(lastEnd.getTime() > firstStart.getTime())) {
      return NextResponse.json(
        { success: false, error: "Package services must have a positive total duration" },
        { status: 400 }
      );
    }

    const overlapping = await repo.raw((tx) =>
      tx
        .select()
        .from(appointments)
        // Cały pakiet jako jeden przedział półotwarty [firstStart, lastEnd) (#165).
        .where(appointmentConflictWhere({ salonId, employeeId, start: firstStart, end: lastEnd }))
    );

    if (overlapping.length > 0) {
      return NextResponse.json(
        { success: false, error: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę" },
        { status: 409 }
      );
    }

    // 6. Check for vacation/time blocks
    // timeBlocks nie ma kolumny salonId — zakres pilnuje filtr po employeeId
    // + kontekst RLS transakcji (repo.raw).
    const conflictingBlocks = await repo.raw((tx) =>
      tx
        .select()
        .from(timeBlocks)
        .where(
          and(
            eq(timeBlocks.employeeId, employeeId),
            overlapsRange(timeBlocks.startTime, timeBlocks.endTime, firstStart, lastEnd)
          )
        )
    );

    if (conflictingBlocks.length > 0) {
      return NextResponse.json(
        { success: false, error: "Employee has time block during the requested period" },
        { status: 409 }
      );
    }

    // 7. Create all appointments — one transaction for the whole package
    // (promotion is fetched scoped, so promotion.salonId === salonId)
    const createdAppointments = await repo.raw(async (tx) => {
      const created = [];

      for (const slot of appointmentSlots) {
        const [newAppointment] = await tx
          .insert(appointments)
          .values({
            salonId,
            clientId: clientId || null,
            employeeId,
            serviceId: slot.service.id,
            bookedByUserId,
            startTime: slot.start,
            endTime: slot.end,
            notes: `Pakiet: ${promotion.name} (${packagePrice.toFixed(2)} zł)`,
            status: "scheduled",
          })
          .returning();

        if (newAppointment) {
          created.push({
            ...newAppointment,
            serviceName: slot.service.name,
            servicePrice: slot.service.basePrice,
          });
        }
      }

      return created;
    });

    logger.info(`[Package Booking API] Booked package "${promotion.name}" with ${createdAppointments.length} services. ` +
      `Package price: ${packagePrice.toFixed(2)} PLN (individual total: ${totalIndividualPrice.toFixed(2)} PLN). ` +
      `Savings: ${(totalIndividualPrice - packagePrice).toFixed(2)} PLN`);

    return NextResponse.json({
      success: true,
      data: {
        packageName: promotion.name,
        packagePrice,
        totalIndividualPrice: Math.round(totalIndividualPrice * 100) / 100,
        savings: Math.round((totalIndividualPrice - packagePrice) * 100) / 100,
        totalDuration,
        appointments: createdAppointments,
      },
    }, { status: 201 });
  } catch (error) {
    // #171: równoległy zapis zajął termin (EXCLUDE w bazie: 23P01 albo 40P01
    // przy jego sprawdzaniu); transakcja pakietu
    // wycofana w całości — żadna wizyta pakietu nie zostaje.
    if (isAppointmentSlotTaken(error)) {
      return NextResponse.json(
        { success: false, error: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę" },
        { status: 409 }
      );
    }
    logger.error("[Package Booking API] Error", { error, code: dbErrorCode(error) });
    return NextResponse.json(
      { success: false, error: "Failed to book package" },
      { status: 500 }
    );
  }
}
