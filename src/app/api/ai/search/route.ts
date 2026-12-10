import { z } from "zod";
import { aiErrorResponse, getChatModel, type ChatModel } from "@/lib/ai/model";
import { withCountedModelCall } from "@/lib/ai/counted-model-call";
import { requireProAI, isProAIError } from "@/lib/ai/helpers";
import {
  parseSearchIntent,
  searchByIntent,
  type SearchResultGroup,
} from "@/lib/ai/search";
import { logger } from "@/lib/logger";
import { getSalonPlanScope } from "@/lib/server/plan-gate";
import { toErrorIdentity } from "@/lib/safe-error";

// ────────────────────────────────────────────────────────────
// Request validation
// ────────────────────────────────────────────────────────────

/** Nazwa funkcji AI w zapisie zużycia i w logu błędów modelu. */
const AI_FEATURE = "search";

const requestSchema = z.object({
  query: z.string().min(1, "Zapytanie jest wymagane").max(500),
});

// ────────────────────────────────────────────────────────────
// Route handler
// ────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // Sesja + salon + poziom AI: tania funkcja — Basic (z limitem wywołań
  // w miesiącu) i Pro.
  const proResult = await requireProAI({ feature: AI_FEATURE });
  if (isProAIError(proResult)) return proResult;
  const { salonId } = proResult;

  // Parse request body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid request",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const { query } = parsed.data;

  // Konfiguracja modelu przed wywołaniem i zapisem zużycia: brak projektu
  // albo klucz w pliku → 503 AI_UNAVAILABLE.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  // Ask AI to parse the natural language query into a structured intent.
  // Błąd dostawcy → kod AI_* z polskim tekstem; panel przy każdej odpowiedzi
  // innej niż 200 zostaje przy zwykłym wyszukiwaniu, bez komunikatu.
  // Zużycie zapisane zaraz po odpowiedzi modelu, także przy intencji `null`,
  // przed 422/400 i zapytaniem do bazy: każda odpowiedź modelu zużywa limit.
  let parsedIntent: Awaited<ReturnType<typeof parseSearchIntent>>;
  try {
    parsedIntent = await withCountedModelCall(
      salonId,
      AI_FEATURE,
      () => parseSearchIntent(model, query),
      { isUsable: (intent) => intent !== null },
    );
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  try {
    if (!parsedIntent) {
      return Response.json(
        { error: "Nie udalo sie zinterpretowac zapytania. Sprobuj inaczej sformulowac." },
        { status: 422 },
      );
    }

    // Zakres planu: produkty (magazyn) tylko w planie Pro. Bramka AI daje tylko
    // poziom AI, nie zakres funkcji, stąd osobny odczyt; nie rzuca, a błąd
    // odczytu przy włączonym przełączniku daje `basic` (fail-closed).
    const planScope = await getSalonPlanScope(salonId);

    // Execute the safe DB query based on the parsed entity type
    const results: SearchResultGroup[] | null = await searchByIntent(
      salonId,
      parsedIntent,
      planScope,
    );
    if (!results) {
      return Response.json(
        { error: "Nieznany typ encji" },
        { status: 400 },
      );
    }

    return Response.json({
      success: true,
      results,
      description: parsedIntent.description,
    });
  } catch (error) {
    // Stałe pola zamiast obiektu błędu: komunikat błędu zapytania niesie jego
    // parametry, czyli imię i nazwisko z wyszukiwania personelu.
    const { errorName, errorCode } = toErrorIdentity(error);
    logger.error("[AI Search] Error processing search query", {
      errorName,
      code: errorCode,
    });
    return Response.json(
      { error: "Blad podczas wyszukiwania. Sprobuj ponownie." },
      { status: 500 },
    );
  }
}
