import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { validateBody, salonModulesSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { planFeatureForModule, resolveModules, TOGGLEABLE_MODULES, type ModuleKey } from "@/lib/features";
import { logger } from "@/lib/logger";
import { PLAN_UPGRADE_REQUIRED_CODE, planAllows } from "@/lib/plan-access";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { getSalonPlanScope } from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
import {
  VOUCHER_SELLER_DATA_MISSING_CODE,
  missingVoucherSellerFields,
  voucherSellerDataMessage,
} from "@/lib/vouchers/seller-data";

/**
 * GET /api/salons/[id]/modules
 *
 * Zwraca rozwiązany stan modułów salonu (feature flags, Faza 2).
 * Defaults + zapis z `salons.settingsJson.modules`; hardOff zawsze false.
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

    return NextResponse.json({
      success: true,
      data: resolveModules(salon.settingsJson),
    });
  } catch (error) {
    logger.error("[Modules API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to fetch salon modules" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/salons/[id]/modules
 *
 * Zapisuje przełączniki modułów do `salons.settingsJson.modules`.
 * Body: { modules: Record<ModuleKey, boolean> } — klucze spoza listy
 * przełączalnych modułów (w tym hardOff) są ignorowane.
 *
 * Włączenie „Bony podarunkowe” (wyłączony → włączony) wymaga danych sprzedawcy
 * (nazwa salonu, pełna nazwa firmy, adres, NIP, e-mail): bez kompletu 400
 * `VOUCHER_SELLER_DATA_MISSING` z listą braków (`missing`) i nic nie jest zapisane.
 *
 * Włączenie modułu planu Pro (magazyn, rabaty, raporty zaawansowane;
 * `planFeatureForModule`) przez salon, którego plan go nie daje (Basic) →
 * 403 `PLAN_UPGRADE_REQUIRED` z nazwą funkcji (`feature`), nic nie zapisane.
 * Wyłączenie i ponowny zapis modułu już włączonego (np. z okresu próbnego)
 * przechodzą: przełącznik to preferencja wyglądu, dostęp daje tylko plan.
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

    const validationError = validateBody(salonModulesSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    const [salon] = await forSalon(id).raw((tx) =>
      tx
        .select({
          id: salons.id,
          ownerId: salons.ownerId,
          settingsJson: salons.settingsJson,
          name: salons.name,
          address: salons.address,
          email: salons.email,
        })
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

    // Tylko znane, przełączalne moduły — reszta wejścia jest ignorowana.
    const requested = (body as { modules: Record<string, boolean> }).modules;
    const existingSettings = (salon.settingsJson as Record<string, unknown>) || {};
    const existingModules =
      (existingSettings.modules as Partial<Record<ModuleKey, boolean>>) || {};

    const nextModules: Partial<Record<ModuleKey, boolean>> = { ...existingModules };
    for (const mod of TOGGLEABLE_MODULES) {
      const value = requested[mod.key];
      if (typeof value === "boolean") {
        nextModules[mod.key] = value;
      }
    }

    // Moduły planu Pro: sprawdzenie planu tylko przy włączaniu (wyłączony →
    // włączony). Zakres planu czytamy dopiero wtedy — zwykły zapis bez
    // włączania modułu Pro nie dokłada odczytu subskrypcji.
    const savedModules = resolveModules(existingSettings);
    const enabledProModules = TOGGLEABLE_MODULES.flatMap((mod) => {
      const feature = planFeatureForModule(mod.key);
      return feature !== null && nextModules[mod.key] === true && !savedModules[mod.key] ? [{ mod, feature }] : [];
    });
    if (enabledProModules.length > 0) {
      const scope = await getSalonPlanScope(salon.id);
      const refused = enabledProModules.find(({ feature }) => !planAllows(scope, feature));
      if (refused) {
        logger.info("[Modules API] Module refused: plan feature", { salonId: salon.id, module: refused.mod.key });
        return NextResponse.json(
          {
            success: false,
            code: PLAN_UPGRADE_REQUIRED_CODE,
            feature: refused.feature,
            error: `Moduł „${refused.mod.label}” jest w planie Pro.`,
          },
          { status: 403 }
        );
      }
    }

    // Bony: sprawdzenie danych sprzedawcy tylko przy włączaniu. Wyłączenie i ponowny
    // zapis już włączonego modułu przechodzą (salon nie traci dostępu do oferty
    // po zmianie danych; sprzedaż w 1b sprawdzi dane jeszcze raz).
    const vouchersWereEnabled = savedModules.giftVouchers;
    if (nextModules.giftVouchers === true && !vouchersWereEnabled) {
      const missing = missingVoucherSellerFields(salon);
      if (missing.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: voucherSellerDataMessage(missing),
            code: VOUCHER_SELLER_DATA_MISSING_CODE,
            missing,
          },
          { status: 400 }
        );
      }
    }

    // Zapis atomowy jednym UPDATE (jsonb_set): podmienia tylko klucz `modules`.
    // Zapis całego settingsJson ze starej kopii mógłby przywrócić inne klucze
    // (np. numer BLIK w `deposits`) usunięte równolegle przez właściciela.
    // salons: tabela nadrzędna — filtr jawny po id = salonId.
    await forSalon(id).raw((tx) =>
      tx
        .update(salons)
        .set({
          settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{modules}', ${JSON.stringify(nextModules)}::jsonb)`,
        })
        .where(eq(salons.id, id))
    );

    const resolved = resolveModules({ modules: nextModules });
    logger.info(`[Modules API] Updated modules for salon ${id}`, {
      modules: nextModules as Record<string, unknown>,
    });

    return NextResponse.json({
      success: true,
      data: resolved,
      message: "Ustawienia modułów zostały zapisane",
    });
  } catch (error) {
    logger.error("[Modules API] PUT Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to update salon modules" },
      { status: 500 }
    );
  }
}