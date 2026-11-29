/**
 * Atrapy modelu dla testów tras AI, które wołają `generateText` z modelem
 * z `getChatModel()`. Prawdziwe `generateText` z paczki `ai`, model to
 * `MockLanguageModelV2` z `ai/test` — test widzi dokładnie to, co poszłoby
 * do dostawcy (`doGenerateCalls`), i dostaje prawdziwy `finishReason`.
 */
import { APICallError, type FinishReason } from "ai";
import { MockLanguageModelV2 } from "ai/test";

const USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };

/** Model, który odpowiada podanym tekstem i powodem zakończenia. */
export function textModel(text: string, finishReason: FinishReason = "stop"): MockLanguageModelV2 {
  return new MockLanguageModelV2({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason,
      usage: USAGE,
      warnings: [],
    }),
  });
}

/** Model, którego wywołanie kończy się podanym błędem (bez odpowiedzi). */
export function failingModel(error: unknown): MockLanguageModelV2 {
  return new MockLanguageModelV2({
    doGenerate: async () => {
      throw error;
    },
  });
}

/**
 * Błąd HTTP dostawcy w kształcie Vertex AI. `isRetryable: false`, żeby
 * `generateText` nie ponawiał z opóźnieniem. Komunikat i adres zawierają
 * znacznik, który nie może trafić do odpowiedzi ani do logu.
 */
export function providerError(statusCode = 500, googleStatus = "INTERNAL"): APICallError {
  const message = "znacznik-bledu-dostawcy Anna Kowalska";
  return new APICallError({
    message,
    url: "https://example.invalid/v1/projects/test-project/models/x",
    requestBodyValues: { contents: "znacznik-zapytania" },
    statusCode,
    responseBody: JSON.stringify({ error: { message, status: googleStatus } }),
    data: { error: { code: statusCode, message, status: googleStatus } },
    isRetryable: false,
  });
}

/**
 * Tekst wysłany do modelu w jedynym wywołaniu: prompt systemowy i treść
 * wiadomości użytkownika (wszystkie części tekstowe).
 */
export function sentRequest(model: MockLanguageModelV2): { system: string; prompt: string } {
  const call = model.doGenerateCalls[0];
  if (!call) throw new Error("model nie został wywołany");
  let system = "";
  const userParts: string[] = [];
  for (const message of call.prompt) {
    if (message.role === "system") {
      system += message.content;
    } else if (message.role === "user") {
      for (const part of message.content) {
        if (part.type === "text") userParts.push(part.text);
      }
    }
  }
  return { system, prompt: userParts.join("\n") };
}
