import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useBusinessChat } from "@/app/dashboard/ai-assistant/business/_hooks/use-business-chat";
import { AI_ERROR_MESSAGES } from "@/lib/ai/model";

// Hook czatu asystenta bez zmian po przejściu na Vertex AI: teksty błędów
// z trasy (ciało `error`) i ze strumienia (`errorText`) trafiają do rozmowy
// bez podmiany na ogólny komunikat.

const { mockMutationFetch } = vi.hoisted(() => ({ mockMutationFetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: mockMutationFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function uiStream(parts: object[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of parts) controller.enqueue(enc.encode(`data: ${JSON.stringify(p)}\n`));
      controller.enqueue(enc.encode("data: [DONE]\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

async function ask(question = "Jak idzie salon?") {
  const hook = renderHook(() => useBusinessChat());
  act(() => hook.result.current.setInput(question));
  await act(async () => {
    await hook.result.current.sendMessage();
  });
  return hook;
}

const lastText = (hook: Awaited<ReturnType<typeof ask>>) => hook.result.current.messages.at(-1)?.text;

describe("useBusinessChat — teksty błędów asystenta", () => {
  beforeEach(() => {
    mockMutationFetch.mockReset();
  });

  it("odpowiedź ze strumienia trafia do rozmowy", async () => {
    mockMutationFetch.mockResolvedValue(
      uiStream([
        { type: "text-delta", id: "t", delta: "Przychód " },
        { type: "text-delta", id: "t", delta: "rośnie." },
      ]),
    );

    const hook = await ask();

    expect(hook.result.current.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(lastText(hook)).toBe("Przychód rośnie.");
  });

  it("503 AI_UNAVAILABLE i 503 AI_PROVIDER_BUSY → dwa różne teksty, każdy równy `error` z ciała", async () => {
    const shown: string[] = [];
    for (const code of ["AI_UNAVAILABLE", "AI_PROVIDER_BUSY"] as const) {
      const error = AI_ERROR_MESSAGES[code];
      mockMutationFetch.mockResolvedValueOnce(Response.json({ error, code }, { status: 503 }));

      const hook = await ask();

      expect(lastText(hook), code).toBe(error);
      shown.push(lastText(hook)!);
    }
    expect(shown[0]).not.toBe(shown[1]);
  });

  it.each(Object.entries(AI_ERROR_MESSAGES))("błąd w strumieniu (%s) → tekst ze strumienia bez zmian", async (_code, errorText) => {
    mockMutationFetch.mockResolvedValue(
      uiStream([
        { type: "text-delta", id: "t", delta: "Przychód " },
        { type: "error", errorText },
      ]),
    );

    const hook = await ask();

    expect(lastText(hook)).toBe(errorText);
  });
});
