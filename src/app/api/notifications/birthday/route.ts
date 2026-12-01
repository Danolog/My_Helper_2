import { NextResponse } from "next/server";
import { eq, sql, and, isNotNull, inArray, like } from "drizzle-orm";
import { isValidUuid, validateBody, birthdayNotificationSchema } from "@/lib/api-validation";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { clients, notifications, salons } from "@/lib/schema";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
// #193 P5a-2 (decyzja z recenzji D1): jeden salon z obowiązkowego salonId → brama salonu;
// w raw jawny warunek salonu w każdym zapytaniu; odczyty kończą się przed
// sprawdzeniem planu i personalizacją AI, zapis notyfikacji osobno na końcu.
import { forSalon } from "@/lib/server/repository";
import { dayKeyInSalonZone, salonDayStart } from "@/lib/salon-clock";

/** Końcówka `-MM-DD` daty urodzin dla dnia salonu `YYYY-MM-DD` (wzorzec LIKE). */
function birthdayMonthDaySuffix(dayKey: string): string {
  return dayKey.slice(4);
}

/** Nazwa funkcji AI w logu błędów modelu. */
const AI_FEATURE = "birthday_wishes";

interface BirthdaySettings {
  enabled: boolean;
  giftType: "discount" | "product";
  discountPercentage: number;
  productName: string;
  customMessage: string;
  autoSend: boolean;
}

