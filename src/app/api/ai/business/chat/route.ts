import { UIMessage } from "ai";
import { z } from "zod";
import { streamBusinessChat } from "@/lib/ai/business/chat";
import { aiErrorResponse, getChatModel, type ChatModel } from "@/lib/ai/model";
import {
  isProAIError,
  recordAIUsageTokens,
  requireProAI,
  trackAIUsage,
} from "@/lib/ai/helpers";
// Limity wejścia
const MAX_PART_TEXT = 10_000;
const MAX_PARTS = 20;
const MAX_CONTENT = 10_000;
const MAX_MESSAGES = 100;
/** Górna granica tekstu w jednym zapytaniu (suma wszystkich wiadomości). */
const MAX_TOTAL_CHARS = 60_000;

const messagePartSchema = z.object({
  type: z.string().max(64),
  text: z.string().max(MAX_PART_TEXT, "Message text too long").optional(),
});

const messageSchema = z.object({
  id: z.string().max(128).optional(),
  // Prompt systemowy należy wyłącznie do serwera — rola system od klienta = 400.
  role: z.enum(["user", "assistant"]),
  parts: z.array(messagePartSchema).max(MAX_PARTS).optional(),
  content: z
    .union([
      z.string().max(MAX_CONTENT),
      z.array(messagePartSchema).max(MAX_PARTS),
    ])
    .optional(),
});

const chatRequestSchema = z.object({
  messages: z.array(messageSchema).max(MAX_MESSAGES, "Too many messages"),
});

type ChatMessage = z.infer<typeof messageSchema>;

function totalChars(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    for (const p of m.parts ?? []) n += p.text?.length ?? 0;
    if (typeof m.content === "string") n += m.content.length;
    else if (Array.isArray(m.content)) {
      for (const p of m.content) n += p.text?.length ?? 0;
    }
  }
  return n;
}

export async function POST(req: Request) {
  const gate = await requireProAI({ op: "text" });
  if (isProAIError(gate)) return gate;
  const { salonId } = gate;

  // Parse and validate request body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        error: "Invalid request",
        details: parsed.error.flatten().fieldErrors,
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // Limit łączny — przed wywołaniem modelu i przed zapisem zużycia
  if (totalChars(parsed.data.messages) > MAX_TOTAL_CHARS) {
    return Response.json(
      {
        error: "Rozmowa jest zbyt długa. Rozpocznij nową rozmowę.",
        code: "INPUT_TOO_LONG",
      },
      { status: 400 },
    );
  }

  const { messages }: { messages: UIMessage[] } = parsed.data as {
    messages: UIMessage[];
  };

  // Konfiguracja modelu przed zapisem zużycia: brak projektu albo klucz
  // w pliku → 503 AI_UNAVAILABLE i budżet salonu bez zmian.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: "business_chat", salonId });
  }

  // Bez czekania: wiersz liczy się w /dashboard/ai-usage i budżecie AI
  // (UAT B-9) także przy przerwanym strumieniu. Obietnicę id czeka dopiero
  // dopisanie tokenów po strumieniu, więc UPDATE nie wyprzedzi INSERT.
  const usageId = trackAIUsage(salonId, "business_chat", {
    messageCount: messages.length,
  });

  // Gather salon data, build the industry-aware prompt and stream the answer
  return streamBusinessChat({
    salonId,
    model,
    messages,
    onUsage: async (usage) => {
      const id = await usageId;
      if (id) await recordAIUsageTokens(salonId, id, usage);
    },
  });
}
