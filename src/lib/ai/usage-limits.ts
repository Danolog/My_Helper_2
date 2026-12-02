/**
 * Hard AI cost limits per salon (monthly budget + per-type unit limits).
 *
 * Cost accounting mirrors GET /api/ai/usage: every tracked AI call is a row
 * in `aiGeneratedMedia`, and the estimated cost is `count * COST_MAP[type:provider]`.
 * The budget window is the current calendar month (from the 1st, północ salonu —
 * Europe/Warsaw, see `checkAIBudget`).
 *
 * Limity planu (`PLAN_AI_LIMITS` w `plan-ai-limits.ts`), gdy wołający poda plan:
 * - Basic: limit wywołań tanich funkcji (`CHEAP_AI_FEATURES`) — liczba wierszy
 *   miesiąca z `prompt` z tej listy — i sufit USD jako bezpiecznik;
 * - Pro: budżet USD planu.
 *
 * Env vars (with safe defaults):
 * - AI_MONTHLY_BUDGET_USD   — z planem: sufit awaryjny, limit = min(plan, zmienna);
 *                             bez zmiennej działa limit planu. Bez planu (wołający
 *                             sprzed poziomów AI): budżet miesiąca, domyślnie 20
 * - AI_MONTHLY_IMAGE_LIMIT  — hard cap on generated images+banners/month (default 100)
 */

import { eq, and, gte, count } from "drizzle-orm";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_LIMIT_REACHED_CODE,
  AI_MONTHLY_LIMIT_REACHED_MESSAGE,
  aiCallLimitReachedMessage,
  isCheapAIFeature,
  isFreeAIFeature,
  planAILimitsFor,
  type PlanAILimits,
} from "@/lib/ai/plan-ai-limits";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { aiGeneratedMedia } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { salonMonthStart } from "@/lib/salon-clock";

// ────────────────────────────────────────────────────────────
// Cost-per-use map keyed by "type:provider"
// (single source of truth — also used by GET /api/ai/usage)
// ────────────────────────────────────────────────────────────

export const COST_MAP: Record<string, number> = {
  // Media generation costs
  "image:google_imagen": 0.01, // Social graphics (Imagen)
  "image:sharp": 0, // Photo enhancement — server-side, no API cost
  "banner:google_imagen": 0.01, // Banner generation
  "banner:sharp": 0, // Server-side banner compositing
  // Tylko dane historyczne: wideo (Veo) usunięte w B4, nowych wywołań nie ma
  // (strażnik G6, removed-features.test.ts). Wpis zostaje dla wierszy historycznych
  // (`ai_generated_media.type = 'video'`): bez niego budżet bieżącego miesiąca
  // i raport GET /api/ai/usage liczyłyby je po DEFAULT_COST_PER_USE.
  "video:google_veo": 0.15,
  // Text AI: Gemini 3.8 Flash na Vertex AI (`eu`). Szacunek celowo zawyżony,
  // rozbity na stawki i założone tokeny w `CHAT_CALL_ESTIMATE` niżej:
  // 0,0297 USD w górę do pełnego centa.
  [`text:${CHAT_PROVIDER_ID}`]: 0.03,
  // Tylko dane historyczne: wiersze dawnego dostawcy tekstu (Claude Sonnet).
  // Dostawcy już nie ma, nowych wierszy nie ma (trackAIUsage go odrzuca), ale
  // stare nadal liczą się do budżetu miesiąca i raportu GET /api/ai/usage.
  "text:openrouter": 0.002,
};

