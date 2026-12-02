import { generateText } from "ai";
import sharp from "sharp";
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
import { withCountedModelCall } from "@/lib/ai/counted-model-call";
import {
  requireProAI,
  isProAIError,
  getSalonContext,
  trackAIUsage,
} from "@/lib/ai/helpers";
import { logger } from "@/lib/logger";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
import { resolveStorageDriver, upload } from "@/lib/storage";

/** Nazwa funkcji AI w zapisie zużycia i w logu błędów modelu (polecenie do tła baneru). */
const AI_FEATURE = "banner_prompt";

// ────────────────────────────────────────────────────────────
// Request validation
// ────────────────────────────────────────────────────────────

const requestSchema = z.object({
  title: z.string().min(1, "Tytul promocji jest wymagany").max(100),
  subtitle: z.string().max(200).optional(),
  style: z
    .enum(["modern", "vintage", "minimal", "luxurious", "natural", "vibrant"])
    .default("modern"),
  size: z
    .enum([
      "instagram-square",
      "instagram-story",
      "facebook-post",
      "facebook-cover",
    ])
    .default("instagram-square"),
  overlayColor: z.enum(["dark", "light", "primary"]).default("dark"),
});

// ────────────────────────────────────────────────────────────
// SVG text overlay helpers
// ────────────────────────────────────────────────────────────

/** Escape XML/HTML entities for safe SVG embedding */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Overlay colour presets mapping name to background and text fill */
const OVERLAY_COLORS = {
  dark: { bg: "rgba(0,0,0,0.6)", text: "#ffffff" },
  light: { bg: "rgba(255,255,255,0.8)", text: "#1a1a1a" },
  primary: { bg: "rgba(124,58,237,0.75)", text: "#ffffff" },
} as const;

/**
 * Build an SVG buffer for the text overlay that gets composited on top of
 * the AI-generated background image.
 *
 * The overlay is a semi-transparent rectangle pinned to the bottom of the
 * banner, with the title (and optional subtitle) rendered as SVG <text>.
 */
