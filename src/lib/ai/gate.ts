/**
 * Bramka tras AI — jedno miejsce decyzji o dostępie, niezależne od dostawcy
 * modelu (nie importuje żadnego SDK AI).
 *
 * - `requireProPlan()` — sesja + salon + poziom AI `full` (plan Pro). Dla tras,
 *   które czytają tylko bazę (analityka, rekomendacje regułowe) i nie wołają
 *   modelu.
 * - `requireProAI({ feature, op })` — sesja + salon + poziom AI dający funkcję
 *   + limit zapytań na salon + limity zużycia planu. Dla każdej trasy, która
 *   woła model.
 * - `requireAIAccess()` — sesja + salon + dowolny poziom AI (Basic albo Pro),
 *   bez limitów. Tylko dla odczytu własnego zużycia (`GET /api/ai/usage`):
 *   strona zużycia ma działać także po wyczerpaniu limitu.
 *
 * Poziomy AI per plan (`src/lib/ai/plan-ai-limits.ts`): Basic — tylko funkcje
 * z `CHEAP_AI_FEATURES` z limitem wywołań w miesiącu, Pro — pełne AI
 * z budżetem USD. Deny by default: wywołanie bez `feature` albo z funkcją
 * spoza list wymaga planu Pro, więc nowa trasa AI jest tylko dla Pro, dopóki
 * świadomie nie poda taniej funkcji. Poziom liczy `getSalonAIAccess`
 * (`@/lib/subscription`): pełny dostęp wg subskrypcji i otwarta flaga
 * `AI_IN_PLAN` — zamknięta wyłącza AI w każdym planie, także w Pro.
 *
 * Nazwy `requireProPlan` / `requireProAI` są historyczne (AI było kiedyś tylko
 * w Pro). Zostają, bo wołają je dziesiątki tras i testów.
 *
 * Strażnik: `__tests__/api/ai-gate-guard.test.ts`.
 */
import { AI_ACCESS_REQUIRED_MESSAGE } from "@/lib/ai/access-message";
import {
  AI_DISABLED_CODE,
  AI_DISABLED_MESSAGE,
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_PRO_ONLY_MESSAGE,
  tierAllowsFeature,
  type AITier,
} from "@/lib/ai/plan-ai-limits";
import { checkAIBudget, type AIOperation } from "@/lib/ai/usage-limits";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { getUserSalonId } from "@/lib/get-user-salon";
import { aiRateLimit } from "@/lib/rate-limit";
import { getSalonAIAccess } from "@/lib/subscription";

/** Komunikat 403 `PLAN_UPGRADE_REQUIRED`, gdy salon nie ma dostępu do AI. */
export { AI_ACCESS_REQUIRED_MESSAGE };

export type ProAIContext = {
  salonId: string;
};

export type ProAIOptions = {
  /**
   * Operation about to be performed. "image" / "banner" additionally
   * enforce the per-unit monthly cap (AI_MONTHLY_IMAGE_LIMIT).
   * Omit for plain text AI calls.
   */
  op?: AIOperation;
  /**
   * Funkcja AI trasy (jej stała `AI_FEATURE`). Tania funkcja
   * (`CHEAP_AI_FEATURES`) albo bez kosztu (`FREE_AI_FEATURES`) jest dostępna
   * także w Basic; brak albo inna funkcja = tylko Pro.
   */
  feature?: string;
};

/** Salon z dostępem do AI: plan (limity zużycia) i poziom AI. */
export type AIAccessContext = ProAIContext & {
  planSlug: string;
  tier: Exclude<AITier, "none">;
};

function forbidden(error: string, code: string): Response {
  return Response.json({ error, code }, { status: 403 });
}

/**
 * Sesja + salon + dowolny poziom AI (`cheap` albo `full`). Odpowiedzi:
 * - 401/404 — brak sesji / salonu
 * - 403 `AI_DISABLED` — salon ma pełny dostęp, ale AI jest wyłączone flagą
 * - 403 `PLAN_UPGRADE_REQUIRED` — brak dostępu do AI (komunikat o subskrypcji);
 *   kod bez zmian, rozpoznaje go interfejs
 */
async function authorizeAnyTier(): Promise<AIAccessContext | Response> {
  const authResult = await requireAuth();
  if (isAuthError(authResult)) return authResult;

  const salonId = await getUserSalonId();
  if (!salonId) {
    return Response.json({ error: "Salon not found" }, { status: 404 });
  }

  const ai = await getSalonAIAccess(salonId);
  if (ai.tier === "none" || ai.planSlug === null) {
    return ai.switchedOff
      ? forbidden(AI_DISABLED_MESSAGE, AI_DISABLED_CODE)
      : forbidden(AI_ACCESS_REQUIRED_MESSAGE, "PLAN_UPGRADE_REQUIRED");
  }

  return { salonId, planSlug: ai.planSlug, tier: ai.tier };
}