/**
 * Skąd się bierze koszt tekstu w `COST_MAP` (test pilnuje, że wpis pokrywa
 * szacunek i nie przekracza go o więcej niż cent).
 *
 * Stawki: cennik Vertex AI (cloud.google.com/vertex-ai/generative-ai/pricing),
 * odczyt 2026-11-30 z fragmentów wyników wyszukiwania, niepotwierdzony na
 * pełnej stronie cennika. Gemini 3.8 Flash: do 2026-12-31 cena wprowadzająca
 * 0,75 / 3,75 USD za 1M tokenów wejścia / wyjścia, od 2027-01-01 standard
 * 1,50 / 7,50 USD. Bierzemy wyższą, standardową, z dopłatą ~10% za lokalizację
 * regionalną (`eu`, nie `global`): 1,65 / 8,25 USD. Dopłata ~10% to ZAŁOŻENIE:
 * niepotwierdzone w cenniku (kierunek bezpieczny, zawyża szacunek; bez niej
 * 1,50 / 7,50 daje 0,027 USD). Tokeny myślenia liczą się jako wyjście.
 *
 * Tokeny na wywołanie: wejście ~8000 (prompt systemowy czatu z danymi salonu
 * i kilka wiadomości rozmowy; krótsze zapytania innych funkcji AI liczą się
 * tą samą stawką, więc dla nich szacunek jest wyraźnie za wysoki). Wyjście:
 * pełne `maxOutputTokens` czatu, 2000, razem z myśleniem (założenie do
 * potwierdzenia pomiarem na żywo: gdyby myślenie liczyło się poza tym limitem,
 * wyjście byłoby większe).
 * Wejście 8000 × 1,65e-6 = 0,0132 USD, wyjście 2000 × 8,25e-6 = 0,0165 USD.
 *
 * Najgorszy przypadek czatu jest droższy: limit 60 000 znaków rozmowy to około
 * 20 000 tokenów wejścia ponad prompt systemowy, czyli ~28 000 tokenów wejścia
 * razem z bazowymi 8000: 28 000 × 1,65e-6 + 0,0165 = ~0,06 USD za wywołanie.
 * Do korekty po pomiarze tokenów na żywo, przed otwarciem AI dla salonów.
 */
export const CHAT_CALL_ESTIMATE = {
  inputUSDPerMillionTokens: 1.65,
  outputUSDPerMillionTokens: 8.25,
  inputTokens: 8000,
  outputTokens: 2000,
} as const;

/** Fallback cost when the type:provider combination is not in the map. */
export const DEFAULT_COST_PER_USE = 0.002;

/**
 * Text for the fail-closed refusal. Same wording as `AI_ERROR_MESSAGES.AI_UNAVAILABLE`
 * in model.ts (kept here so this module does not load the AI SDK; equality is
 * checked in `__tests__/lib/ai-usage-limits.test.ts`).
 */
const BUDGET_UNAVAILABLE_MESSAGE =
  "Asystent AI jest chwilowo niedostępny. Spróbuj ponownie później.";

// ────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────

/** Operation type for per-type unit limits. */
export type AIOperation = "text" | "image" | "banner";

export type AIBudgetUsage = {
  /** Estimated total cost in USD for the current calendar month */
  totalCostUSD: number;
  /** Number of generated images + banners this month (API-cost-bearing only) */
  imageCount: number;
  /** Wywołania tanich funkcji (`CHEAP_AI_FEATURES`) w tym miesiącu — licznik Basic. */
  cheapCallCount: number;
};

export type AIBudgetLimits = {
  monthlyBudgetUSD: number;
  monthlyImageLimit: number;
  /** Limit wywołań tanich funkcji — tylko plan z poziomem `cheap` (Basic). */
  monthlyCallLimit?: number;
};

/** Zakres sprawdzenia: plan salonu, funkcja i rodzaj operacji. */
export type AIBudgetOptions = {
  /**
   * Plan salonu (slug). Podany → limity z `PLAN_AI_LIMITS`, plan spoza rejestru
   * → odmowa (fail-closed). Pominięty → tylko budżet z env (wołający sprzed
   * poziomów AI).
   */
  plan?: string;
  /** Funkcja AI (`AI_FEATURE` trasy) — tania liczy się do limitu wywołań Basic. */
  feature?: string;
  op?: AIOperation;
};