function buildOverlaySvg(
  width: number,
  height: number,
  title: string,
  subtitle: string | undefined,
  overlayColor: keyof typeof OVERLAY_COLORS,
): Buffer {
  const colors = OVERLAY_COLORS[overlayColor];

  // Scale font sizes relative to the banner width
  const titleSize = Math.round(width * 0.06);
  const subtitleSize = Math.round(width * 0.035);
  const padding = Math.round(width * 0.08);

  // Overlay rectangle height depends on whether we have a subtitle
  const overlayHeight = subtitle
    ? Math.round(height * 0.35)
    : Math.round(height * 0.25);
  const overlayY = height - overlayHeight;

  // Vertical positioning of text lines within the overlay
  const titleY = overlayY + Math.round(overlayHeight * 0.45);
  const subtitleY = titleY + Math.round(titleSize * 1.5);

  const parts: string[] = [
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`,
    `<rect x="0" y="${overlayY}" width="${width}" height="${overlayHeight}" fill="${colors.bg}" />`,
    `<text x="${padding}" y="${titleY}" font-family="Arial, Helvetica, sans-serif" font-size="${titleSize}" font-weight="bold" fill="${colors.text}">${escapeXml(title)}</text>`,
  ];

  if (subtitle) {
    parts.push(
      `<text x="${padding}" y="${subtitleY}" font-family="Arial, Helvetica, sans-serif" font-size="${subtitleSize}" fill="${colors.text}" opacity="0.9">${escapeXml(subtitle)}</text>`,
    );
  }

  parts.push(`</svg>`);

  return Buffer.from(parts.join(""));
}

// ────────────────────────────────────────────────────────────
// POST /api/ai/image/banner
// ────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("imageGen");
  if (frozen) return frozen;

  // Auth + Pro plan check (+ monthly image unit limit)
  const proResult = await requireProAI({ op: "banner" });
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
        error: "Nieprawidlowe dane wejsciowe",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const { title, subtitle, style, size, overlayColor } = parsed.data;

  // Konfiguracja modelu przed odczytem danych: brak projektu albo klucz
  // w pliku → 503 AI_UNAVAILABLE, bez zapytań do bazy i bez generowania obrazu.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  // Fetch salon context for prompt enrichment
  const { salonName, industryLabel } = await getSalonContext(salonId);

  // ── Step 1: Generate an optimised background prompt using AI ──
  // The LLM converts the Polish promotion text into an English prompt
  // suitable for Imagen, avoiding text/people/faces in the background.
  // Zużycie zapisane po każdej odpowiedzi modelu (także zablokowanej i pustej),
  // osobno od wiersza wygenerowanego obrazu.
  let bgPrompt: string;
  try {
    const promptText = await withCountedModelCall(
      salonId,
      AI_FEATURE,
      async () => {
        const promptResult = await generateText({
          model,
          system: [
            `You create short image generation prompts for promotional banners of a ${industryLabel} called "${salonName}".`,
            "The background should be abstract/decorative (no text, no people, no faces).",
            "Return ONLY the English prompt, nothing else.",
          ].join(" "),
          prompt: `Create a banner background for promotion: "${title}"${subtitle ? ` - ${subtitle}` : ""}`,
          maxOutputTokens: 500,
        });
        assertUsableFinish(promptResult.finishReason);
        return promptResult.text.trim();
      },
      { isUsable: (text) => text.length > 0 },
    );
    bgPrompt = promptText || `elegant ${industryLabel} promotional background`;
  } catch (error) {
    // Fallback prompt when the model call fails (rate limit, timeout, content
    // filter). Wspólny log błędu modelu: kod i status dostawcy, bez komunikatu
    // wyjątku i treści promocji.
    aiErrorMessage(error, { feature: AI_FEATURE, salonId });
    bgPrompt =
      "elegant beauty salon promotional banner background, bokeh, soft lighting";
  }

  // ── Step 2: Resolve exact pixel dimensions from the size preset ──
  const sizePreset = IMAGE_SIZES[size];
  const dims = {
    w: sizePreset?.width ?? 1080,
    h: sizePreset?.height ?? 1080,
    ar: sizePreset?.aspectRatio ?? "1:1",
  };

  try {
    // ── Step 3: Generate background image with Google Imagen ──
    const bgResult = await generateImage(bgPrompt, {
      style,
      aspectRatio: dims.ar,
    });

    // ── Step 4: Resize background to exact target dimensions ──
    const background = await sharp(bgResult.imageData)
      .resize(dims.w, dims.h, { fit: "cover" })
      .toBuffer();

    // ── Step 5: Composite background + SVG text overlay ──
    const svgOverlay = buildOverlaySvg(
      dims.w,
      dims.h,
      title,
      subtitle,
      overlayColor,
    );

    const banner = await sharp(background)
      .composite([{ input: svgOverlay, top: 0, left: 0 }])
      .jpeg({ quality: 90 })
      .toBuffer();

    // ── Step 6: Upload to storage (or return data URI in local dev) ──
    const filename = `banner-${salonId}-${Date.now()}.jpg`;
    // Trwały magazyn (gcs/vercel-blob) — decyzja sterownika, nie tokenu (C2b)
    const persistent = resolveStorageDriver() !== "local";

    let bannerUrl: string;
    if (persistent) {
      const stored = await upload(banner, filename, "banners");
      bannerUrl = stored.url;
    } else {
      // In local dev without Vercel Blob, return the image as a data URI
      // so the browser can display it without relying on static file serving,
      // which doesn't pick up files written to public/ during server runtime.
      bannerUrl = `data:image/jpeg;base64,${banner.toString("base64")}`;
    }

    logger.info("[AI Image] Banner generated", {
      salonId,
      style,
      size,
      bannerSize: banner.length,
    });

    // Fire-and-forget: bez tego wiersza limit obrazow i /dashboard/ai-usage
    // nie widza wygenerowanych banerow (UAT B-9)
    void trackAIUsage(
      salonId,
      "banner",
      { style, size },
      { type: "banner", provider: "google_imagen" },
    );

    return Response.json({
      success: true,
      bannerUrl,
      prompt: bgPrompt,
      size,
      style,
    });
  } catch (error) {
    logger.error("[AI Image] Banner generation error", { error });
    return Response.json(
      { error: "Blad podczas generowania baneru. Sprobuj ponownie." },
      { status: 500 },
    );
  }
}
