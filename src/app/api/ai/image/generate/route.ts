import { generateText } from "ai";
import { z } from "zod";
import {
  generateImage,
  IMAGE_SIZES,
} from "@/lib/ai/google-imagen";
import {
  aiErrorMessage,
  aiErrorResponse,
  assertUsableFinish,
  getChatModel,
  type ChatModel,
} from "@/lib/ai/model";
import {
  requireProAI,
  isProAIError,
  getSalonContext,
} from "@/lib/ai/openrouter";
import { logger } from "@/lib/logger";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
import { resolveStorageDriver, upload } from "@/lib/storage";

/** Nazwa funkcji AI w logu błędów modelu (polecenie do grafiki). */
const AI_FEATURE = "image_prompt";

// ────────────────────────────────────────────────────────────
// Request validation
// ────────────────────────────────────────────────────────────

const requestSchema = z.object({
  prompt: z.string().min(1, "Opis obrazu jest wymagany").max(500),
  style: z
    .enum(["modern", "vintage", "minimal", "luxurious", "natural", "vibrant"])
    .default("modern"),
  size: z.string().default("instagram-square"),
  autoPrompt: z.boolean().default(false),
});

// ────────────────────────────────────────────────────────────
// POST /api/ai/image/generate
// ────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("imageGen");
  if (frozen) return frozen;

  // Auth + Pro plan check (+ monthly image unit limit)
  const proResult = await requireProAI({ op: "image" });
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

  const { prompt, style, size, autoPrompt } = parsed.data;

  // Model tekstowy jest potrzebny tylko do polecenia z opisu (autoPrompt).
  // Konfiguracja przed odczytem danych: brak projektu albo klucz w pliku →
  // 503 AI_UNAVAILABLE, bez zapytań do bazy i bez generowania obrazu.
  let model: ChatModel | null = null;
  if (autoPrompt) {
    try {
      model = getChatModel();
    } catch (error) {
      return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
    }
  }

  // Fetch salon context for prompt enrichment
  const { salonName, industryLabel } = await getSalonContext(salonId);

  // Determine the final prompt to send to Imagen
  let finalPrompt = prompt;

  // When autoPrompt is enabled, use the language model to convert the Polish
  // description into an optimised English image-generation prompt.
  if (model) {
    try {
      const enhanceResult = await generateText({
        model,
        system: `You are an expert at writing image generation prompts. Convert the user's Polish description into an optimized English image generation prompt for a ${industryLabel} called "${salonName}". The prompt should be detailed, visual, and suitable for AI image generation. Return ONLY the English prompt text, nothing else.`,
        prompt,
        maxOutputTokens: 500,
      });
      assertUsableFinish(enhanceResult.finishReason);
      const enhanced = enhanceResult.text.trim();
      if (enhanced) {
        finalPrompt = enhanced;
      }
    } catch (error) {
      // Błąd dostawcy albo filtr treści: obraz z opisu wpisanego przez salon.
      // Wspólny log błędu modelu — kod i status dostawcy, bez komunikatu
      // wyjątku i treści opisu.
      aiErrorMessage(error, { feature: AI_FEATURE, salonId });
    }
  }

  // Resolve aspect ratio from the chosen size preset
  const sizePreset = IMAGE_SIZES[size];
  const aspectRatio = sizePreset?.aspectRatio ?? "1:1";

  try {
    const result = await generateImage(finalPrompt, { style, aspectRatio });

    // Persist the generated image — or return a data URI in local dev
    const filename = `ai-image-${salonId}-${Date.now()}.png`;
    // Trwały magazyn (gcs/vercel-blob) — decyzja sterownika, nie tokenu (C2b)
    const persistent = resolveStorageDriver() !== "local";

    let imageUrl: string;
    if (persistent) {
      const stored = await upload(result.imageData, filename, "ai-images");
      imageUrl = stored.url;
    } else {
      imageUrl = `data:image/png;base64,${result.imageData.toString("base64")}`;
    }

    return Response.json({
      success: true,
      imageUrl,
      prompt: result.prompt,
      style,
      size,
    });
  } catch (error) {
    logger.error("[AI Image] Error generating image", { error });
    return Response.json(
      { error: "Blad podczas generowania obrazu. Sprobuj ponownie." },
      { status: 500 },
    );
  }
}
