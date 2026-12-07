import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { parseBody, blikDepositSettingsSchema } from "@/lib/api-validation";
import { BLIK_CONSENT_VERSION_STALE, BLIK_PRIVACY_POLICY_HREF, BLIK_SETTINGS_NOT_AVAILABLE } from "@/lib/blik-consent";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { isOnlineBookingOpen, requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { requireVoucherOwner } from "@/lib/server/voucher-definitions";
import { voucherSaleReadiness, type VoucherSaleBlock, type VoucherSaleRequirement } from "@/lib/server/vouchers";
import {
  VOUCHER_BLIK_CONSENT_VERSION,
  VOUCHER_SETTINGS_KEY,
  readVoucherBlik,
  type VoucherBlikSettings,
} from "@/lib/vouchers/sale-texts";
import type { VoucherSellerField } from "@/lib/vouchers/seller-data";

/**
 * /api/vouchers/settings — numer BLIK do wpłat za bony (PR bony 1b-ii), osobny od numeru zadatków:
 * potwierdzenie właściciela przy zadatkach dotyczy osób rezerwujących wizytę, a bon kupuje ktoś inny.
 *
 * Zapis w `settingsJson.vouchers = { blikPhone, blikConsentAt, blikConsentVersion }` jednym
 * `jsonb_set` (jak numer zadatków); datę i wersję potwierdzenia nadaje serwer. Zapis numeru zamknięty
 * przy `BLIK_PRIVACY_POLICY_HREF` równym `null` (409 `BLIK_SETTINGS_NOT_AVAILABLE`); usunięcie numeru
 * działa zawsze i zatrzymuje sprzedaż online. Tylko właściciel, moduł bonów włączony
 * (`requireVoucherOwner`). Numer nie trafia do logów.
 *
 * GET i PUT oddają też `sale`: listę kontrolną sprzedaży online liczoną tymi samymi funkcjami co
 * trasa publiczna („Kup bon” i zamówienie): `voucherSaleReadiness` (warunki salonu i oferta)
 * oraz `isOnlineBookingOpen` (pełny dostęp), z adresem strony „Kup bon” salonu.
 */

interface VoucherBlikSettingsDto extends VoucherBlikSettings {
  consentCurrent: boolean;
}

function toDto(settings: VoucherBlikSettings): VoucherBlikSettingsDto {
  return {
    ...settings,
    consentCurrent:
      settings.blikPhone !== null &&
      settings.blikConsentAt !== null &&
      settings.blikConsentVersion === VOUCHER_BLIK_CONSENT_VERSION,
  };
}

/** Stan sprzedaży online w panelu; `enabled` tylko bez blokady i bez braków. */
interface VoucherSaleStatusDto {
  enabled: boolean;
  blockedBy: VoucherSaleBlock | "read_only" | null;
  missing: VoucherSaleRequirement[];
  sellerFields: VoucherSellerField[];
  /** Ścieżka strony „Kup bon” salonu (portal klienta); domenę dokleja panel. */
  salePath: string;
}

/** null = salon nie istnieje (404). */
async function readSaleStatus(salonId: string): Promise<VoucherSaleStatusDto | null> {
  const [readiness, fullAccess] = await Promise.all([voucherSaleReadiness(salonId), isOnlineBookingOpen(salonId)]);
  if (!readiness.found) return null;
  const blockedBy = readiness.blockedBy ?? (fullAccess ? null : "read_only");
  return {
    enabled: blockedBy === null && readiness.missing.length === 0,
    blockedBy,
    missing: readiness.missing,
    sellerFields: readiness.sellerFields,
    salePath: `/salons/${salonId}/vouchers`,
  };
}

function salonNotFound() {
  return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
}

function conflict(salonId: string, code: string, error: string) {
  logger.info("[Voucher Settings API] BLIK phone save rejected", { salonId, code });
  return NextResponse.json({ success: false, code, error }, { status: 409 });
}

export async function GET() {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx.select({ settingsJson: salons.settingsJson }).from(salons).where(eq(salons.id, salonId)).limit(1)
    );
    if (!salon) return salonNotFound();
    const sale = await readSaleStatus(salonId);
    if (!sale) return salonNotFound();
    return NextResponse.json({
      success: true,
      data: { ...toDto(readVoucherBlik(salon.settingsJson)), saveAvailable: BLIK_PRIVACY_POLICY_HREF !== null, sale },
    });
  } catch (error) {
    logger.error("[Voucher Settings API] GET Error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się pobrać ustawień bonów" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;
    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(blikDepositSettingsSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });

    if (parsed.data.blikPhone !== null) {
      // Blokada wyłącznie ze stałej w kodzie, jak przy numerze zadatków.
      if (BLIK_PRIVACY_POLICY_HREF === null) {
        return conflict(
          salonId,
          BLIK_SETTINGS_NOT_AVAILABLE,
          "Numer BLIK będzie można zapisać po publikacji polityki prywatności"
        );
      }
      if (parsed.data.consentVersion !== VOUCHER_BLIK_CONSENT_VERSION) {
        return conflict(salonId, BLIK_CONSENT_VERSION_STALE, "Treść potwierdzenia została zaktualizowana. Odśwież stronę");
      }
    }

    const stored: VoucherBlikSettings =
      parsed.data.blikPhone === null
        ? { blikPhone: null, blikConsentAt: null, blikConsentVersion: null }
        : {
            blikPhone: parsed.data.blikPhone,
            blikConsentAt: new Date().toISOString(),
            blikConsentVersion: VOUCHER_BLIK_CONSENT_VERSION,
          };

    const updated = await forSalon(salonId).raw((tx) =>
      tx
        .update(salons)
        .set({
          settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), ${`{${VOUCHER_SETTINGS_KEY}}`}::text[], ${JSON.stringify(stored)}::jsonb)`,
        })
        .where(eq(salons.id, salonId))
        .returning({ id: salons.id })
    );
    if (updated.length === 0) return salonNotFound();
    const sale = await readSaleStatus(salonId);
    if (!sale) return salonNotFound();

    logger.info("[Voucher Settings API] Updated voucher BLIK settings", { salonId, configured: stored.blikPhone !== null });
    return NextResponse.json({ success: true, data: { ...toDto(stored), saveAvailable: BLIK_PRIVACY_POLICY_HREF !== null, sale } });
  } catch (error) {
    logger.error("[Voucher Settings API] PUT Error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się zapisać ustawień bonów" }, { status: 500 });
  }
}
