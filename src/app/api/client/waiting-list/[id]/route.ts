import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { clientWaitingListResponseSchema, validateBody } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { ONLINE_BOOKING_UNAVAILABLE_CODE } from "@/lib/client-block";
import { verifiedClientMatchEmail } from "@/lib/client-match";
// ADR-001: ścieżka user-scoped (nie salon-scoped) — świadomie surowe db
import { db } from "@/lib/db";
import { demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { onlineBookingBlockResponse } from "@/lib/online-booking-block";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { waitingList, clients } from "@/lib/schema";
import { PORTAL_WAITING_LIST_COLUMNS } from "@/lib/waiting-list-portal-columns";
import {
  acceptEarlierSlot,
  declineEarlierSlot,
} from "@/lib/waiting-list";
// POST /api/client/waiting-list/[id] - Client accepts or declines a notified slot
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Wlasnosc wpisu po e-mailu tylko dla zweryfikowanego e-maila
    const userEmail = verifiedClientMatchEmail(authResult.user);
    const { id } = await params;

    const rawBody = await request.json();
    const validationError = validateBody(clientWaitingListResponseSchema, rawBody);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }
    const { accepted } = rawBody as { accepted: boolean };

    // Find the waiting list entry with client info for ownership verification
    const [entry] = await db
      .select({
        entry: waitingList,
        client: { email: clients.email },
      })
      .from(waitingList)
      .innerJoin(clients, eq(waitingList.clientId, clients.id))
      .where(eq(waitingList.id, id))
      .limit(1);

    if (!entry) {
      return NextResponse.json(
        { success: false, error: "Wpis na liście oczekujących nie został znaleziony" },
        { status: 404 }
      );
    }

    // Verify the entry belongs to a client linked to this user (by email)
    if (!userEmail || entry.client.email !== userEmail) {
      return NextResponse.json(
        { success: false, error: "Brak dostępu do tego wpisu" },
        { status: 403 }
      );
    }

    // Verify the entry has been notified (notifiedAt must be set)
    if (!entry.entry.notifiedAt) {
      return NextResponse.json(
        {
          success: false,
          error: "Ten wpis nie został jeszcze powiadomiony o dostępnym terminie",
        },
        { status: 400 }
      );
    }

    // Verify the entry hasn't already been accepted or declined
    if (entry.entry.accepted !== null) {
      const previousDecision = entry.entry.accepted
        ? "zaakceptowany"
        : "odrzucony";
      return NextResponse.json(
        {
          success: false,
          error: `Ten wpis został już ${previousDecision}`,
        },
        { status: 409 }
      );
    }

    // Salon demo: przyjęcie terminu zapisuje albo przenosi wizytę, więc go
    // nie przyjmujemy. Odrzucenie oferty niczego nie tworzy i przechodzi.
    if (accepted && isDemoSalon(entry.entry.salonId)) {
      return NextResponse.json(demoSalonRefusal(), { status: 409 });
    }

    // Przyjęcie terminu zapisuje albo przenosi wizytę — w salonie tylko do
    // odczytu (koniec okresu próbnego) rezerwacje online są wstrzymane.
    // Odrzucenie oferty niczego nie zapisuje w kalendarzu i przechodzi.
    if (accepted) {
      const salonReadOnly = await requireWritableSalon(entry.entry.salonId, "public");
      if (salonReadOnly) return salonReadOnly;
    }

    // Przyjęcie terminu, które tworzy NOWĄ wizytę (wpis bez powiązanej
    // wizyty), to rezerwacja online: ta sama reguła dopasowania co w portalu.
    // E-mail konta oraz karta wpisu (jej telefon i e-mail czyta helper w
    // kontekście salonu), więc zablokowana inna karta z tym samym e-mailem albo
    // numerem też zatrzymuje przyjęcie. Przeniesienie istniejącej wizyty nie
    // tworzy rezerwacji i przechodzi, tak jak w acceptEarlierSlot.
    if (accepted && !entry.entry.existingAppointmentId) {
      const blockResponse = await onlineBookingBlockResponse({
        salonId: entry.entry.salonId,
        sessionUser: authResult.user,
        clientId: entry.entry.clientId,
      });
      if (blockResponse) return blockResponse;
    }

    // Use the full accept/decline logic if the entry has an acceptToken
    if (entry.entry.acceptToken) {
      if (accepted) {
        const acceptResult = await acceptEarlierSlot(
          id,
          entry.entry.acceptToken
        );
        logger.info(`[Client WaitingList API] POST [id]: Accept result for ${id}`,
          { result: acceptResult as unknown as Record<string, unknown> });
        // Karta z blokadą rezerwacji online: ten sam 403 i komunikat co
        // onlineBookingBlockResponse przy rezerwacji w portalu.
        if (acceptResult.code === ONLINE_BOOKING_UNAVAILABLE_CODE) {
          return NextResponse.json(
            { success: false, code: acceptResult.code, error: acceptResult.message },
            { status: 403 }
          );
        }
        return NextResponse.json({
          success: acceptResult.success,
          message: acceptResult.message,
          data: {
            appointmentId: acceptResult.appointmentId,
            oldStartTime: acceptResult.oldStartTime,
            newStartTime: acceptResult.newStartTime,
          },
        });
      } else {
        const declineResult = await declineEarlierSlot(
          id,
          entry.entry.acceptToken
        );
        logger.info(`[Client WaitingList API] POST [id]: Decline result for ${id}`,
          { result: declineResult as unknown as Record<string, unknown> });
        return NextResponse.json({
          success: declineResult.success,
          message: declineResult.message,
        });
      }
    }

    // Fallback: simple update for legacy entries without acceptToken
    const [updatedEntry] = await db
      .update(waitingList)
      .set({ accepted })
      .where(eq(waitingList.id, id))
      .returning(PORTAL_WAITING_LIST_COLUMNS);

    const action = accepted ? "zaakceptowal" : "odrzucil";
    logger.info(`[Client WaitingList API] POST [id]: User ${authResult.user.id} ${action} entry ${id}`);

    return NextResponse.json({
      success: true,
      data: updatedEntry,
      message: accepted
        ? "Termin został zaakceptowany. Skontaktuj się z salonem, aby potwierdzić rezerwację."
        : "Termin został odrzucony.",
    });
  } catch (error) {
    logger.error("[Client WaitingList API] POST [id] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zaktualizować wpisu" },
      { status: 500 }
    );
  }
}

