/**
 * Bramka tras AI — jedno miejsce decyzji o dostępie, niezależne od dostawcy
 * modelu (nie importuje żadnego SDK AI).
 *
 * - `requireProPlan()` — sesja + salon + dostęp do AI wg subskrypcji
 *   (`hasAIAccess` z `@/lib/subscription`). Dla tras, które czytają tylko
 *   bazę (analityka, rekomendacje regułowe) i nie wołają modelu.
 * - `requireProAI()` — `requireProPlan()` + limit zapytań na salon + budżet
 *   AI. Dla każdej trasy, która woła model.
 *
 * Nazwy `requireProPlan` / `requireProAI` są historyczne: AI było kiedyś tylko
 * w planie Pro. Dziś dostęp daje plan Pro, a przy AI w cenie planu
 * (`isAIInPlanOpen()`) także każdy salon, który ma pełny dostęp wg
 * `resolveSalonAccess` (okres próbny, opłacona subskrypcja, okres łaski po
 * nieudanej płatności, do końca okresu po anulowaniu). Nazwy zostają, bo
 * wołają je dziesiątki tras i testów.
 *
 * Strażnik: `__tests__/api/ai-gate-guard.test.ts`.
 */
import { checkAIBudget, type AIOperation } from "@/lib/ai/usage-limits";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { getUserSalonId } from "@/lib/get-user-salon";
import { aiRateLimit } from "@/lib/rate-limit";
import { hasAIAccess } from "@/lib/subscription";

/** Komunikat 403 `PLAN_UPGRADE_REQUIRED`, gdy salon nie ma dostępu do AI. */
export const AI_ACCESS_REQUIRED_MESSAGE =
  "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.";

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
};

/**
 * Auth + salon + dostęp do AI (`hasAIAccess`). Returns `{ salonId }` on
 * success, or a Response:
 * - 401/404 — auth / salon missing
 * - 403 `PLAN_UPGRADE_REQUIRED` — salon has no AI access (kod bez zmian:
 *   rozpoznaje go interfejs)
 */
export async function requireProPlan(): Promise<ProAIContext | Response> {
  const authResult = await requireAuth();
  if (isAuthError(authResult)) return authResult;

  const salonId = await getUserSalonId();
  if (!salonId) {
    return Response.json({ error: "Salon not found" }, { status: 404 });
  }

  if (!(await hasAIAccess(salonId))) {
    return Response.json(
      {
        error: AI_ACCESS_REQUIRED_MESSAGE,
        code: "PLAN_UPGRADE_REQUIRED",
      },
      { status: 403 },
    );
  }

  return { salonId };
}

/**
 * `requireProPlan()` + rate limit + AI budget, for every route that calls
 * a model. Returns `{ salonId }` on success, or a Response (error):
 * - 401/404 — auth / salon missing
 * - 403 `PLAN_UPGRADE_REQUIRED` — salon has no AI access
 * - 429 `RATE_LIMITED` (with Retry-After) — too many AI requests per minute
 * - 429 `AI_BUDGET_EXCEEDED` — monthly budget or unit limit exhausted
 * - 503 `AI_UNAVAILABLE` — budget could not be computed (fail-closed)
 *
 * The global daily ceiling for all salons is not here: it lives in the model
 * from `getChatModel()` (model.ts), so it also covers callers without this gate.
 *
 * Backwards compatible: existing zero-argument call sites keep working.
 */
export async function requireProAI(
  options: ProAIOptions = {},
): Promise<ProAIContext | Response> {
  const plan = await requireProPlan();
  if (isProAIError(plan)) return plan;
  const { salonId } = plan;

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

  // Hard monthly budget + per-type unit limits
  const budgetCheck = await checkAIBudget(salonId, options.op);
  if (budgetCheck.unavailable) {
    // Usage could not be computed: refuse (fail-closed) as "AI unavailable",
    // not as an exhausted budget.
    return Response.json(
      { error: budgetCheck.reason, code: "AI_UNAVAILABLE" },
      { status: 503 },
    );
  }
  if (!budgetCheck.allowed) {
    return Response.json(
      {
        error:
          budgetCheck.reason ??
          "Miesieczny budzet AI zostal wyczerpany. Limit odnowi sie na poczatku nastepnego miesiaca.",
        code: "AI_BUDGET_EXCEEDED",
        usage: budgetCheck.usage,
        budget: budgetCheck.budget,
      },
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