export type AIBudgetCheck = {
  allowed: boolean;
  /**
   * `AI_LIMIT_REACHED`, gdy odmowa wynika z limitu planu z limitem wywołań
   * (Basic: limit wywołań albo sufit USD); brak przy budżecie USD planu bez
   * limitu wywołań i przy limicie obrazów (bramka: `AI_BUDGET_EXCEEDED`).
   */
  code?: typeof AI_LIMIT_REACHED_CODE;
  /** Human-readable (PL) reason when not allowed */
  reason?: string;
  /**
   * `true` when usage could not be computed (DB error, empty salonId): the
   * check refuses, and the gate answers 503 `AI_UNAVAILABLE` instead of 429.
   */
  unavailable?: true;
  usage: AIBudgetUsage;
  budget: AIBudgetLimits;
};

// ────────────────────────────────────────────────────────────
// Env-configured limits (read at call time so tests can override)
// ────────────────────────────────────────────────────────────

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Current AI budget limits (env-configurable with defaults), bez planu. */
export function getAIBudgetLimits(): AIBudgetLimits {
  return {
    monthlyBudgetUSD: envNumber("AI_MONTHLY_BUDGET_USD", 20),
    monthlyImageLimit: envNumber("AI_MONTHLY_IMAGE_LIMIT", 100),
  };
}

/**
 * Limity dla planu: budżet planu obniżony przez `AI_MONTHLY_BUDGET_USD`, gdy
 * zmienna jest ustawiona i poprawna (sufit awaryjny); limit wywołań tylko dla
 * poziomu `cheap`.
 */
export function getPlanAIBudgetLimits(planLimits: PlanAILimits): AIBudgetLimits {
  const envCeiling = envNumber("AI_MONTHLY_BUDGET_USD", Number.POSITIVE_INFINITY);
  const limits: AIBudgetLimits = {
    monthlyBudgetUSD: Math.min(planLimits.monthlyBudgetUSD, envCeiling),
    monthlyImageLimit: envNumber("AI_MONTHLY_IMAGE_LIMIT", 100),
  };
  if (planLimits.tier === "cheap") limits.monthlyCallLimit = planLimits.monthlyCalls;
  return limits;
}

// ────────────────────────────────────────────────────────────
// Monthly usage
// ────────────────────────────────────────────────────────────

/**
 * Zużycie AI salonu w bieżącym miesiącu kalendarzowym (od północy salonu
 * 1. dnia — Europe/Warsaw): koszt USD z `COST_MAP`, liczba obrazów z kosztem
 * API i liczba wywołań tanich funkcji (licznik Basic). Ten sam odczyt liczy
 * limit w `checkAIBudget` i pokazuje stan w `GET /api/ai/usage`.
 *
 * Rzuca przy błędzie bazy albo pustym salonId — wołający decyduje o odmowie.
 */
export async function getMonthlyAIUsage(salonId: string): Promise<AIBudgetUsage> {
  // Start of the current calendar month — północ salonu 1. dnia miesiąca
  // (proces działa w UTC, a miesiąc limitu to miesiąc w kalendarzu salonu).
  const monthStart = salonMonthStart(new Date());

  const stats = await forSalon(salonId).raw((tx) =>
    tx
      .select({
        type: aiGeneratedMedia.type,
        provider: aiGeneratedMedia.provider,
        // Nazwa funkcji z `trackAIUsage` — licznik tanich wywołań Basic.
        prompt: aiGeneratedMedia.prompt,
        count: count(),
      })
      .from(aiGeneratedMedia)
      .where(
        and(
          eq(aiGeneratedMedia.salonId, salonId),
          gte(aiGeneratedMedia.createdAt, monthStart),
        ),
      )
      .groupBy(aiGeneratedMedia.type, aiGeneratedMedia.provider, aiGeneratedMedia.prompt),
  );

  let totalCostUSD = 0;
  let imageCount = 0;
  let cheapCallCount = 0;

  for (const stat of stats) {
    if (isCheapAIFeature(stat.prompt)) cheapCallCount += stat.count;

    const costPerUse =
      COST_MAP[`${stat.type}:${stat.provider}`] ?? DEFAULT_COST_PER_USE;
    totalCostUSD += stat.count * costPerUse;

    if (
      (stat.type === "image" || stat.type === "banner") &&
      stat.provider !== "sharp" // sharp is server-side, no API cost
    ) {
      imageCount += stat.count;
    }
  }

  return {
    totalCostUSD: Math.round(totalCostUSD * 100) / 100,
    imageCount,
    cheapCallCount,
  };
}

