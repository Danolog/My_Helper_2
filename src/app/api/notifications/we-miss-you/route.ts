import { NextResponse } from "next/server";
import { eq, sql, and, lt, isNull, or, inArray, notExists } from "drizzle-orm";
import { isValidUuid, validateBody, weMissYouNotificationSchema } from "@/lib/api-validation";
import { requireCronSecret } from "@/lib/auth-middleware";
import { pastVisitCondition, upcomingVisitCondition } from "@/lib/last-visit";
import { logger } from "@/lib/logger";
import { clients, appointments, notifications, salons } from "@/lib/schema";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
// #193 P5a-2 (decyzja z recenzji D1): jeden salon z obowiązkowego salonId → brama salonu;
// w raw jawny warunek salonu w każdym zapytaniu (także w podzapytaniu wizyt);
// odczyty kończą się przed sprawdzeniem planu i personalizacją AI.
import { forSalon } from "@/lib/server/repository";

/** Nazwa funkcji AI w logu błędów modelu. */
const AI_FEATURE = "we_miss_you";

/** Klient transakcji bramy salonu (parametr callbacku `raw`). */
type SalonTx = Parameters<Parameters<ReturnType<typeof forSalon>["raw"]>[0]>[0];
interface WeMissYouSettings {
  enabled: boolean;
  inactiveDays: number;
  customMessage: string;
  includeBookingLink: boolean;
  autoSend: boolean;
}

const DEFAULT_INACTIVE_DAYS = 30;
const DEFAULT_MESSAGE =
  "Czesc {imie}! Dawno Cie u nas nie widzielismy w {salon}. Minelo juz {dni} dni od Twojej ostatniej wizyty. Tesknimy! Zarezerwuj wizyte i wroc do nas.";
const DEFAULT_INCLUDE_BOOKING_LINK = true;

/** Number of days to wait before sending another "we miss you" notification to the same client. */
const SPAM_GUARD_DAYS = 7;

/**
 * Find inactive clients for a salon based on "we miss you" settings.
 *
 * A client is considered inactive when they have no upcoming booking AND:
 * - Their most recent visit started before the cutoff date, OR
 * - They have no visits at all and were created before the cutoff date.
 *
 * A visit is an appointment that already took place: future, cancelled and
 * no-show appointments do not count (pastVisitCondition), so a fresh
 * cancellation or no-show does not hide a client who has not been in for
 * months. A client with an upcoming, not cancelled booking
 * (upcomingVisitCondition) is excluded outright: she is coming back, and
 * "we miss you, book a visit" would be wrong for her.
 */
