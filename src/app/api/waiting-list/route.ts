import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { eq, and, desc, isNull, isNotNull } from "drizzle-orm";
import { withApiHandler } from "@/lib/api-handler";
import { validateBody, createWaitingListSchema } from "@/lib/api-validation";
import { auth } from "@/lib/auth";
import { getUserSalon } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { requireWritableSalon } from "@/lib/salon-write-access";
import {
  waitingList,
  clients,
  services,
  employees,
} from "@/lib/schema";
import { moduleDisabledResponse } from "@/lib/server/frozen-guard";
import { getSalonModules } from "@/lib/server/modules";
import { forSalon } from "@/lib/server/repository";
// GET /api/waiting-list - List waiting list entries for the salon owner's salon
export const GET = withApiHandler(
  {
    auth: "user",
    logLabel: "[WaitingList API] GET",
    errorMessage: "Nie udało się pobrać listy oczekujących",
  },
  async ({ request }) => {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Brak autoryzacji" },
        { status: 401 }
      );
    }

    // Find the salon owned by the current user
    const salon = await getUserSalon();

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Nie znaleziono salonu dla tego użytkownika" },
        { status: 403 }
      );
    }

    // Przełącznik modułu w ustawieniach salonu — przed odczytem danych
    const modules = await getSalonModules(salon.id);
    if (!modules.waitingList) return moduleDisabledResponse();

    const { searchParams } = new URL(request.url);
    const serviceId = searchParams.get("serviceId");
    const statusFilter = searchParams.get("status");

    // Build filter conditions
    const conditions = [eq(waitingList.salonId, salon.id)];

    if (serviceId) {
      conditions.push(eq(waitingList.serviceId, serviceId));
    }

    // Filter by logical status derived from notifiedAt and accepted fields:
    //   pending  = notifiedAt IS NULL, accepted IS NULL
    //   notified = notifiedAt IS NOT NULL, accepted IS NULL
    //   accepted = accepted = true
    //   declined = accepted = false
    if (statusFilter === "pending") {
      conditions.push(isNull(waitingList.notifiedAt));
      conditions.push(isNull(waitingList.accepted));
    } else if (statusFilter === "notified") {
      conditions.push(isNotNull(waitingList.notifiedAt));
      conditions.push(isNull(waitingList.accepted));
    } else if (statusFilter === "accepted") {
      conditions.push(eq(waitingList.accepted, true));
    } else if (statusFilter === "declined") {
      conditions.push(eq(waitingList.accepted, false));
    }

    const result = await forSalon(salon.id).raw((tx) =>
      tx
        .select({
          entry: waitingList,
          client: clients,
          service: services,
          employee: employees,
        })
        .from(waitingList)
        .innerJoin(clients, eq(waitingList.clientId, clients.id))
        .leftJoin(services, eq(waitingList.serviceId, services.id))
        .leftJoin(
          employees,
          eq(waitingList.preferredEmployeeId, employees.id)
        )
        .where(and(...conditions))
        .orderBy(desc(waitingList.createdAt))
    );

    const formattedEntries = result.map((row) => ({
      id: row.entry.id,
      salonId: row.entry.salonId,
      clientId: row.entry.clientId,
      clientName: `${row.client.firstName} ${row.client.lastName}`,
      clientPhone: row.client.phone || null,
      clientEmail: row.client.email || null,
      serviceId: row.entry.serviceId,
      serviceName: row.service?.name || null,
      preferredEmployeeId: row.entry.preferredEmployeeId,
      preferredEmployeeName: row.employee
        ? `${row.employee.firstName} ${row.employee.lastName}`
        : null,
      preferredDate: row.entry.preferredDate,
      notifiedAt: row.entry.notifiedAt,
      accepted: row.entry.accepted,
      createdAt: row.entry.createdAt,
    }));

    logger.info(`[WaitingList API] GET: ${formattedEntries.length} entries for salon ${salon.id}`);

    return NextResponse.json({
      success: true,
      data: formattedEntries,
      count: formattedEntries.length,
    });
  }
);

// POST /api/waiting-list - Add a client to the waiting list (staff action)
export const POST = withApiHandler(
  {
    auth: "user",
    logLabel: "[WaitingList API] POST",
    errorMessage: "Nie udało się dodać klienta do listy oczekujących",
  },
  async ({ request }) => {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Brak autoryzacji" },
        { status: 401 }
      );
    }

    // Find the salon owned by the current user
    const salon = await getUserSalon();

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Nie znaleziono salonu dla tego użytkownika" },
        { status: 403 }
      );
    }
    const salonReadOnly = await requireWritableSalon(salon.id);
    if (salonReadOnly) return salonReadOnly;

    // Przełącznik modułu w ustawieniach salonu — przed odczytem treści żądania
    const modules = await getSalonModules(salon.id);
    if (!modules.waitingList) return moduleDisabledResponse();

    const body = await request.json();

    // Server-side validation with Zod schema
    const validationError = validateBody(createWaitingListSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    const { clientId, serviceId, preferredEmployeeId, preferredDate } = body;

    // Verify the client belongs to this salon
    const client = await forSalon(salon.id).findOne(clients, clientId);

    if (!client) {
      return NextResponse.json(
        { success: false, error: "Klient nie został znaleziony w tym salonie" },
        { status: 404 }
      );
    }

    // Validate serviceId if provided
    if (serviceId) {
      const service = await forSalon(salon.id).findOne(services, serviceId);

      if (!service) {
        return NextResponse.json(
          {
            success: false,
            error: "Usługa nie została znaleziona w tym salonie",
          },
          { status: 404 }
        );
      }
    }

    // Validate preferredEmployeeId if provided
    if (preferredEmployeeId) {
      const employee = await forSalon(salon.id).findOne(
        employees,
        preferredEmployeeId
      );

      if (!employee) {
        return NextResponse.json(
          {
            success: false,
            error: "Pracownik nie został znaleziony w tym salonie",
          },
          { status: 404 }
        );
      }
    }

    const [newEntry] = await forSalon(salon.id).raw((tx) =>
      tx
        .insert(waitingList)
        .values({
          salonId: salon.id,
          clientId,
          serviceId: serviceId || null,
          preferredEmployeeId: preferredEmployeeId || null,
          preferredDate: preferredDate ? new Date(preferredDate) : null,
          // Źródło, potwierdzenie prośby klienta i autor — wyłącznie po stronie serwera
          source: "staff",
          clientRequestConfirmedAt: new Date(),
          createdByUserId: session.user.id,
        })
        .returning()
    );

    logger.info(`[WaitingList API] POST: Created entry ${newEntry?.id} for client ${clientId} in salon ${salon.id}`);

    return NextResponse.json(
      {
        success: true,
        data: newEntry,
        message: "Klient został dodany do listy oczekujących",
      },
      { status: 201 }
    );
  }
);
