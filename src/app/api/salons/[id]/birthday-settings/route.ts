import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { validateBody, birthdaySettingsSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
export interface BirthdaySettings {
  enabled: boolean;
  giftType: "discount" | "product"; // discount percentage or free product
  discountPercentage: number; // e.g., 10, 15, 20
  productName: string; // e.g., "Darmowy zabieg pielegnacyjny"
  customMessage: string; // Custom birthday message template
  autoSend: boolean; // Whether to auto-send on the day
}

const DEFAULT_BIRTHDAY_SETTINGS: BirthdaySettings = {
  enabled: false,
  giftType: "discount",
  discountPercentage: 10,
  productName: "",
  customMessage:
    "Wszystkiego najlepszego z okazji urodzin, {imie}! {salon} zyczy Ci wspanialego dnia!",
  autoSend: false,
};

/**
 * GET /api/salons/[id]/birthday-settings
 *
 * Returns the birthday gift configuration for a salon.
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

    // Extract birthday settings from settingsJson, merge with defaults
    const settings = salon.settingsJson as Record<string, unknown> | null;
    const birthdaySettings: BirthdaySettings = {
      ...DEFAULT_BIRTHDAY_SETTINGS,
      ...((settings?.birthdayGift as Partial<BirthdaySettings>) || {}),
    };

    return NextResponse.json({
      success: true,
      data: birthdaySettings,
    });
  } catch (error) {
    logger.error("[Birthday Settings API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to fetch birthday settings" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/salons/[id]/birthday-settings
 *
 * Updates the birthday gift configuration for a salon.
 * Saves into the salon's settingsJson field under the "birthdayGift" key.
 *
 * Body: Partial<BirthdaySettings>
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
    const validationError = validateBody(birthdaySettingsSchema, body);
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
      giftType,
      discountPercentage,
      productName,
      customMessage,
      autoSend,
    } = body;

    // Build validated settings
    const newBirthdaySettings: BirthdaySettings = {
      enabled: typeof enabled === "boolean" ? enabled : DEFAULT_BIRTHDAY_SETTINGS.enabled,
      giftType:
        giftType === "discount" || giftType === "product"
          ? giftType
          : DEFAULT_BIRTHDAY_SETTINGS.giftType,
      discountPercentage:
        typeof discountPercentage === "number" &&
        discountPercentage >= 0 &&
        discountPercentage <= 100
          ? discountPercentage
          : DEFAULT_BIRTHDAY_SETTINGS.discountPercentage,
      productName:
        typeof productName === "string"
          ? productName.trim()
          : DEFAULT_BIRTHDAY_SETTINGS.productName,
      customMessage:
        typeof customMessage === "string" && customMessage.trim().length > 0
          ? customMessage.trim()
          : DEFAULT_BIRTHDAY_SETTINGS.customMessage,
      autoSend:
        typeof autoSend === "boolean"
          ? autoSend
          : DEFAULT_BIRTHDAY_SETTINGS.autoSend,
    };

    // Zapis atomowy jednym UPDATE (jsonb_set): podmienia tylko klucz `birthdayGift`.
    // Zapis całego settingsJson ze starej kopii mógłby przywrócić inne klucze
    // (np. numer BLIK w `deposits`) usunięte równolegle przez właściciela.
    // salons: tabela nadrzędna — filtr jawny po id = salonId.
    await forSalon(id).raw((tx) =>
      tx
        .update(salons)
        .set({
          settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{birthdayGift}', ${JSON.stringify(newBirthdaySettings)}::jsonb)`,
        })
        .where(eq(salons.id, id))
    );

    logger.info(`[Birthday Settings API] Updated birthday settings for salon ${id}`,
      { settings: newBirthdaySettings as unknown as Record<string, unknown> });

    return NextResponse.json({
      success: true,
      data: newBirthdaySettings,
      message: "Ustawienia urodzinowe zostały zapisane",
    });
  } catch (error) {
    logger.error("[Birthday Settings API] PUT Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to update birthday settings" },
      { status: 500 }
    );
  }
}
