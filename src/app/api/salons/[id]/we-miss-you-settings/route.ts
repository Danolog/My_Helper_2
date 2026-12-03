import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { validateBody, weMissYouSettingsSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
export interface WeMissYouSettings {
  enabled: boolean;
  inactiveDays: number; // Number of days since last visit to consider inactive (default 30)
  customMessage: string; // Message template with {imie}, {nazwisko}, {salon}, {dni} placeholders
  includeBookingLink: boolean; // Whether to include booking link in notification
  autoSend: boolean; // Whether to auto-send on cron
}

const DEFAULT_WE_MISS_YOU_SETTINGS: WeMissYouSettings = {
  enabled: false,
  inactiveDays: 30,
  customMessage:
    "Czesć {imie}! Dawno Cię u nas nie widzieliśmy w {salon}. Minęło już {dni} dni od Twojej ostatniej wizyty. Tęsknimy! Zarezerwuj wizytę i wróć do nas.",
  includeBookingLink: true,
  autoSend: false,
};

/**
 * GET /api/salons/[id]/we-miss-you-settings
 *
 * Returns the "we miss you" re-engagement configuration for a salon.
 * Reads from the salon's settingsJson field.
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

    // Extract "we miss you" settings from settingsJson, merge with defaults
    const settings = salon.settingsJson as Record<string, unknown> | null;
    const weMissYouSettings: WeMissYouSettings = {
      ...DEFAULT_WE_MISS_YOU_SETTINGS,
      ...((settings?.weMissYou as Partial<WeMissYouSettings>) || {}),
    };

    return NextResponse.json({
      success: true,
      data: weMissYouSettings,
    });
  } catch (error) {
    logger.error("[We Miss You Settings API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to fetch we-miss-you settings" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/salons/[id]/we-miss-you-settings
 *
 * Updates the "we miss you" re-engagement configuration for a salon.
 * Saves into the salon's settingsJson field under the "weMissYou" key.
 *
 * Body: Partial<WeMissYouSettings>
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
    const validationError = validateBody(weMissYouSettingsSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    // Fetch current salon (tylko do sprawdzenia właściciela — zapis nie scala ustawień)
    const [salon] = await forSalon(id).raw((tx) =>
      tx
        .select({ id: salons.id, ownerId: salons.ownerId })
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

    // Validate the input
    const {
      enabled,
      inactiveDays,
      customMessage,
      includeBookingLink,
      autoSend,
    } = body;

    // Build validated settings
    const newWeMissYouSettings: WeMissYouSettings = {
      enabled:
        typeof enabled === "boolean"
          ? enabled
          : DEFAULT_WE_MISS_YOU_SETTINGS.enabled,
      inactiveDays:
        typeof inactiveDays === "number" &&
        inactiveDays >= 1 &&
        inactiveDays <= 365
          ? inactiveDays
          : DEFAULT_WE_MISS_YOU_SETTINGS.inactiveDays,
      customMessage:
        typeof customMessage === "string" && customMessage.trim().length > 0
          ? customMessage.trim()
          : DEFAULT_WE_MISS_YOU_SETTINGS.customMessage,
      includeBookingLink:
        typeof includeBookingLink === "boolean"
          ? includeBookingLink
          : DEFAULT_WE_MISS_YOU_SETTINGS.includeBookingLink,
      autoSend:
        typeof autoSend === "boolean"
          ? autoSend
          : DEFAULT_WE_MISS_YOU_SETTINGS.autoSend,
    };

    // Zapis atomowy jednym UPDATE (jsonb_set): podmienia tylko klucz `weMissYou`.
    // Zapis całego settingsJson ze starej kopii mógłby przywrócić inne klucze
    // (np. numer BLIK w `deposits`) usunięte równolegle przez właściciela.
    // salons: tabela nadrzędna — filtr jawny po id = salonId.
    await forSalon(id).raw((tx) =>
      tx
        .update(salons)
        .set({
          settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{weMissYou}', ${JSON.stringify(newWeMissYouSettings)}::jsonb)`,
        })
        .where(eq(salons.id, id))
    );

    logger.info(`[We Miss You Settings API] Updated we-miss-you settings for salon ${id}`,
      { settings: newWeMissYouSettings as unknown as Record<string, unknown> });

    return NextResponse.json({
      success: true,
      data: newWeMissYouSettings,
      message: "Ustawienia re-engagement zostały zapisane",
    });
  } catch (error) {
    logger.error("[We Miss You Settings API] PUT Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to update we-miss-you settings" },
      { status: 500 }
    );
  }
}
