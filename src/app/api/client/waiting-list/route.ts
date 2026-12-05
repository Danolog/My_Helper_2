import { NextResponse } from "next/server";
import { eq, and, desc, inArray } from "drizzle-orm";
import { validateBody, clientWaitingListSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { verifiedClientMatchEmail } from "@/lib/client-match";
// ADR-001: ścieżka user-scoped (nie salon-scoped) — świadomie surowe db
import { db } from "@/lib/db";
import { demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { onlineBookingBlockResponse } from "@/lib/online-booking-block";
import { requireWritableSalon } from "@/lib/salon-write-access";
import {
  waitingList,
  clients,
  services,
  employees,
  salons,
} from "@/lib/schema";
import { PORTAL_WAITING_LIST_COLUMNS } from "@/lib/waiting-list-portal-columns";
// GET /api/client/waiting-list - List waiting list entries for the authenticated client
export async function GET() {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Dopasowanie do rekordow klienta tylko po ZWERYFIKOWANYM e-mailu
    // (src/lib/client-match.ts). Niezweryfikowany = brak wpisow, nie blad.
    const userEmail = verifiedClientMatchEmail(authResult.user);
    if (!userEmail) {
      return NextResponse.json({ success: true, data: [], count: 0 });
    }

    // Find all client records linked to this user's email across all salons
    const clientRecords = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.email, userEmail));

    if (clientRecords.length === 0) {
      return NextResponse.json({
        success: true,
        data: [],
        count: 0,
      });
    }

    const clientIds = clientRecords.map((c) => c.id);

    // Fetch waiting list entries for all client records linked to this user
    // in one query (previously one query per client record — N+1)
    const allEntries = await db
      .select({
        // Bez wiersza klienta (imie, telefon, notatki) — portal go nie uzywa.
        entry: waitingList,
        service: { name: services.name },
        employee: { firstName: employees.firstName, lastName: employees.lastName },
        salon: { name: salons.name },
      })
      .from(waitingList)
      .innerJoin(clients, eq(waitingList.clientId, clients.id))
      .leftJoin(services, eq(waitingList.serviceId, services.id))
      .leftJoin(
        employees,
        eq(waitingList.preferredEmployeeId, employees.id)
      )
      .leftJoin(salons, eq(waitingList.salonId, salons.id))
      .where(inArray(waitingList.clientId, clientIds))
      .orderBy(desc(waitingList.createdAt));

    // Build a map of offered employee names for entries that have offeredEmployeeId
    const offeredEmployeeIds = allEntries
      .map((r) => r.entry.offeredEmployeeId)
      .filter((eid): eid is string => eid !== null);
    const offeredEmployeeNames: Record<string, string> = {};
    if (offeredEmployeeIds.length > 0) {
      // One query for all offered employees (previously one per employee)
      const offeredEmployees = await db
        .select({
          id: employees.id,
          firstName: employees.firstName,
          lastName: employees.lastName,
        })
        .from(employees)
        .where(inArray(employees.id, [...new Set(offeredEmployeeIds)]));
      for (const emp of offeredEmployees) {
        offeredEmployeeNames[emp.id] = `${emp.firstName} ${emp.lastName}`;
      }
    }

    // Tylko pola renderowane przez portal (src/app/(client)/waiting-list/page.tsx)
    const formattedEntries = allEntries.map((row) => ({
      id: row.entry.id,
      salonName: row.salon?.name || "Nieznany salon",
      serviceName: row.service?.name || null,
      preferredEmployeeName: row.employee
        ? `${row.employee.firstName} ${row.employee.lastName}`
        : null,
      notifiedAt: row.entry.notifiedAt,
      accepted: row.entry.accepted,
      offeredStartTime: row.entry.offeredStartTime,
      offeredEndTime: row.entry.offeredEndTime,
      offeredEmployeeName: row.entry.offeredEmployeeId
        ? offeredEmployeeNames[row.entry.offeredEmployeeId] || null
        : null,
      existingAppointmentId: row.entry.existingAppointmentId,
      createdAt: row.entry.createdAt,
    }));

    logger.info(`[Client WaitingList API] GET: ${formattedEntries.length} entries for user ${authResult.user.id}`);

    return NextResponse.json({
      success: true,
      data: formattedEntries,
      count: formattedEntries.length,
    });
  } catch (error) {
    logger.error("[Client WaitingList API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać listy oczekujących" },
      { status: 500 }
    );
  }
}

