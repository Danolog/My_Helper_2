import { NextResponse } from "next/server";
import { generateText } from "ai";
import {
  aiErrorResponse,
  assertUsableFinish,
  getChatModel,
  type ChatModel,
} from "@/lib/ai/model";
import { isFreeToolAIOn, isFreeToolsOn } from "@/lib/features";
import {
  checkFreeToolAILimit,
  freeToolAILimitResponse,
  type FreeToolAILimitResult,
} from "@/lib/free-tools/ai-limit";
import {
  buildProfileDescriptionPrompt,
  isHoneypotFilled,
  parseProfileDescriptionOutput,
  PROFILE_DESCRIPTION_MAX_BODY_BYTES,
  PROFILE_DESCRIPTION_MAX_OUTPUT_TOKENS,
  PROFILE_DESCRIPTION_SYSTEM_PROMPT,
  profileDescriptionRequestSchema,
  readBodyWithLimit,
} from "@/lib/free-tools/profile-description";
import { logger } from "@/lib/logger";

/**
 * Opis profilu z AI bez konta (darmowe narzędzie `/narzedzia/opis-profilu`).
 *
 * Pierwsza trasa z modelem bez salonu: poza `/api/ai/`, bez `requireProAI`
 * i bez zapisu zużycia w bazie (`ai_generated_media.salon_id` jest NOT NULL).
 * Koszt pilnują liczniki Upstash z `ai-limit.ts` (3 na adres, 100 na dobę,
 * fail-closed) i globalny sufit w `getChatModel()`. Strażnik
 * `__tests__/api/ai-gate-guard.test.ts` (lista `ANONYMOUS_FREE_TOOL_ROUTES`)
 * pilnuje kolejności: flaga → walidacja → limity → model.
 *
 * Każda odmowa zapada przed wywołaniem modelu. W logu tylko wynik, bez
 * adresu IP i bez treści (ani wpisanej, ani wygenerowanej).
 */

/** Nazwa funkcji w logu (ta sama co w logu odmów limitu). */
const FEATURE = "free_profile_description";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Wynik wywołania w logu: bez treści, tylko kod. */
type CallOutcome = "ok" | "unusable" | "model_error";

function logCall(outcome: CallOutcome): void {
  logger.info("[AI FreeTool] call", { feature: FEATURE, outcome });
}

function jsonError(status: number, code: string, error: string): NextResponse {
  return NextResponse.json({ success: false, code, error }, { status, headers: NO_STORE });
}

const INVALID_REQUEST_MESSAGE = "Sprawdź pola formularza: specjalność jest wymagana, a teksty nie mogą być za długie.";

export async function POST(request: Request) {
  // 1. Flaga: bez obu flag trasa nie istnieje (jak strona narzędzia).
  if (!isFreeToolsOn() || !isFreeToolAIOn()) {
    return jsonError(404, "NOT_FOUND", "Nie znaleziono.");
  }

  // 2. Walidacja przed licznikami: rozmiar ciała, JSON, pola, pułapka.
  const raw = await readBody(request);
  if (raw === null) return jsonError(400, "INVALID_REQUEST", INVALID_REQUEST_MESSAGE);

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonError(400, "INVALID_REQUEST", INVALID_REQUEST_MESSAGE);
  }
  const parsed = profileDescriptionRequestSchema.safeParse(body);
  // Pułapka: ta sama odmowa co przy złych danych, bez logu i bez liczników.
  if (!parsed.success || isHoneypotFilled(parsed.data)) {
    return jsonError(400, "INVALID_REQUEST", INVALID_REQUEST_MESSAGE);
  }

  // 3. Limity: raz na zapytanie. Błąd inny niż odmowa → 500 bez modelu.
  let limit: FreeToolAILimitResult;
  try {
    limit = await checkFreeToolAILimit(request);
  } catch (error) {
    logger.error("[AI FreeTool] limit check failed", {
      feature: FEATURE,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return jsonError(500, "INTERNAL_ERROR", "Coś poszło nie tak. Spróbuj ponownie za chwilę.");
  }
  if (!limit.allowed) return freeToolAILimitResponse(limit);

  // 4. Model (globalny sufit dzienny w middleware getChatModel()).
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: FEATURE });
  }

  let text: string;
  try {
    const result = await generateText({
      model,
      system: PROFILE_DESCRIPTION_SYSTEM_PROMPT,
      prompt: buildProfileDescriptionPrompt(parsed.data),
      maxOutputTokens: PROFILE_DESCRIPTION_MAX_OUTPUT_TOKENS,
      // Bez ponowień SDK: każda próba liczy się do globalnego sufitu, a osoba
      // anonimowa i tak może kliknąć ponownie (zużywając własny limit).
      maxRetries: 0,
    });
    assertUsableFinish(result.finishReason, { expectJson: true });
    text = result.text;
  } catch (error) {
    logCall("model_error");
    return aiErrorResponse(error, { feature: FEATURE });
  }

  const versions = parseProfileDescriptionOutput(text);
  if (!versions) {
    logCall("unusable");
    return jsonError(500, "AI_INVALID_RESPONSE", "Nie udało się przygotować propozycji. Spróbuj ponownie.");
  }

  logCall("ok");
  return NextResponse.json({ success: true, versions }, { headers: NO_STORE });
}

/** Ciało żądania z limitem rozmiaru; za duże albo nieczytelne → `null`. */
async function readBody(request: Request): Promise<string | null> {
  try {
    return await readBodyWithLimit(request, PROFILE_DESCRIPTION_MAX_BODY_BYTES);
  } catch {
    return null;
  }
}
