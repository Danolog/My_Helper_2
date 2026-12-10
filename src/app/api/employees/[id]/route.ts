import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { withApiHandler } from "@/lib/api-handler";
import { validateBody, updateEmployeeSchema } from "@/lib/api-validation";
import { isServiceProviderRole } from "@/lib/employee-roles";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { isRetryableLockFailure } from "@/lib/pg-lock-failure";
import { PLAN_TIERS_ENFORCED } from "@/lib/plan-access";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { employees, employeeServices } from "@/lib/schema";
import { canTakeBookings, nonProviderServicesResponse } from "@/lib/server/bookable-staff";
import {
  employeeSlotBusyResponse,
  requireEmployeeSlot,
  setEmployeeSlotLockTimeout,
} from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
// GET /api/employees/[id] - Get single employee with assigned services
export const GET = withApiHandler(
  {
    auth: "user",
    logLabel: "[Employees API] GET by id",
    errorMessage: "Nie udało się pobrać pracownika",
  },
  async ({ params }) => {
    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    const id = params.id!; // segment [id] zawsze obecny w trasie dynamicznej

    const employee = await forSalon(salonId).findOne(employees, id);

    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Nie znaleziono pracownika" },
        { status: 404 }
      );
    }

    // employeeServices jest salon-scoped POSREDNIO (przez employees.salon_id) —
    // czytamy w kontekscie RLS przez raw; wlasciciel juz zweryfikowany powyzej.
    const assignedServices = await forSalon(salonId).raw((tx) =>
      tx
        .select({ serviceId: employeeServices.serviceId })
        .from(employeeServices)
        .where(eq(employeeServices.employeeId, id))
    );

    return NextResponse.json({
      success: true,
      data: {
        ...employee,
        serviceIds: assignedServices.map((s) => s.serviceId),
      },
    });
  }
);

// PUT /api/employees/[id] - Update employee and their service assignments
export const PUT = withApiHandler(
  {
    auth: "user",
    logLabel: "[Employees API] PUT",
    errorMessage: "Nie udało się zaktualizować pracownika",
  },
  async ({ request, params }) => {
    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }
    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    const id = params.id!; // segment [id] zawsze obecny w trasie dynamicznej
    // Walidacja pozostaje w handlerze (nie w opcji schema): oryginalna
    // kolejnosc krokow to salon -> walidacja, a wrapper walidowalby wczesniej.
    const body = await request.json();

    // Server-side validation with Zod schema
    const validationError = validateBody(updateEmployeeSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    const { firstName, lastName, email, phone, role, isActive, serviceIds } =
      body;

    // Validate required fields for update — at least one of firstName or lastName
    // must be non-empty when provided
    if (firstName !== undefined && !firstName?.trim()) {
      return NextResponse.json(
        { success: false, error: "Imię nie może być puste" },
        { status: 400 }
      );
    }
    if (lastName !== undefined && !lastName?.trim()) {
      return NextResponse.json(
        { success: false, error: "Nazwisko nie może być puste" },
        { status: 400 }
      );
    }

    // Czy żądanie MOŻE dodać osobę przyjmującą klientów (reaktywacja albo rola
    // przyjmująca w body). Wtedy limit czekania obejmuje już blokadę wiersza.
    // O tym, czy osoba faktycznie przybywa, decyduje wiersz zablokowany niżej.
    const mayAddBookableStaff =
      PLAN_TIERS_ENFORCED && (isActive === true || (typeof role === "string" && isServiceProviderRole(role)));

    // Odczyt osoby, decyzja o limicie, sprawdzenie limitu i zapis — w JEDNEJ
    // transakcji z kontekstem RLS (employeeServices salon-scoped pośrednio
    // przez employees). Wiersz czytany z FOR UPDATE: równoległa zmiana tej
    // samej osoby (np. dezaktywacja) czeka albo jest już widoczna, więc
    // ani nie obejdzie limitu, ani nie zostanie cofnięta starym stanem.
    let result;
    try {
      result = await forSalon(salonId).raw(async (tx) => {
        if (mayAddBookableStaff) await setEmployeeSlotLockTimeout(tx);
        const [current] = await tx
          .select()
          .from(employees)
          .where(and(eq(employees.id, id), eq(employees.salonId, salonId)))
          .limit(1)
          .for("update");
        if (!current) return { notFound: true } as const;

        const nextRole: string = role || current.role;
        const nextIsActive: boolean = typeof isActive === "boolean" ? isActive : current.isActive;

        // Recepcja nie wykonuje usług (przy włączonym przełączniku planów):
        // przypisanie usług roli nieprzyjmującej to obejście limitu osób.
        if (Array.isArray(serviceIds) && serviceIds.length > 0 && !canTakeBookings(nextRole)) {
          return { nonProviderServices: true } as const;
        }

        // Przybywa osoba przyjmująca klientów: reaktywacja albo zmiana roli
        // z recepcji przy aktywnej osobie. Tylko wtedy limit planu Basic; edycja
        // osób już przyjmujących (także ponad limitem po ręcznej zmianie) przechodzi.
        const addsBookableStaff =
          nextIsActive &&
          isServiceProviderRole(nextRole) &&
          !(current.isActive && isServiceProviderRole(current.role));
        if (addsBookableStaff) {
          const limitRefusal = await requireEmployeeSlot(tx, salonId, { excludeEmployeeId: id });
          if (limitRefusal) return { limitRefusal } as const;
        }

        const [row] = await tx
          .update(employees)
          .set({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            email: email?.trim() || null,
            phone: phone?.trim() || null,
            role: nextRole,
            isActive: nextIsActive,
            updatedAt: new Date(),
          })
          .where(and(eq(employees.id, id), eq(employees.salonId, salonId)))
          .returning();

        // Update service assignments if provided
        if (Array.isArray(serviceIds)) {
          // Remove all existing assignments
          await tx
            .delete(employeeServices)
            .where(eq(employeeServices.employeeId, id));

          // Insert new assignments
          if (serviceIds.length > 0) {
            await tx.insert(employeeServices).values(
              serviceIds.map((serviceId: string) => ({
                employeeId: id,
                serviceId,
              }))
            );
          }
        }

        return { updated: row } as const;
      });
    } catch (error) {
      // Blokadę wiersza albo limitu trzymała inna zmiana zespołu dłużej niż
      // limit czekania (albo zakleszczenie): transakcja wycofana, nic nie zapisano.
      if (isRetryableLockFailure(error)) {
        logger.warn("[Employees API] Employee slot lock busy", { salonId, employeeId: id });
        return employeeSlotBusyResponse();
      }
      throw error;
    }
    if ("notFound" in result) {
      return NextResponse.json(
        { success: false, error: "Nie znaleziono pracownika" },
        { status: 404 }
      );
    }
    if ("nonProviderServices" in result) return nonProviderServicesResponse();
    if ("limitRefusal" in result) return result.limitRefusal;

    return NextResponse.json({ success: true, data: result.updated });
  }
);