/**
 * `authorizeAnyTier` + poziom AI salonu dający funkcję (`tierAllowsFeature`):
 * funkcja spoza poziomu planu → 403 `PLAN_UPGRADE_REQUIRED` z komunikatem
 * o planie Pro.
 */
async function authorizeAI(feature: string | undefined): Promise<AIAccessContext | Response> {
  const authorized = await authorizeAnyTier();
  if (isProAIError(authorized)) return authorized;
  if (!tierAllowsFeature(authorized.tier, feature)) {
    return forbidden(AI_PRO_ONLY_MESSAGE, "PLAN_UPGRADE_REQUIRED");
  }
  return authorized;
}

/**
 * Auth + salon + dowolny poziom AI (Basic albo Pro), bez limitu zapytań
 * i limitów zużycia. Tylko dla tras, które czytają własne zużycie salonu
 * i nie wołają modelu — strażnik (`ai-gate-guard.test.ts`) trzyma je na
 * poziomie `free`. Odpowiedzi błędów jak w `authorizeAnyTier` (401/404/403).
 */
export async function requireAIAccess(): Promise<AIAccessContext | Response> {
  return authorizeAnyTier();
}

/**
 * Auth + salon + poziom AI `full` (plan Pro). Returns `{ salonId }` on
 * success, or a Response — see `authorizeAI` (401/404/403).
 */
export async function requireProPlan(): Promise<ProAIContext | Response> {
  const result = await authorizeAI(undefined);
  if (isProAIError(result)) return result;
  return { salonId: result.salonId };
}

/**
 * Poziom AI dla funkcji + rate limit + limity zużycia planu, for every route
 * that calls a model. Returns `{ salonId }` on success, or a Response (error):
 * - 401/404 — auth / salon missing
 * - 403 `AI_DISABLED` / `PLAN_UPGRADE_REQUIRED` — see `authorizeAI`
 * - 429 `RATE_LIMITED` (with Retry-After) — too many AI requests per minute
 * - 429 `AI_LIMIT_REACHED` — Basic: miesięczny limit wywołań tanich funkcji
 * - 429 `AI_BUDGET_EXCEEDED` — monthly budget or unit limit exhausted
 * - 503 `AI_UNAVAILABLE` — budget could not be computed (fail-closed)
 *
 * The global daily ceiling for all salons is not here: it lives in the model
 * from `getChatModel()` (model.ts), so it also covers callers without this gate.
 *
 * Backwards compatible: zero-argument call sites keep working — as Pro-only.
 */
export async function requireProAI(
  options: ProAIOptions = {},
): Promise<ProAIContext | Response> {
  const authorized = await authorizeAI(options.feature);
  if (isProAIError(authorized)) return authorized;
  const { salonId, planSlug } = authorized;

  // Rate limit per salon (distributed via Upstash when configured)
  const rate = await aiRateLimit.checkAsync(`salon:${salonId}`);
  if (!rate.success) {
    const retryAfterSec = Math.max(1, Math.ceil(rate.reset / 1000));
    return Response.json(
      {
        error:
          "Zbyt wiele zapytan AI. Prosze odczekac chwile i sprobowac ponownie.",
        code: "RATE_LIMITED",
        retryAfter: retryAfterSec,
      },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSec) },
      },
    );
  }

  // Limity planu: wywołania tanich funkcji (Basic), budżet USD, limit obrazów
  const budgetCheck = await checkAIBudget(salonId, {
    plan: planSlug,
    ...(options.feature === undefined ? {} : { feature: options.feature }),
    ...(options.op === undefined ? {} : { op: options.op }),
  });
  if (budgetCheck.unavailable) {
    // Usage could not be computed: refuse (fail-closed) as "AI unavailable",
    // not as an exhausted budget.
    return Response.json(
      { error: budgetCheck.reason, code: "AI_UNAVAILABLE" },
      { status: 503 },
    );
  }
  if (!budgetCheck.allowed) {
    const error = budgetCheck.reason ?? AI_BUDGET_EXHAUSTED_MESSAGE;
    const code = budgetCheck.code ?? "AI_BUDGET_EXCEEDED";
    const callLimit = budgetCheck.budget?.monthlyCallLimit;
    // Plan z limitem wywołań (Basic): sufit USD nie jest komunikowany
    // salonowi — także w polach danych odpowiedzi, które widać w narzędziach
    // przeglądarki. Zostaje sam licznik wywołań.
    if (callLimit !== undefined) {
      return Response.json(
        { error, code, cheapCalls: budgetCheck.usage.cheapCallCount, cheapLimit: callLimit },
        { status: 429 },
      );
    }
    return Response.json(
      { error, code, usage: budgetCheck.usage, budget: budgetCheck.budget },
      { status: 429 },
    );
  }

  return { salonId };
}

/**
 * Type guard: returns true when a gate returned an error Response.
 */
export function isProAIError(
  result: ProAIContext | Response,
): result is Response {
  return result instanceof Response;
}