// ────────────────────────────────────────────────────────────
// Limit rules (shared by checkAIBudget and GET /api/ai/usage)
// ────────────────────────────────────────────────────────────

/** Plan z limitem wywołań (Basic) wykorzystał limit wywołań tanich funkcji. */
export function isCallLimitReached(usage: AIBudgetUsage, budget: AIBudgetLimits): boolean {
  return budget.monthlyCallLimit !== undefined && usage.cheapCallCount >= budget.monthlyCallLimit;
}

/** Zużycie miesiąca osiągnęło budżet USD planu (Basic: sufit, Pro: budżet). */
export function isBudgetReached(usage: AIBudgetUsage, budget: AIBudgetLimits): boolean {
  return usage.totalCostUSD >= budget.monthlyBudgetUSD;
}

/**
 * Czy kolejne wywołanie funkcji z kosztem modelu dostanie 429 z powodu limitu
 * miesiąca: limit wywołań (Basic) albo budżet USD. Ta sama reguła co
 * `checkAIBudget` dla funkcji liczonej do limitu; strona zużycia pokazuje
 * z niej stan „limit wykorzystany” także wtedy, gdy Basic trafi na sufit USD
 * przed setnym wywołaniem. Limit obrazów nie wchodzi (dotyczy tylko obrazów).
 */
export function isMonthlyAILimitReached(usage: AIBudgetUsage, budget: AIBudgetLimits): boolean {
  return isCallLimitReached(usage, budget) || isBudgetReached(usage, budget);
}

// ────────────────────────────────────────────────────────────
// Budget check
// ────────────────────────────────────────────────────────────

/**
 * Check whether the salon is within its monthly AI budget and unit limits.
 *
 * @param salonId     - Salon to check
 * @param opOrOptions - Operacja (`"image"` / `"banner"` additionally enforce the
 *                      per-unit monthly cap) albo `AIBudgetOptions` z planem
 *                      i funkcją. Bramka (`requireProAI`) zawsze podaje plan.
 *
 * Limit wywołań Basic dotyczy tylko funkcji z `CHEAP_AI_FEATURES`; wywołanie
 * liczy się, gdy zostało zapisane. Zapis robi `withCountedModelCall`
 * (counted-model-call.ts) po każdej odpowiedzi modelu, także bezużytecznej
 * (filtr, ucięcie, pusta, zły JSON); bez zapisu zostają tylko błędy, przy
 * których model nie odpowiedział (`isNoModelResponseError`). Równoległe wywołania mogą przekroczyć limit najwyżej o tyle, ile
 * przepuści limit zapytań na minutę w bramce (`aiRateLimit`, dziś ~30/min).
 *
 * Fail-closed: on a DB error (or an empty salonId) the check returns
 * `allowed: false, unavailable: true` (with a warning logged). Usage that
 * cannot be counted must not turn into unlimited spend.
 */