async function findInactiveClients(tx: SalonTx, salonId: string, inactiveDays: number) {
  const now = new Date();
  const cutoffDate = new Date(now);
  cutoffDate.setDate(cutoffDate.getDate() - inactiveDays);
  const cutoffISO = cutoffDate.toISOString();

  // Subquery: get the latest visit (already taken place) start time per client
  const lastVisitSubquery = tx
    .select({
      clientId: appointments.clientId,
      lastVisit: sql<string>`MAX(${appointments.startTime})`.as("last_visit"),
    })
    .from(appointments)
    .where(and(eq(appointments.salonId, salonId), pastVisitCondition(now)))
    .groupBy(appointments.clientId)
    .as("last_visit_sq");

  // Left join clients with the last-visit subquery, then filter for inactive ones
  const inactiveClients = await tx
    .select({
      id: clients.id,
      firstName: clients.firstName,
      lastName: clients.lastName,
      phone: clients.phone,
      email: clients.email,
      createdAt: clients.createdAt,
      lastVisit: lastVisitSubquery.lastVisit,
    })
    .from(clients)
    .leftJoin(lastVisitSubquery, eq(clients.id, lastVisitSubquery.clientId))
    .where(
      and(
        eq(clients.salonId, salonId),
        // No upcoming booking in this salon (explicit salon scope, raw() contract)
        notExists(
          tx
            .select({ one: sql`1` })
            .from(appointments)
            .where(
              and(
                eq(appointments.salonId, salonId),
                eq(appointments.clientId, clients.id),
                upcomingVisitCondition(now)
              )
            )
        ),
        or(
          // Has appointments but the latest one is before the cutoff
          and(
            sql`${lastVisitSubquery.lastVisit} IS NOT NULL`,
            sql`${lastVisitSubquery.lastVisit} < ${cutoffISO}::timestamp`
          ),
          // Has no appointments at all and was created before the cutoff
          and(
            isNull(lastVisitSubquery.lastVisit),
            lt(clients.createdAt, cutoffDate)
          )
        )
      )
    );

  // Calculate daysSinceVisit using JavaScript Date math
  const enriched = inactiveClients.map((client) => {
    let lastVisitDate: string | null = null;
    let daysSinceVisit: number;

    if (client.lastVisit) {
      const lastVisitParsed = new Date(client.lastVisit);
      lastVisitDate = lastVisitParsed.toISOString().split("T")[0] ?? null;
      daysSinceVisit = Math.floor(
        (now.getTime() - lastVisitParsed.getTime()) / (1000 * 60 * 60 * 24)
      );
    } else {
      // No appointments: use the client creation date as reference
      const createdAtDate = new Date(client.createdAt);
      lastVisitDate = null;
      daysSinceVisit = Math.floor(
        (now.getTime() - createdAtDate.getTime()) / (1000 * 60 * 60 * 24)
      );
    }

    return {
      id: client.id,
      firstName: client.firstName,
      lastName: client.lastName,
      phone: client.phone,
      email: client.email,
      lastVisitDate,
      daysSinceVisit,
    };
  });

  return { clients: enriched, cutoffDate: cutoffDate.toISOString().split("T")[0] };
}

/**
 * GET /api/notifications/we-miss-you?salonId=...
 *
 * Check for inactive clients and return the list.
 * Also returns the saved "we miss you" settings for the salon.
 */
