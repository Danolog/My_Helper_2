import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { validateBody, notificationTypeSettingsSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { parseSmsMode, type SmsMode } from "@/lib/salon-phone-sms";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { isSmsProviderAvailableForSalon } from "@/lib/sms-provider-mode";

/**
 * Odmowa zapisu trybu "provider" salonowi, który nie może go wybrać (wysyłka
 * przez dostawcę wyłączona albo salon spoza listy operatora).
 */
const SMS_PROVIDER_UNAVAILABLE_BODY = {
  success: false,
  code: "SMS_PROVIDER_UNAVAILABLE",
  error: "Automatyczna wysyłka SMS przez MyHelper nie jest jeszcze dostępna dla Twojego salonu. Wkrótce: pakiety SMS.",
} as const;

export interface NotificationTypeSettings {
  smsReminders: boolean; // SMS appointment reminders (1h before)
  pushReminders: boolean; // Push appointment reminders (1h and 24h before)
  birthdayNotifications: boolean; // Birthday greetings
  weMissYouNotifications: boolean; // Re-engagement notifications
  paymentConfirmations: boolean; // Payment confirmation SMS
}

export const DEFAULT_NOTIFICATION_TYPE_SETTINGS: NotificationTypeSettings = {
  smsReminders: true,
  pushReminders: true,
  birthdayNotifications: true,
  weMissYouNotifications: true,
  paymentConfirmations: true,
};

/** Pola klucza `notificationTypes` — reszta body (np. `smsMode`) to inne klucze. */
const NOTIFICATION_TYPE_KEYS = Object.keys(
  DEFAULT_NOTIFICATION_TYPE_SETTINGS
) as (keyof NotificationTypeSettings)[];

/**
 * GET /api/salons/[id]/notification-type-settings
 *
 * Returns the notification type configuration for a salon.
 * Each notification type can be individually enabled/disabled.
 * Zwraca też tryb SMS do klientów (`smsMode`, osobny klucz settingsJson)
 * i `smsProviderAvailable`: czy salon może wybrać tryb "provider" (wysyłka
 * przez dostawcę włączona i salon na liście operatora).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const { id } = await params;

    const [salon] = await forSalon(id).raw((tx) =>
      tx
        .select({ id: salons.id, ownerId: salons.ownerId, settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, id))
        .limit(1)
    );

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    if (salon.ownerId !== authResult.user.id) {
      return NextResponse.json(
        { success: false, error: "Brak uprawnień" },
        { status: 403 }
      );
    }

    // Extract notification type settings from settingsJson, merge with defaults
    const settings = salon.settingsJson as Record<string, unknown> | null;
    const notificationTypeSettings: NotificationTypeSettings = {
      ...DEFAULT_NOTIFICATION_TYPE_SETTINGS,
      ...((settings?.notificationTypes as Partial<NotificationTypeSettings>) || {}),
    };

    return NextResponse.json({
      success: true,
      data: {
        ...notificationTypeSettings,
        smsMode: parseSmsMode(settings?.smsMode),
        smsProviderAvailable: isSmsProviderAvailableForSalon(salon.id),
      },
    });
  } catch (error) {
    logger.error("[Notification Type Settings API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to fetch notification type settings" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/salons/[id]/notification-type-settings
 *
 * Updates the notification type configuration for a salon.
 * Saves into the salon's settingsJson field under the "notificationTypes" key.
 *
 * Body: Partial<NotificationTypeSettings> & { smsMode?: SmsMode }
 *
 * `smsMode` to osobny klucz settingsJson, zapisywany tylko, gdy jest w body.
 * Body z samym `smsMode` nie rusza `notificationTypes` (inaczej zapis trybu
 * przywróciłby domyślne typy), a body bez `smsMode` nie rusza trybu — zapis
 * typów ze starego klienta nie wyłączy SMS z telefonu.
 *
 * Tryb "provider" przyjmuje tylko salon, dla którego wysyłka przez dostawcę
 * jest dostępna (`isSmsProviderAvailableForSalon`); inaczej 403
 * `SMS_PROVIDER_UNAVAILABLE` bez zapisu. Wyjątek: salon, który ma już
 * zapisany "provider" (np. zdjęty z listy operatora), może zapisać ustawienia
 * z tym samym trybem — to nie zmiana trybu, a odmowa blokowałaby zapis
 * pozostałych ustawień.
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const { id } = await params;
    const body = await request.json();

    // Server-side validation with Zod schema
    const validationError = validateBody(notificationTypeSettingsSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    // Fetch current salon (właściciel i zapisany tryb SMS — zapis nie scala ustawień)
    const [salon] = await forSalon(id).raw((tx) =>
      tx
        .select({ id: salons.id, ownerId: salons.ownerId, settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, id))
        .limit(1)
    );

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    if (salon.ownerId !== authResult.user.id) {
      return NextResponse.json(
        { success: false, error: "Brak uprawnień" },
        { status: 403 }
      );
    }
    const salonReadOnly = await requireWritableSalon(salon.id);
    if (salonReadOnly) return salonReadOnly;

    const smsMode: SmsMode | undefined = body.smsMode;
    if (smsMode === "provider" && !isSmsProviderAvailableForSalon(salon.id)) {
      const stored = salon.settingsJson as Record<string, unknown> | null | undefined;
      if (parseSmsMode(stored?.smsMode) !== "provider") {
        return NextResponse.json(SMS_PROVIDER_UNAVAILABLE_BODY, { status: 403 });
      }
    }

    const {
      smsReminders,
      pushReminders,
      birthdayNotifications,
      weMissYouNotifications,
      paymentConfirmations,
    } = body;

    // Build validated settings - only override if explicitly set as boolean
    const newSettings: NotificationTypeSettings = {
      smsReminders:
        typeof smsReminders === "boolean"
          ? smsReminders
          : DEFAULT_NOTIFICATION_TYPE_SETTINGS.smsReminders,
      pushReminders:
        typeof pushReminders === "boolean"
          ? pushReminders
          : DEFAULT_NOTIFICATION_TYPE_SETTINGS.pushReminders,
      birthdayNotifications:
        typeof birthdayNotifications === "boolean"
          ? birthdayNotifications
          : DEFAULT_NOTIFICATION_TYPE_SETTINGS.birthdayNotifications,
      weMissYouNotifications:
        typeof weMissYouNotifications === "boolean"
          ? weMissYouNotifications
          : DEFAULT_NOTIFICATION_TYPE_SETTINGS.weMissYouNotifications,
      paymentConfirmations:
        typeof paymentConfirmations === "boolean"
          ? paymentConfirmations
          : DEFAULT_NOTIFICATION_TYPE_SETTINGS.paymentConfirmations,
    };

    const writeSmsMode = smsMode !== undefined;
    // Body bez żadnego pola typów i bez trybu (np. {}) zachowuje się jak przed
    // dodaniem trybu: zapisuje typy domyślne.
    const writeTypes =
      NOTIFICATION_TYPE_KEYS.some((key) => key in body) || !writeSmsMode;

    // Zapis atomowy (jsonb_set): każdy UPDATE podmienia tylko swój klucz.
    // Zapis całego settingsJson ze starej kopii mógłby przywrócić inne klucze
    // (np. numer BLIK w `deposits`) usunięte równolegle przez właściciela.
    // Oba UPDATE-y idą w jednej transakcji forSalon.
    // salons: tabela nadrzędna — filtr jawny po id = salonId.
    await forSalon(id).raw(async (tx) => {
      if (writeTypes) {
        await tx
          .update(salons)
          .set({
            settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{notificationTypes}', ${JSON.stringify(newSettings)}::jsonb)`,
          })
          .where(eq(salons.id, id));
      }
      if (writeSmsMode) {
        await tx
          .update(salons)
          .set({
            settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{smsMode}', ${JSON.stringify(smsMode)}::jsonb)`,
          })
          .where(eq(salons.id, id));
      }
    });

    // Odpowiedź opisuje tylko to, co zostało zapisane.
    const saved = {
      ...(writeTypes ? newSettings : {}),
      ...(writeSmsMode ? { smsMode } : {}),
    };

    logger.info(`[Notification Type Settings API] Updated notification type settings for salon ${id}`,
      { settings: saved as Record<string, unknown> });

    return NextResponse.json({
      success: true,
      data: saved,
      message: "Ustawienia typów powiadomień zostały zapisane",
    });
  } catch (error) {
    logger.error("[Notification Type Settings API] PUT Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to update notification type settings" },
      { status: 500 }
    );
  }
}