// DELETE /api/client/waiting-list/[id] - Client removes themselves from a waiting list
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Wlasnosc wpisu po e-mailu tylko dla zweryfikowanego e-maila
    const userEmail = verifiedClientMatchEmail(authResult.user);
    const { id } = await params;

    // Find the waiting list entry with client info for ownership verification
    const [entry] = await db
      .select({
        entry: waitingList,
        client: { email: clients.email },
      })
      .from(waitingList)
      .innerJoin(clients, eq(waitingList.clientId, clients.id))
      .where(eq(waitingList.id, id))
      .limit(1);

    if (!entry) {
      return NextResponse.json(
        { success: false, error: "Wpis na liście oczekujących nie został znaleziony" },
        { status: 404 }
      );
    }

    // Verify the entry belongs to a client linked to this user (by email)
    if (!userEmail || entry.client.email !== userEmail) {
      return NextResponse.json(
        { success: false, error: "Brak dostępu do tego wpisu" },
        { status: 403 }
      );
    }

    const [deletedEntry] = await db
      .delete(waitingList)
      .where(eq(waitingList.id, id))
      .returning(PORTAL_WAITING_LIST_COLUMNS);

    logger.info(`[Client WaitingList API] DELETE: User ${authResult.user.id} removed entry ${id}`);

    return NextResponse.json({
      success: true,
      data: deletedEntry,
      message: "Zostałeś usunięty z listy oczekujących",
    });
  } catch (error) {
    logger.error("[Client WaitingList API] DELETE Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się usunąć wpisu" },
      { status: 500 }
    );
  }
}
