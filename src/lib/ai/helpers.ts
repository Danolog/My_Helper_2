import { and, eq, sql } from "drizzle-orm";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { aiGeneratedMedia, salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

// Model czatu: wyłącznie `getChatModel()` z `@/lib/ai/model`. Ten moduł nie
// tworzy klienta żadnego dostawcy (strażnik: removed-features.test.ts).

// ────────────────────────────────────────────────────────────
// Industry labels — shared across all AI endpoints
// ────────────────────────────────────────────────────────────

export const INDUSTRY_LABELS: Record<string, string> = {
  hair_salon: "salon fryzjerski",
  beauty_salon: "salon kosmetyczny",
  medical: "gabinet medyczny / klinika",
  barber: "barber shop",
  spa: "salon SPA / wellness",
  nail_salon: "salon paznokci / manicure",
};

// ────────────────────────────────────────────────────────────
// Bramka planu i AI — niezależna od dostawcy, w @/lib/ai/gate.
// Re-eksport zachowuje dotychczasowe importy z tego modułu.
// ────────────────────────────────────────────────────────────

export {
  isProAIError,
  requireProAI,
  requireProPlan,
  type ProAIContext,
  type ProAIOptions,
} from "@/lib/ai/gate";

// ────────────────────────────────────────────────────────────
// Salon context gathering
// ────────────────────────────────────────────────────────────

export type SalonContext = {
  salonName: string;
  industryType: string | null;
  industryLabel: string;
};

/**
 * Fetch basic salon info (name + industry type) for AI prompts.
 * Odczyt przez `forSalon` (kontekst RLS salonu); `forSalon` rzuca synchronicznie
 * przy pustym salonId, dlatego wywołanie jest w `try` — wtedy wartości domyślne.
 */
export async function getSalonContext(salonId: string): Promise<SalonContext> {
  try {
    const salonInfo = await forSalon(salonId).raw((tx) =>
      tx
        .select({ name: salons.name, industryType: salons.industryType })
        .from(salons)
        .where(eq(salons.id, salonId))
        .then((r) => r[0]),
    );

    const industryType = salonInfo?.industryType ?? null;
    const industryLabel =
      industryType && INDUSTRY_LABELS[industryType]
        ? INDUSTRY_LABELS[industryType]
        : "salon uslugowy";

    return {
      salonName: salonInfo?.name ?? "Salon",
      industryType,
      industryLabel,
    };
  } catch (error) {
    logger.error("[AI] Error fetching salon context", { error });
    return {
      salonName: "Salon",
      industryType: null,
      industryLabel: "salon uslugowy",
    };
  }
}

// ────────────────────────────────────────────────────────────
// JSON parse helper for AI endpoints
// ────────────────────────────────────────────────────────────

/**
 * Safely parse JSON from a Request. Returns the parsed body or an error Response.
 */
export async function parseJSON(
  req: Request,
): Promise<unknown | Response> {
  try {
    return await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
}

/**
 * Type guard for parseJSON error response.
 */
export function isParseError(result: unknown): result is Response {
  return result instanceof Response;
}

// ────────────────────────────────────────────────────────────
// AI usage tracking
// ────────────────────────────────────────────────────────────

/**
 * Typy i dostawcy, pod którymi wolno ZAPISAĆ nowe użycie AI. Celowo bez
 * `"video"` / `"google_veo"` (wideo usunięte w B4) i bez dawnego dostawcy
 * tekstu (usunięty): ich wiersze historyczne tylko się odczytuje i nadal
 * liczą się do budżetu (`COST_MAP` w usage-limits.ts zostaje kluczem `string`).
 * Dostawca tekstu to `CHAT_PROVIDER_ID` z provider-id.ts, ten sam co w kluczu kosztu.
 * Zawężenie typu łapie wartości sklejane ze stringów i ze stałych
 * (recenzja z audytu bezpieczeństwa #114, V1/V2) — tego nie zobaczy skaner tekstu G6.
 * Rzutowania (`as any`, `as never`, `// @ts-ignore`) i pliki JS omijają typ,
 * dlatego `trackAIUsage` sprawdza te same listy także w czasie wykonania
 * (recenzja z audytu bezpieczeństwa #117, T1–T3, J2).
 */
export const TRACKED_AI_USAGE_TYPES = ["text", "image", "banner"] as const;
export const TRACKED_AI_USAGE_PROVIDERS = [
  CHAT_PROVIDER_ID,
  "google_imagen",
  "sharp",
] as const;
export type TrackedAIUsageType = (typeof TRACKED_AI_USAGE_TYPES)[number];
export type TrackedAIUsageProvider = (typeof TRACKED_AI_USAGE_PROVIDERS)[number];

/**
 * Track an AI text generation call for cost monitoring.
 * Non-blocking — database errors are logged but never propagated to the caller.
 * A `type`/`provider` outside the allowlists above is a programming error:
 * nothing is written, one `logger.error` is emitted and the promise still
 * resolves. Most callers use `void trackAIUsage(...)` (czat trzyma obietnicę
 * id do `recordAIUsageTokens`), so a rejection would be unhandled — Node ends the process on those by default, and we do not rely
 * on the Next.js handler to catch it (decyzja produktowa, #117).
 *
 * Zwraca id zapisanego wiersza (do późniejszego dopisania tokenów przez
 * `recordAIUsageTokens`) albo `undefined`, gdy nic nie zapisano. Id powstaje
 * po stronie aplikacji, więc wołający zna je bez `RETURNING`.
 *
 * @param salonId  - Salon that initiated the AI call
 * @param feature  - Feature identifier for grouping (e.g. "auto_summary", "search")
 * @param metadata - Optional extra context stored in the JSONB metadata column
 */
export async function trackAIUsage(
  salonId: string,
  feature: string,
  metadata?: Record<string, unknown>,
  options?: { type?: TrackedAIUsageType; provider?: TrackedAIUsageProvider },
): Promise<string | undefined> {
  const type: unknown = options?.type ?? "text";
  const provider: unknown = options?.provider ?? CHAT_PROVIDER_ID;
  if (
    !(TRACKED_AI_USAGE_TYPES as readonly unknown[]).includes(type) ||
    !(TRACKED_AI_USAGE_PROVIDERS as readonly unknown[]).includes(provider)
  ) {
    // Tylko odrzucone wartości i salon — bez feature/metadata (treść żądania).
    logger.error("[AI] Rejected usage record outside the allowlist", {
      salonId,
      type: String(type).slice(0, 64),
      provider: String(provider).slice(0, 64),
    });
    return undefined;
  }
  // `forSalon` w `try`: pusty salonId rzuca synchronicznie, a ta funkcja nigdy
  // nie rzuca (większość wołających używa `void trackAIUsage(...)`, czat trzyma
  // obietnicę id bez `catch`).
  try {
    const id = crypto.randomUUID();
    await forSalon(salonId).raw((tx) =>
      tx.insert(aiGeneratedMedia).values({
        id,
        salonId,
        type: type as TrackedAIUsageType,
        provider: provider as TrackedAIUsageProvider,
        prompt: feature,
        status: "completed",
        metadata: { feature, ...metadata },
      }),
    );
    return id;
  } catch (error) {
    // Bez obiektu błędu: błąd zapytania może nieść jego parametry (metadata).
    const { errorName, errorCode } = toErrorIdentity(error);
    logger.warn("[AI] Failed to track usage", { feature, errorName, code: errorCode });
    return undefined;
  }
}

/** Tokeny jednego wywołania modelu (pola `LanguageModelUsage` z AI SDK). */
export type AIUsageTokens = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  totalTokens?: number | undefined;
};

const USAGE_TOKEN_KEYS = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "totalTokens",
] as const;