// POST /api/client/waiting-list - Client joins a waiting list for a service at a salon
export async function POST(request: Request) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Zapis na liste podpina konto pod rekord klienta po e-mailu albo tworzy
    // rekord z tym e-mailem — oba tylko dla zweryfikowanego e-maila.
    const userEmail = verifiedClientMatchEmail(authResult.user);
    if (!userEmail) {
      return NextResponse.json(
        {
          success: false,
          error: "Potwierdź adres e-mail, aby dołączyć do listy oczekujących",
        },
        { status: 403 }
      );
    }
    const body = await request.json();
    const validationError = validateBody(clientWaitingListSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }
    const { salonId, serviceId, preferredEmployeeId, preferredDate } = body;

    // Salon demo: zapis na listę tworzy kartę klienta z e-mailem konta
    // w kartotece pokazowej, a oferta z listy — wizytę. Przed odczytem salonu.
    if (isDemoSalon(salonId)) {
      return NextResponse.json(demoSalonRefusal(), { status: 409 });
    }

    const [salon] = await db
      .select({ id: salons.id })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1);

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon nie został znaleziony" },
        { status: 404 }
      );
    }

    // Druga linia: id z bazy, w postaci kanonicznej. salonId z body nie
    // przechodzi walidacji formatu, a baza przyjmuje też inne zapisy uuid.
    if (isDemoSalon(salon.id)) {
      return NextResponse.json(demoSalonRefusal(), { status: 409 });
    }
    const salonReadOnly = await requireWritableSalon(salon.id, "public");
    if (salonReadOnly) return salonReadOnly;

    // Zablokowany klient nie dołącza do listy: oferta z listy tworzy nową
    // wizytę, czyli rezerwację online. To samo sprawdzenie, ten sam 403 i
    // komunikat co przy rezerwacji w portalu — dopasowanie po zweryfikowanym
    // e-mailu konta do kart tego salonu. Przed podpięciem i utworzeniem karty.
    const blockedResponse = await onlineBookingBlockResponse({ salonId, sessionUser: authResult.user });
    if (blockedResponse) return blockedResponse;

    // Tylko id karty: notatki, alergie i preferencje karty nie są tu potrzebne
    // nawet w pamięci serwera (minimalizacja, kryterium 19).
    let [clientRecord] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(
        and(eq(clients.email, userEmail), eq(clients.salonId, salonId))
      )
      .limit(1);

    if (!clientRecord) {
      const userName = authResult.user.name || "";
      const nameParts = userName.split(" ");
      const firstName = nameParts[0] || "Klient";
      const lastName = nameParts.slice(1).join(" ") || "";

      const [newClient] = await db
        .insert(clients)
        .values({
          salonId,
          firstName,
          lastName,
          email: userEmail,
          phone: (authResult.user as unknown as Record<string, string | null>).phone || null,
        })
        .returning({ id: clients.id });

      if (!newClient) {
        return NextResponse.json(
          { success: false, error: "Nie udało się utworzyć profilu klienta" },
          { status: 500 }
        );
      }

      clientRecord = newClient;
      logger.info(`[Client WaitingList API] Auto-created client ${clientRecord.id} for user ${authResult.user.id} at salon ${salonId}`);
    }

    if (serviceId) {
      const [service] = await db
        .select({ id: services.id })
        .from(services)
        .where(
          and(eq(services.id, serviceId), eq(services.salonId, salonId))
        )
        .limit(1);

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

    if (preferredEmployeeId) {
      const [employee] = await db
        .select({ id: employees.id })
        .from(employees)
        .where(
          and(
            eq(employees.id, preferredEmployeeId),
            eq(employees.salonId, salonId)
          )
        )
        .limit(1);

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

    const [newEntry] = await db
      .insert(waitingList)
      .values({
        salonId,
        clientId: clientRecord.id,
        serviceId: serviceId || null,
        preferredEmployeeId: preferredEmployeeId || null,
        preferredDate: preferredDate ? new Date(preferredDate) : null,
      })
      .returning(PORTAL_WAITING_LIST_COLUMNS);

    logger.info(`[Client WaitingList API] POST: User ${authResult.user.id} joined waiting list at salon ${salonId}, entry ${newEntry?.id}`);

    return NextResponse.json(
      {
        success: true,
        data: newEntry,
        message: "Zostałeś dodany do listy oczekujących",
      },
      { status: 201 }
    );
  } catch (error) {
    logger.error("[Client WaitingList API] POST Error", { error: error });
    return NextResponse.json(
      {
        success: false,
        error: "Nie udało się dodać do listy oczekujących",
      },
      { status: 500 }
    );
  }
}
