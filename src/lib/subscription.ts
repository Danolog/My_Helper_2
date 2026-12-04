import { eq, desc } from "drizzle-orm";
import { planAITier, type AITier } from "@/lib/ai/plan-ai-limits";
import { isAIInPlanOpen } from "@/lib/features";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { salonSubscriptions, subscriptionPlans } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  SALON_ACCESS_UNAVAILABLE,
  fullAccessEndedAt,
  pickSalonAccessRow,
  resolveSalonAccess,
  type SalonAccess,
  type SalonSubscriptionAccessRow,
} from "@/lib/subscription-predicates";

export type PlanSlug = "basic" | "pro";

export type CurrentPlan = {
  slug: PlanSlug;
  name: string;
  status: string;
};

type AccessRow = SalonSubscriptionAccessRow & { planName: string };

type AccessRead = { access: SalonAccess; row: AccessRow | undefined };

/**
 * Jeden odczyt: wszystkie wiersze subskrypcji salonu z planem, od najnowszego.
 * Przy tym samym `createdAt` kolejność ustala `id`, malejąco.
 * Dostęp liczy `resolveSalonAccess` w chwili odczytu. Błąd odczytu →
 * `unavailable` (tylko odczyt), bez wyjątku.
 *
 * Odczyt idzie przez `forSalon(salonId).raw` (rola aplikacji + RLS salonu).
 * Wywołanie `forSalon` stoi wewnątrz `try`: przy pustym `salonId` rzuca ono
 * synchronicznie i wynik ma być `unavailable`, jak przy błędzie zapytania.
 */
async function readSalonAccess(salonId: string): Promise<AccessRead> {
  try {
    const rows: AccessRow[] = await forSalon(salonId).raw((tx) =>
      tx
        .select({
          planSlug: subscriptionPlans.slug,
          planName: subscriptionPlans.name,
          status: salonSubscriptions.status,
          trialEndsAt: salonSubscriptions.trialEndsAt,
          currentPeriodStart: salonSubscriptions.currentPeriodStart,
          currentPeriodEnd: salonSubscriptions.currentPeriodEnd,
          createdAt: salonSubscriptions.createdAt,
        })
        .from(salonSubscriptions)
        .innerJoin(subscriptionPlans, eq(salonSubscriptions.planId, subscriptionPlans.id))
        .where(eq(salonSubscriptions.salonId, salonId))
        .orderBy(desc(salonSubscriptions.createdAt), desc(salonSubscriptions.id))
    );

    const row = pickSalonAccessRow(rows);
    if (row?.status === "trialing" && !row.trialEndsAt) {
      // Stan niespójny (każdy trial ma datę końca) — widoczny w logach.
      logger.warn("Trialing subscription without trial end date", { salonId });
    }
    return { access: resolveSalonAccess(rows, new Date()), row };
  } catch (error) {
    logger.error("Error reading salon subscription access", { error, salonId });
    return { access: { ...SALON_ACCESS_UNAVAILABLE }, row: undefined };
  }
}

/**
 * Stan dostępu salonu wg jego subskrypcji (`resolveSalonAccess`). Nie rzuca:
 * błąd odczytu daje `unavailable` / `read_only`.
 */
export async function getSalonAccess(salonId: string): Promise<SalonAccess> {
  return (await readSalonAccess(salonId)).access;
}

/**
 * Chwila utraty pełnego dostępu salonu w trybie tylko do odczytu
 * (`fullAccessEndedAt`) z jednego odczytu subskrypcji. Pełny dostęp, stan bez
 * daty albo błąd odczytu → `null`. Nie rzuca.
 */
export async function getSalonFullAccessEndedAt(salonId: string): Promise<Date | null> {
  const { access, row } = await readSalonAccess(salonId);
  return fullAccessEndedAt(row, access);
}

/**
 * Dostęp salonu do AI: poziom (`AITier` z `@/lib/ai/plan-ai-limits`), plan
 * do limitów zużycia i powód odmowy. Jedna reguła dla bramki tras AI
 * (`requireProAI` / `requireProPlan`) i pola `aiAvailable` w
 * `GET /api/subscriptions/current`, żeby interfejs nie liczył dostępu sam.
 */
