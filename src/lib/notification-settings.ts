import { eq } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { FALLBACK_SMS_MODE, parseSmsMode, type SmsMode } from "@/lib/salon-phone-sms";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

export interface NotificationTypeSettings {
  smsReminders: boolean;
  pushReminders: boolean;
  birthdayNotifications: boolean;
  weMissYouNotifications: boolean;
  paymentConfirmations: boolean;
}

export const DEFAULT_NOTIFICATION_TYPE_SETTINGS: NotificationTypeSettings = {
  smsReminders: true,
  pushReminders: true,
  birthdayNotifications: true,
  weMissYouNotifications: true,
  paymentConfirmations: true,
};

/**
 * Get notification type settings for a salon from the database.
 * Returns defaults (all enabled) if no custom settings exist.
 */
export async function getNotificationTypeSettings(
  salonId: string
): Promise<NotificationTypeSettings> {
  try {
    // Odczyt przez bramę tego salonu (#193).
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx
        .select({ settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1)
    );

    if (!salon) {
      return { ...DEFAULT_NOTIFICATION_TYPE_SETTINGS };
    }

    const settings = salon.settingsJson as Record<string, unknown> | null;
    return {
      ...DEFAULT_NOTIFICATION_TYPE_SETTINGS,
      ...((settings?.notificationTypes as Partial<NotificationTypeSettings>) || {}),
    };
  } catch (error) {
    logger.error("Error fetching notification settings", { salonId, error });
    // Return defaults on error - don't block notifications due to settings fetch failure
    return { ...DEFAULT_NOTIFICATION_TYPE_SETTINGS };
  }
}

/**
 * Tryb SMS do klientów salonu (`settingsJson.smsMode`, zob. SMS_MODES).
 * Brak klucza → DEFAULT_SMS_MODE ("phone", decyzja 30.11). Brak salonu,
 * nieznana wartość albo błąd odczytu → FALLBACK_SMS_MODE ("off"): bez
 * pewności co do ustawień salonu nie pokazujemy przycisków SMS.
 *
 * `salonId` musi pochodzić z sesji (`requireSalonStaff()` → `ctx.salonId`),
 * nigdy z adresu ani body: `forSalon(salonId)` ustawia kontekst na salon,
 * który mu podamy, więc nie chroni przed identyfikatorem od klienta.
 */
export async function getSmsMode(salonId: string): Promise<SmsMode> {
  try {
    // Odczyt przez bramę tego salonu (#193).
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx
        .select({ settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1)
    );

    if (!salon) return FALLBACK_SMS_MODE;
    const settings = salon.settingsJson as Record<string, unknown> | null | undefined;
    return parseSmsMode(settings?.smsMode);
  } catch (error) {
    logger.error("Error fetching SMS mode", { salonId, error });
    return FALLBACK_SMS_MODE;
  }
}
