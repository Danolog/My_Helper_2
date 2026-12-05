/**
 * Kreator 4.0 — wejścia bramki `shouldOpenWizard` liczone na serwerze
 * (D2): flaga, rola, salon demo, ciasteczko pominięcia, tryb zapisu salonu
 * i istnienie usługi. Woła je strona „Dziś” (`src/app/dashboard/page.tsx`)
 * i kreator (`src/app/dashboard/start/page.tsx`). Nie w proxy: tam nie ma bazy.
 */
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { isDemoSalon } from "@/lib/demo-salon";
import { isOnboardingWizardOn } from "@/lib/features";
import { logger } from "@/lib/logger";
import { WIZARD_SKIP_COOKIE, shouldOpenWizard } from "@/lib/onboarding/wizard-gate";
import type { SalonContext } from "@/lib/salon-context";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { services } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import type { SalonAccess } from "@/lib/subscription-predicates";

/** Czy salon ma co najmniej jedną usługę (`EXISTS … LIMIT 1` przez `forSalon`). */
export async function salonHasServices(salonId: string): Promise<boolean> {
  const repo = forSalon(salonId);
  const rows = await repo.raw((tx) =>
    tx.select({ id: services.id }).from(services).where(eq(services.salonId, repo.salonId)).limit(1)
  );
  return rows.length > 0;
}

/** Wartość ciasteczka pominięcia kreatora; `undefined` = brak. */
export async function readWizardSkipCookie(): Promise<string | undefined> {
  return (await cookies()).get(WIZARD_SKIP_COOKIE)?.value;
}

/** Stan dostępu salonu (tryb zapisu) — ta sama reguła co `requireWritableSalon`. */
export async function readWizardSalonAccess(salonId: string): Promise<SalonAccess> {
  return readSalonWriteAccess(salonId);
}

/**
 * Czy „Dziś” ma przekierować do kreatora. Tanie warunki (flaga, rola, demo,
 * ciasteczko) najpierw — przy wyłączonej fladze bez zapytań do bazy. Błąd
 * odczytu usług → bez przekierowania (panel zamiast pętli albo błędu strony).
 */
export async function shouldOpenWizardFor(ctx: SalonContext | null): Promise<boolean> {
  if (!ctx) return false;
  const cheap = {
    wizardOn: isOnboardingWizardOn(),
    role: ctx.role,
    isDemo: isDemoSalon(ctx.salonId),
    skipCookie: await readWizardSkipCookie(),
  };
  if (!shouldOpenWizard({ ...cheap, writable: true, hasServices: false })) return false;

  try {
    const [access, hasServices] = await Promise.all([
      readWizardSalonAccess(ctx.salonId),
      salonHasServices(ctx.salonId),
    ]);
    return shouldOpenWizard({ ...cheap, writable: access.mode === "full", hasServices });
  } catch (error) {
    logger.error("[Onboarding wizard] Gate read failed — no redirect", { error, salonId: ctx.salonId });
    return false;
  }
}