/**
 * Tylko znane pola z nieujemną liczbą całkowitą. Typ nie chroni przed
 * `NaN` ani przed dodatkowymi polami z SDK, a do bazy idą wyłącznie liczby.
 */
function pickUsageTokens(usage: AIUsageTokens | undefined): AIUsageTokens | null {
  if (!usage || typeof usage !== "object") return null;
  const picked: AIUsageTokens = {};
  for (const key of USAGE_TOKEN_KEYS) {
    const value: unknown = usage[key];
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
      picked[key] = value;
    }
  }
  return Object.keys(picked).length > 0 ? picked : null;
}

/**
 * Dopisuje rzeczywiste zużycie tokenów do `metadata.usage` wiersza z
 * `trackAIUsage` (tokeny znane dopiero po zakończeniu strumienia). Służy
 * kalibracji szacunku kosztu; budżet nadal liczy stały koszt z `COST_MAP`.
 *
 * Nigdy nie rzuca: błąd zapisu nie może zepsuć odpowiedzi czatu. W logu tylko
 * id wiersza i nazwa/kod błędu — bez obiektu błędu, który mógłby nieść
 * parametry zapytania. Brak liczb w `usage` → nic nie zapisuje.
 * UPDATE ma warunek salonu obok id wiersza (filtr aplikacyjny obok RLS).
 */
export async function recordAIUsageTokens(
  salonId: string,
  usageId: string,
  usage: AIUsageTokens | undefined,
): Promise<void> {
  const tokens = pickUsageTokens(usage);
  if (!tokens || !usageId) return;
  try {
    // `||` na JSONB dokłada klucz `usage` i zostawia resztę metadata.
    const patch = JSON.stringify({ usage: tokens });
    await forSalon(salonId).raw((tx) =>
      tx
        .update(aiGeneratedMedia)
        .set({
          metadata: sql`coalesce(${aiGeneratedMedia.metadata}, '{}'::jsonb) || ${patch}::jsonb`,
        })
        .where(
          and(
            eq(aiGeneratedMedia.id, usageId),
            eq(aiGeneratedMedia.salonId, salonId),
          ),
        ),
    );
  } catch (error) {
    const { errorName, errorCode } = toErrorIdentity(error);
    logger.warn("[AI] Failed to record usage tokens", {
      usageId,
      errorName,
      code: errorCode,
    });
  }
}