/**
 * GET /api/notifications/birthday?salonId=...
 *
 * Check for clients with birthdays today and return the list.
 * Also returns the saved birthday gift settings for the salon.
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

    // Urodziny „dziś” w kalendarzu salonu: proces działa w UTC, więc między
    // 00:00 a 01:00/02:00 w Warszawie dzień procesu to jeszcze wczoraj.
    const todayKey = dayKeyInSalonZone(new Date());
    const todayMonthDay = birthdayMonthDaySuffix(todayKey);

    const { salon, birthdayClients } = await forSalon(salonId).raw(async (tx) => {
      // Get salon with settings
      const [salon] = await tx
        .select({ id: salons.id, settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1);

      const birthdayClients = await tx
        .select({
          id: clients.id,
          firstName: clients.firstName,
          lastName: clients.lastName,
          phone: clients.phone,
          email: clients.email,
          birthday: clients.birthday,
        })
        .from(clients)
        .where(
          and(
            eq(clients.salonId, salonId),
            isNotNull(clients.birthday),
            like(clients.birthday, `%${todayMonthDay}`)
          )
        );
      return { salon, birthdayClients };
    });

    // Extract birthday settings
    const salonSettings = salon?.settingsJson as Record<string, unknown> | null;
    const birthdayGiftSettings = (salonSettings?.birthdayGift || null) as BirthdaySettings | null;

    return NextResponse.json({
      success: true,
      data: {
        clients: birthdayClients,
        count: birthdayClients.length,
        todayDate: todayKey,
        birthdaySettings: birthdayGiftSettings,
      },
    });
  } catch (error) {
    logger.error("[Birthday Notifications API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to check birthday notifications" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/notifications/birthday
 *
 * Send birthday wish notifications to all clients with birthdays today.
 * Creates notification records in the database.
 *
 * Uses saved birthday gift settings from the salon's settingsJson.
 * Body params can override saved settings:
 *   - salonId: string (required)
 *   - birthdayDiscount: number (optional) - override discount percentage
 *   - customMessage: string (optional) - override message template
 *   - giftType: string (optional) - override gift type
 *   - productName: string (optional) - override product name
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
    const validationError = validateBody(birthdayNotificationSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    const validated = body as {
      salonId: string;
      birthdayDiscount?: number;
      customMessage?: string;
      giftType?: string;
      productName?: string;
    };
    const { salonId } = validated;

    // Find clients with birthday today (dzień w kalendarzu salonu)
    const todayKey = dayKeyInSalonZone(new Date());
    const todayMonthDay = birthdayMonthDaySuffix(todayKey);

    // Batch-check for existing birthday notifications sent today for this salon
    // (single query instead of N individual checks per client). „Dziś” od
    // północy salonu, nie od północy UTC.
    const todayStartISO = salonDayStart(todayKey).toISOString();

    // Odczyty w jednej transakcji bramy, zakończone przed planem i AI.
    const { salon, birthdayClients, alreadyNotifiedIds } = await forSalon(salonId).raw(async (tx) => {
      // Get salon name and settings
      const [salon] = await tx
        .select({ name: salons.name, settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1);

      const birthdayClients = await tx
        .select({
          id: clients.id,
          firstName: clients.firstName,
          lastName: clients.lastName,
          phone: clients.phone,
          email: clients.email,
          birthday: clients.birthday,
        })
        .from(clients)
        .where(
          and(
            eq(clients.salonId, salonId),
            isNotNull(clients.birthday),
            like(clients.birthday, `%${todayMonthDay}`)
          )
        );

      const alreadyNotifiedIds = new Set<string>();
      const clientIds = birthdayClients.map((c) => c.id);
      if (clientIds.length > 0) {
        const existingNotifications = await tx
          .select({ clientId: notifications.clientId })
          .from(notifications)
          .where(
            and(
              eq(notifications.salonId, salonId),
              inArray(notifications.clientId, clientIds),
              sql`${notifications.message} LIKE '%urodzin%'`,
              sql`${notifications.createdAt} >= ${todayStartISO}::timestamp`
            )
          );
        for (const row of existingNotifications) {
          if (row.clientId) {
            alreadyNotifiedIds.add(row.clientId);
          }
        }
      }
      return { salon, birthdayClients, alreadyNotifiedIds };
    });

    const salonName = salon?.name || "Nasz salon";

    // Get saved birthday gift settings
    const salonSettings = salon?.settingsJson as Record<string, unknown> | null;
    const savedSettings = (salonSettings?.birthdayGift || {}) as Partial<BirthdaySettings>;

    // Merge saved settings with any overrides from the request body
    const giftType = validated.giftType || savedSettings.giftType || "discount";
    const birthdayDiscount =
      validated.birthdayDiscount !== undefined
        ? validated.birthdayDiscount
        : savedSettings.discountPercentage || 0;
    const productName = validated.productName || savedSettings.productName || "";
    const customMessage = validated.customMessage || savedSettings.customMessage || "";

    if (birthdayClients.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          notificationsSent: 0,
          message: "Brak klientów z urodzinami dzisiaj",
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
    const clientMetadata: Array<{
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
      logger.warn("[Birthday Notifications] Plan check failed, skipping AI personalization", { error: planError });
    }

    // Model raz na request, tylko dla planu Pro. Import dynamiczny: cron bez
    // planu Pro nie ładuje dostawcy AI. Brak konfiguracji (projekt, klucz
    // w pliku) albo błąd ładowania modułów AI → bez modelu, każdy klient
    // dostaje życzenia z szablonu, cron kończy się 200.
    let personalize: ((message: string, firstName: string) => Promise<string | null>) | null = null;
    if (hasPro) {
      let logModelError: ((error: unknown) => void) | null = null;
      try {
        const { aiErrorMessage, assertUsableFinish, getChatModel } = await import("@/lib/ai/model");
        logModelError = (error) => {
          aiErrorMessage(error, { feature: AI_FEATURE, salonId });
        };
        const model = getChatModel();
        const { generateText } = await import("ai");
        personalize = async (message, firstName) => {
          try {
            const aiResult = await generateText({
              model,
              prompt: `Spersonalizuj te zyczenia urodzinowe dla klienta ${firstName} salonu ${salonName}. Oryginalna wiadomosc: "${message}". Zachowaj informacje o prezencie/rabacie. Zwroc TYLKO tekst wiadomosci, bez komentarzy. Max 300 znakow.`,
              maxOutputTokens: 500,
            });
            assertUsableFinish(aiResult.finishReason);
            const aiMessage = aiResult.text.trim();
            return aiMessage.length > 10 ? aiMessage : null;
          } catch (aiError) {
            // Wspólny log błędu modelu: kod i status dostawcy, bez komunikatu
            // wyjątku i treści życzeń. Klient dostaje szablon.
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

    for (const client of birthdayClients) {
      if (alreadyNotifiedIds.has(client.id)) {
        logger.info(`[Birthday Notifications] Already sent birthday notification to client ${client.id} today, skipping`);
        continue;
      }

      // Build the birthday message
      let message: string;
      if (customMessage) {
        message = customMessage
          .replace("{imie}", client.firstName)
          .replace("{nazwisko}", client.lastName)
          .replace("{salon}", salonName);
      } else {
        message = `Wszystkiego najlepszego z okazji urodzin, ${client.firstName}! ${salonName} zyczy Ci wspanialego dnia!`;
      }

      // Add gift mention based on type
      if (giftType === "discount" && birthdayDiscount && birthdayDiscount > 0) {
        message += ` Z tej okazji przygotowalismy dla Ciebie ${birthdayDiscount}% rabatu na nastepna wizyte. Zapraszamy!`;
      } else if (giftType === "product" && productName) {
        message += ` Z tej okazji przygotowalismy dla Ciebie prezent: ${productName}. Zapraszamy!`;
      }

      // Try AI personalization if salon has Pro plan (non-blocking): błąd albo
      // zbyt krótka odpowiedź modelu = życzenia z szablonu tylko dla tego klienta.
      if (personalize) {
        const aiMessage = await personalize(message, client.firstName);
        if (aiMessage) {
          message = aiMessage;
        }
      }

      // Append booking link so the client can directly book their next visit
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
      message += ` Zarezerwuj wizyte: ${appUrl}/salons/${salonId}/book`;

      // Determine notification channel - send via SMS if phone is available, otherwise email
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

      clientMetadata.push({
        clientId: client.id,
        clientName: `${client.firstName} ${client.lastName}`,
        clientPhone: client.phone,
      });

      logger.info(`[Birthday Notifications] Queued birthday notification for client ${client.id} (${notificationType})`);
    }

    // Batch-insert all notifications in a single query instead of N individual INSERTs
    const createdNotifications: Array<Record<string, unknown>> = [];
    if (notificationValues.length > 0) {
      // Wszystkie wartości mają salonId bramy (RLS WITH CHECK jako druga warstwa).
      const inserted = await forSalon(salonId).raw((tx) =>
        tx.insert(notifications).values(notificationValues).returning()
      );

      for (let i = 0; i < inserted.length; i++) {
        const meta = clientMetadata[i]!;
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
        message: `Wysłano ${createdNotifications.length} powiadomień urodzinowych`,
      },
    });
  } catch (error) {
    logger.error("[Birthday Notifications API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to send birthday notifications" },
      { status: 500 }
    );
  }
}