export async function checkAIBudget(
  salonId: string,
  opOrOptions: AIOperation | AIBudgetOptions = {},
): Promise<AIBudgetCheck> {
  const options: AIBudgetOptions =
    typeof opOrOptions === "string" ? { op: opOrOptions } : opOrOptions;
  const { op } = options;
  const planLimits = options.plan === undefined ? undefined : planAILimitsFor(options.plan);
  const budget = planLimits ? getPlanAIBudgetLimits(planLimits) : getAIBudgetLimits();

  let usage: AIBudgetUsage = { totalCostUSD: 0, imageCount: 0, cheapCallCount: 0 };

  if (planLimits === null) {
    // Plan podany, ale spoza rejestru: bez limitów nie ma czego pilnować,
    // więc odmowa (fail-closed), jak przy błędzie odczytu.
    logger.warn("[AI Budget] Unknown plan — failing closed", { salonId });
    return { allowed: false, unavailable: true, reason: BUDGET_UNAVAILABLE_MESSAGE, usage, budget };
  }

  // `forSalon` (w `getMonthlyAIUsage`) w `try`: pusty salonId rzuca
  // synchronicznie i ma dać tę samą odmowę co błąd bazy, a nie wyjątek
  // u wołającego.
  try {
    usage = await getMonthlyAIUsage(salonId);
  } catch (error) {
    // Alert w Cloud Logging filtruje po podciągu
    // "[AI Budget] Failed to compute usage" — ten początek zostaje bez zmian.
    // Sama nazwa i kod błędu: komunikat błędu zapytania niesie jego tekst
    // i parametry.
    const { errorName, errorCode } = toErrorIdentity(error);
    logger.warn("[AI Budget] Failed to compute usage — failing closed", {
      errorName,
      code: errorCode,
      salonId,
    });
    return {
      allowed: false,
      unavailable: true,
      reason: BUDGET_UNAVAILABLE_MESSAGE,
      usage,
      budget,
    };
  }

  // Limit wywołań planu (Basic) — tylko dla tanich funkcji; funkcje bez
  // kosztu (`FREE_AI_FEATURES`) się nie liczą i nie są nim blokowane.
  if (
    budget.monthlyCallLimit !== undefined &&
    isCheapAIFeature(options.feature) &&
    isCallLimitReached(usage, budget)
  ) {
    return {
      allowed: false,
      code: AI_LIMIT_REACHED_CODE,
      reason: aiCallLimitReachedMessage(budget.monthlyCallLimit),
      usage,
      budget,
    };
  }

  // Total monthly budget (applies to every AI operation with a model cost).
  // Funkcja bez kosztu (`FREE_AI_FEATURES`) nie wydaje budżetu, więc go nie
  // sprawdza — inaczej Basic po 100 wywołaniach (= sufit 3 USD) traciłby też
  // poprawianie zdjęć.
  if (!isFreeAIFeature(options.feature) && isBudgetReached(usage, budget)) {
    // Plan z limitem wywołań (Basic): sufit USD nie jest komunikowany salonowi,
    // odmowa wygląda jak wykorzystany limit miesięczny.
    if (budget.monthlyCallLimit !== undefined) {
      return {
        allowed: false,
        code: AI_LIMIT_REACHED_CODE,
        reason: AI_MONTHLY_LIMIT_REACHED_MESSAGE,
        usage,
        budget,
      };
    }
    // Plan bez limitu wywołań (Pro): komunikat bez kwoty — salon płaci
    // w złotych, a kwoty USD są w GET /api/ai/usage.
    return {
      allowed: false,
      reason: AI_BUDGET_EXHAUSTED_MESSAGE,
      usage,
      budget,
    };
  }

  // Per-type unit limits
  if (
    (op === "image" || op === "banner") &&
    usage.imageCount >= budget.monthlyImageLimit
  ) {
    return {
      allowed: false,
      reason: `Miesieczny limit generowanych obrazow zostal osiagniety (${usage.imageCount} / ${budget.monthlyImageLimit}). Limit odnowi sie na poczatku nastepnego miesiaca.`,
      usage,
      budget,
    };
  }

  return { allowed: true, usage, budget };
}