export type SalonAIAccess = {
  tier: AITier;
  /** Plan salonu przy poziomie innym niż `none` (limity zużycia), inaczej null. */
  planSlug: string | null;
  /**
   * true, gdy salon ma pełny dostęp wg subskrypcji, ale AI jest wyłączone
   * flagą `AI_IN_PLAN` — bramka odpowiada wtedy `AI_DISABLED`, nie prośbą
   * o subskrypcję.
   */
  switchedOff: boolean;
};

const NO_AI: SalonAIAccess = { tier: "none", planSlug: null, switchedOff: false };

/**
 * Poziom AI ze stanu dostępu salonu:
 * - bez pełnego dostępu (okres próbny po terminie, tylko odczyt, błąd
 *   odczytu) → `none`;
 * - flaga `AI_IN_PLAN` zamknięta (`isAIInPlanOpen()` false) → `none` dla
 *   KAŻDEGO planu, także Pro: flaga jest wyłącznikiem AI całej aplikacji;
 * - inaczej poziom planu z `PLAN_AI_LIMITS` (Basic `cheap`, Pro `full`);
 *   plan spoza rejestru → `none` (deny by default).
 * Flaga czytana przy każdym wywołaniu.
 */
export function aiAccessFor(access: SalonAccess): SalonAIAccess {
  if (access.mode !== "full") return NO_AI;
  if (!isAIInPlanOpen()) return { ...NO_AI, switchedOff: true };
  const tier = planAITier(access.planSlug);
  if (tier === "none") return NO_AI;
  return { tier, planSlug: access.planSlug, switchedOff: false };
}

/** Poziom AI ze stanu dostępu salonu (`aiAccessFor`). */
export function aiTierFor(access: SalonAccess): AITier {
  return aiAccessFor(access).tier;
}

/**
 * Czy stan dostępu daje jakąkolwiek funkcję AI (poziom inny niż `none`).
 * Pole `aiAvailable` w `GET /api/subscriptions/current`; które funkcje — mówi
 * poziom (`aiTierFor`).
 */
export function aiAvailableFor(access: SalonAccess): boolean {
  return aiTierFor(access) !== "none";
}

/**
 * Dostęp salonu do AI (`aiAccessFor`) z jednego odczytu subskrypcji. Nie
 * rzuca — błąd odczytu daje `unavailable`, czyli `none` (bez otwierania AI
 * przy błędzie).
 */
export async function getSalonAIAccess(salonId: string): Promise<SalonAIAccess> {
  return aiAccessFor(await getSalonAccess(salonId));
}

/** Czy salon ma jakąkolwiek funkcję AI (`getSalonAIAccess`, poziom ≠ `none`). */
export async function hasAIAccess(salonId: string): Promise<boolean> {
  return (await getSalonAIAccess(salonId)).tier !== "none";
}

function basicPlan(status: string): CurrentPlan {
  return { slug: "basic", name: "Basic", status };
}

/**
 * Plan salonu (podanego albo z sesji) liczony ze stanu dostępu.
 *
 * Pełny dostęp → plan z wybranego wiersza ze statusem wiersza (`active`,
 * `trialing`, `past_due`, `canceled` przed końcem okresu). Bez pełnego dostępu → `basic` ze
 * statusem stanu dostępu (`trial_expired` dla zakończonego triala, inaczej
 * `none`, `unavailable`, `past_due`, `canceled`, `inactive`). Brak salonu
 * w sesji → `basic` / `none`.
 */
export async function getCurrentPlan(salonId?: string): Promise<CurrentPlan> {
  let resolvedSalonId: string | null;
  try {
    resolvedSalonId = salonId ?? (await getUserSalonId());
  } catch (error) {
    logger.error("Error resolving salon for current subscription plan", { error });
    return basicPlan("unavailable");
  }
  if (!resolvedSalonId) return basicPlan("none");

  const { access, row } = await readSalonAccess(resolvedSalonId);
  if (access.mode === "full" && row) {
    return { slug: row.planSlug as PlanSlug, name: row.planName, status: access.state };
  }
  return basicPlan(access.state === "expired" ? "trial_expired" : access.state);
}

/**
 * Checks if the given salon (or the authenticated user's salon) has a Pro plan.
 * Returns true if the plan is "pro", false otherwise.
 */
export async function isProPlan(salonId?: string): Promise<boolean> {
  const plan = await getCurrentPlan(salonId);
  return plan.slug === "pro";
}