export async function GET(request: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("clientMarketing");
  if (frozen) return frozen;

  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    const { searchParams } = new URL(request.url);
    const salonId = searchParams.get("salonId");

    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "salonId is required" },
        { status: 400 }
      );
    }

    if (!isValidUuid(salonId)) {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowy salonId" },
        { status: 400 }
      );
    }

    const { weMissYouSettings, inactiveDays, inactiveClients, cutoffDate } = await forSalon(salonId).raw(
      async (tx) => {
        // Get salon with settings
        const [salon] = await tx
          .select({ id: salons.id, settingsJson: salons.settingsJson })
          .from(salons)
          .where(eq(salons.id, salonId))
          .limit(1);

        // Extract "we miss you" settings
        const salonSettings = salon?.settingsJson as Record<string, unknown> | null;
        const weMissYouSettings = (salonSettings?.weMissYou || null) as WeMissYouSettings | null;

        const inactiveDays = weMissYouSettings?.inactiveDays || DEFAULT_INACTIVE_DAYS;

        const { clients: inactiveClients, cutoffDate } = await findInactiveClients(tx, salonId, inactiveDays);
        return { weMissYouSettings, inactiveDays, inactiveClients, cutoffDate };
      }
    );

    return NextResponse.json({
      success: true,
      data: {
        clients: inactiveClients,
        count: inactiveClients.length,
        inactiveDays,
        cutoffDate,
        weMissYouSettings,
      },
    });
  } catch (error) {
    logger.error("[We Miss You Notifications API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to check we-miss-you notifications" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/notifications/we-miss-you
 *
 * Send "we miss you" re-engagement notifications to inactive clients.
 * Creates notification records in the database.
 *
 * Body params:
 *   - salonId: string (required)
 */
export async function POST(request: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("clientMarketing");
  if (frozen) return frozen;

  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON" },
        { status: 400 }
      );
    }

    // Validate request body with Zod schema
    const validationError = validateBody(weMissYouNotificationSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    const { salonId } = body as { salonId: string };

    // Spam guard: batch-check which clients already received a "we miss you" notification recently
    // (single query instead of N individual checks per client)
    const spamGuardDate = new Date();
    spamGuardDate.setDate(spamGuardDate.getDate() - SPAM_GUARD_DAYS);
    const spamGuardISO = spamGuardDate.toISOString();

    // Odczyty w jednej transakcji bramy, zakończone przed planem i AI.
    const { salon, savedSettings, inactiveClients, recentlyNotifiedIds } = await forSalon(salonId).raw(
      async (tx) => {
        // Get salon name and settings
        const [salon] = await tx
          .select({ name: salons.name, settingsJson: salons.settingsJson })
          .from(salons)
          .where(eq(salons.id, salonId))
          .limit(1);

        // Get saved "we miss you" settings
        const salonSettings = salon?.settingsJson as Record<string, unknown> | null;
        const savedSettings = (salonSettings?.weMissYou || {}) as Partial<WeMissYouSettings>;
        const inactiveDays = savedSettings.inactiveDays || DEFAULT_INACTIVE_DAYS;

        // Find inactive clients
        const { clients: inactiveClients } = await findInactiveClients(tx, salonId, inactiveDays);

        const clientIds = inactiveClients.map((c) => c.id);
        const recentlyNotifiedIds = new Set<string>();
        if (clientIds.length > 0) {
          const recentNotifications = await tx
            .select({ clientId: notifications.clientId })
            .from(notifications)
            .where(
              and(
                eq(notifications.salonId, salonId),
                inArray(notifications.clientId, clientIds),
                or(
                  sql`${notifications.message} ILIKE '%tesknimy%'`,
                  sql`${notifications.message} ILIKE '%tęsknimy%'`,
                  sql`${notifications.message} ILIKE '%nie widzieli%'`,
                  sql`${notifications.message} ILIKE '%miss you%'`
                ),
                sql`${notifications.createdAt} >= ${spamGuardISO}::timestamp`
              )
            );
          for (const row of recentNotifications) {
            if (row.clientId) {
              recentlyNotifiedIds.add(row.clientId);
            }
          }
        }
        return { salon, savedSettings, inactiveClients, recentlyNotifiedIds };
      }
    );

    const salonName = salon?.name || "Nasz salon";
    const customMessage = savedSettings.customMessage || DEFAULT_MESSAGE;
    const includeBookingLink =
      savedSettings.includeBookingLink !== undefined
        ? savedSettings.includeBookingLink
        : DEFAULT_INCLUDE_BOOKING_LINK;

    if (inactiveClients.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          notificationsSent: 0,
          message: "Brak nieaktywnych klientów do powiadomienia",
        },
      });
    }

    // Build notification values for batch insert
    const notificationValues: Array<{
      salonId: string;
      clientId: string;
      type: string;
      message: string;
      status: string;
      sentAt: Date;
    }> = [];
    // Track client metadata for the response
    const clientMetadataList: Array<{
      clientId: string;
      clientName: string;
      clientPhone: string | null;
    }> = [];

    // Plan salonu jest staly dla calego requestu — jedno zapytanie zamiast
    // jednego na kazdego klienta w petli
    let hasPro = false;
    try {
      const { isProPlan } = await import("@/lib/subscription");
      hasPro = await isProPlan(salonId);
    } catch (planError) {
      logger.warn("[We Miss You Notifications] Plan check failed, skipping AI personalization", { error: planError });
    }

    // Model raz na request, tylko dla planu Pro. Import dynamiczny: cron bez
    // planu Pro nie ładuje dostawcy AI. Brak konfiguracji (projekt, klucz
    // w pliku) albo błąd ładowania modułów AI → bez modelu, każdy klient
    // dostaje wiadomość z szablonu, cron kończy się 200.
    let personalize:
      | ((message: string, firstName: string, daysSinceVisit: number) => Promise<string | null>)
      | null = null;
    if (hasPro) {
      let logModelError: ((error: unknown) => void) | null = null;
      try {
        const { aiErrorMessage, assertUsableFinish, getChatModel } = await import("@/lib/ai/model");
        logModelError = (error) => {
          aiErrorMessage(error, { feature: AI_FEATURE, salonId });
        };
        const model = getChatModel();
        const { generateText } = await import("ai");
        personalize = async (message, firstName, daysSinceVisit) => {
          try {
            const aiResult = await generateText({
              model,
              prompt: `Spersonalizuj te wiadomosc "tesknimy" dla klienta ${firstName} salonu ${salonName}. Klient nie odwiedzal salonu od ${daysSinceVisit} dni. Oryginalna wiadomosc: "${message}". Zwroc TYLKO tekst wiadomosci, bez komentarzy. Max 300 znakow.`,
              // Tokeny myślenia liczą się do limitu wyjścia.
              maxOutputTokens: 500,
            });
            assertUsableFinish(aiResult.finishReason);
            const aiMessage = aiResult.text.trim();
            return aiMessage.length > 10 ? aiMessage : null;
          } catch (aiError) {
            // Wspólny log błędu modelu: kod i status dostawcy, bez komunikatu
            // wyjątku i treści wiadomości. Klient dostaje szablon.
            aiErrorMessage(aiError, { feature: AI_FEATURE, salonId });
            return null;
          }
        };
      } catch (setupError) {
        if (logModelError) {
          logModelError(setupError);
        } else {
          // Moduł modelu się nie załadował, więc wspólnego logu nie ma: te
          // same stałe pola, nazwa klasy błędu zamiast komunikatu.
          logger.warn("[AI] Model call failed", {
            feature: AI_FEATURE,
            salonId,
            code: "AI_UNAVAILABLE",
            errorName: setupError instanceof Error ? setupError.name : typeof setupError,
          });
        }
      }
    }

    for (const client of inactiveClients) {
      if (recentlyNotifiedIds.has(client.id)) {
        logger.info(`[We Miss You Notifications] Already sent notification to client ${client.id} in the last ${SPAM_GUARD_DAYS} days, skipping`);
        continue;
      }

      // Build the "we miss you" message from the template
      let message = customMessage
        .replace("{imie}", client.firstName)
        .replace("{nazwisko}", client.lastName)
        .replace("{salon}", salonName)
        .replace("{dni}", String(client.daysSinceVisit));

      // Try AI personalization if salon has Pro plan (non-blocking): błąd albo
      // zbyt krótka odpowiedź modelu = wiadomość z szablonu tylko dla tego klienta.
      if (personalize) {
        const aiMessage = await personalize(message, client.firstName, client.daysSinceVisit);
        if (aiMessage) {
          message = aiMessage;
        }
      }

      // Append booking link if enabled
      if (includeBookingLink) {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
        message += ` Zarezerwuj teraz: ${appUrl}/salons/${salonId}/book`;
      }

      // Determine notification channel - send via SMS if phone is available, otherwise email, fallback to push
      const notificationType = client.phone
        ? "sms"
        : client.email
          ? "email"
          : "push";

      notificationValues.push({
        salonId,
        clientId: client.id,
        type: notificationType,
        message,
        status: "sent",
        sentAt: new Date(),
      });

      clientMetadataList.push({
        clientId: client.id,
        clientName: `${client.firstName} ${client.lastName}`,
        clientPhone: client.phone,
      });

      logger.info(`[We Miss You Notifications] Queued notification for client ${client.id} (${notificationType})`);
    }

    // Batch-insert all notifications in a single query instead of N individual INSERTs
    const createdNotifications: Array<Record<string, unknown>> = [];
    if (notificationValues.length > 0) {
      // Wszystkie wartości mają salonId bramy (RLS WITH CHECK jako druga warstwa).
      const inserted = await forSalon(salonId).raw((tx) =>
        tx.insert(notifications).values(notificationValues).returning()
      );

      for (let i = 0; i < inserted.length; i++) {
        const meta = clientMetadataList[i]!;
        createdNotifications.push({
          ...inserted[i],
          clientName: meta.clientName,
          clientPhone: meta.clientPhone,
        });
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        notificationsSent: createdNotifications.length,
        notifications: createdNotifications,
        message: `Wysłano ${createdNotifications.length} powiadomień "tęsknimy"`,
      },
    });
  } catch (error) {
    logger.error("[We Miss You Notifications API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to send we-miss-you notifications" },
      { status: 500 }
    );
  }
}
