import { generateText } from "ai";
import { z } from "zod";
import { generateImage } from "@/lib/ai/google-imagen";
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
import { upload } from "@/lib/storage";

/** Nazwa funkcji AI w logu błędów modelu (polecenie do ilustracji usługi). */
const AI_FEATURE = "service_illustration_prompt";

// ────────────────────────────────────────────────────────────
// Request validation
// ────────────────────────────────────────────────────────────

const requestSchema = z.object({
  serviceName: z.string().min(1, "Nazwa uslugi jest wymagana").max(200),
  categoryName: z.string().max(100).optional(),
  style: z
    .enum(["modern", "vintage", "minimal", "luxurious", "natural", "vibrant"])
    .default("modern"),
});

// ────────────────────────────────────────────────────────────
// POST /api/ai/image/service-illustration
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

  const { serviceName, categoryName, style } = parsed.data;

  // Konfiguracja modelu przed odczytem danych: brak projektu albo klucz
  // w pliku → 503 AI_UNAVAILABLE, bez zapytań do bazy i bez generowania obrazu.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  // Fetch salon context for industry-aware prompt generation
  const { industryLabel } = await getSalonContext(salonId);

  // Use AI to create an optimised English prompt from the service name.
  // The LLM translates the (often Polish) service name into a visually
  // descriptive English prompt suitable for image generation.
  let imagePrompt: string;
  try {
    const promptResult = await generateText({
      model,
      system: `You create short, visual image generation prompts for beauty/wellness service illustrations. The image should be:
- Professional and clean
- No text, no people's faces (just hands, tools, products, or abstract beauty elements)
- Suitable as a service card thumbnail
- Related to the specific service
Return ONLY the English prompt, max 50 words.`,
      prompt: `Service: "${serviceName}"${categoryName ? `, category: "${categoryName}"` : ""}, industry: ${industryLabel}`,
      maxOutputTokens: 100,
    });
    assertUsableFinish(promptResult.finishReason);
    imagePrompt =
      promptResult.text.trim() ||
      `professional ${industryLabel} service illustration`;
  } catch (error) {
    // Błąd dostawcy albo filtr treści → polecenie zapasowe. Wspólny log błędu
    // modelu: kod i status dostawcy, bez komunikatu wyjątku i nazwy usługi.
    aiErrorMessage(error, { feature: AI_FEATURE, salonId });
    imagePrompt =
      "professional beauty salon service illustration, clean, minimal";
  }

  // Generate the image using Google Imagen and persist it via storage
  try {
    const result = await generateImage(imagePrompt, {
      style,
      aspectRatio: "1:1",
    });

    const filename = `service-illustration-${salonId}-${Date.now()}.png`;
    const stored = await upload(
      result.imageData,
      filename,
      "service-illustrations",
    );

    return Response.json({
      success: true,
      imageUrl: stored.url,
      prompt: imagePrompt,
      style,
    });
  } catch (error) {
    logger.error("[AI Image] Service illustration error", { error });
    return Response.json(
      { error: "Blad podczas generowania ilustracji. Sprobuj ponownie." },
      { status: 500 },
    );
  }
}
