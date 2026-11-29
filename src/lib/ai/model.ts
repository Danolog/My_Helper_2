/**
 * Jedyne miejsce wyboru modelu czatu: dostawca Google Vertex AI, model Gemini,
 * lokalizacja UE (`eu`) na stałe w kodzie.
 *
 * - Żaden inny plik pod `src/` nie importuje `@ai-sdk/google-vertex` i nie zna
 *   identyfikatora modelu (strażnik statyczny w `__tests__/lib/ai-model.test.ts`).
 * - Projekt chmury wyłącznie ze zmiennej `GOOGLE_VERTEX_PROJECT`. Lokalizacji kod
 *   nie czyta ze środowiska: adres usługi jest budowany tutaj, a SDK dostaje
 *   `location` i `project` jawnie, więc jego własny odczyt zmiennych nie zachodzi.
 * - Uwierzytelnienie: domyślne poświadczenia aplikacji (ADC), na Cloud Run konto
 *   usługi z serwera metadanych. Bez klucza w pliku: ustawione
 *   `GOOGLE_APPLICATION_CREDENTIALS` wyłącza AI, zamiast po cichu go użyć.
 * - Niski poziom myślenia i globalny dzienny sufit wywołań (global-limit.ts) są
 *   częścią modelu (middleware), więc żadne miejsce wywołania nie może ich pominąć.
 * - Błędy dostawcy zamieniamy na polski tekst: `aiErrorResponse` (odpowiedź HTTP)
 *   i `aiErrorMessage` (sam tekst, dla błędu w trakcie strumienia). Do logu idą
 *   tylko nazwa funkcji, salon, status HTTP i kod dostawcy — nigdy treść
 *   zapytania, odpowiedzi ani komunikat wyjątku (mogą zawierać dane osób).
 */

import { createVertex } from "@ai-sdk/google-vertex";
import {
  APICallError,
  NoSuchModelError,
  RetryError,
  defaultSettingsMiddleware,
  wrapLanguageModel,
  type FinishReason,
  type LanguageModel,
  type LanguageModelMiddleware,
  type StreamTextTransform,
  type TextStreamPart,
  type ToolSet,
  type generateText,
} from "ai";
import { checkAIGlobalDailyLimit } from "@/lib/ai/global-limit";
import { checkVertexConfig, type VertexConfigProblem } from "@/lib/ai/vertex-config";
import { logger } from "@/lib/logger";

// ────────────────────────────────────────────────────────────
// Model i adres usługi
// ────────────────────────────────────────────────────────────

/** Identyfikator modelu czatu w Vertex AI. */
export const CHAT_MODEL_ID = "gemini-3.8-flash";

/**
 * Dostawca modelu czatu w rejestrze użycia i kluczu kosztu. Wartość w module
 * bez importów (bramka planu nie ładuje przez nią SDK); zmiana dostawcy
 * w `getChatModel()` wymaga zmiany także tam.
 */
export { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";

/**
 * Lokalizacja wielu regionów UE. Na stałe: dane klientek salonu nie mogą wyjść
 * poza UE przez zmianę zmiennej środowiskowej.
 */
export const VERTEX_LOCATION = "eu";

/**
 * Host punktu końcowego dla lokalizacji `eu`. SDK w tej wersji dokleja nazwę
 * lokalizacji z przodu hosta regionalnego, co dla `eu` daje nieistniejący
 * adres, dlatego pełny `baseURL` podajemy sami.
 */
export const VERTEX_HOST = "aiplatform.eu.rep.googleapis.com";

/**
 * Stały obiekt opcji uwierzytelnienia: SDK trzyma jedną instancję klienta ADC,
 * dopóki dostaje ten sam obiekt, więc token z serwera metadanych nie jest
 * pobierany przy każdym zapytaniu. Bez `credentials` i bez `keyFile`.
 */
const VERTEX_AUTH_OPTIONS = {
  scopes: ["https://www.googleapis.com/auth/cloud-platform"],
};

/**
 * Model czatu w typie paczki `ai`, bez typu klasy z SDK Vertex: trasy nie znają
 * dostawcy. Bez wariantu „napis”, bo model podany napisem SDK kieruje do bramki
 * dostawców Vercela, czyli poza lokalizację `eu`.
 */
export type ChatModel = Exclude<LanguageModel, string>;

type DefaultProvider = NonNullable<typeof globalThis.AI_SDK_DEFAULT_PROVIDER>;

/** Fabryka modelu, która zawsze odmawia: `NoSuchModelError` przed siecią. */
function refuseStringModel(
  modelType: "languageModel" | "textEmbeddingModel" | "imageModel",
): (modelId: string) => never {
  return (modelId) => {
    throw new NoSuchModelError({ modelId, modelType });
  };
}

/**
 * Domyślny dostawca SDK dla modelu podanego napisem. Bez niego SDK wysyła taki
 * model do bramki dostawców Vercela (poza `eu`). Ten dostawca odmawia każdego
 * modelu. Działa w procesie, który załadował ten moduł; resztę pilnuje strażnik
 * statyczny w `__tests__/lib/ai-model.test.ts`.
 */
const REFUSING_DEFAULT_PROVIDER: DefaultProvider = {
  languageModel: refuseStringModel("languageModel"),
  textEmbeddingModel: refuseStringModel("textEmbeddingModel"),
  imageModel: refuseStringModel("imageModel"),
};
globalThis.AI_SDK_DEFAULT_PROVIDER = REFUSING_DEFAULT_PROVIDER;

// ────────────────────────────────────────────────────────────
// Błędy konfiguracji
// ────────────────────────────────────────────────────────────

/** Te same powody co w kontroli konfiguracji (vertex-config.ts), bez osobnej listy. */
export type AIUnavailableReason = VertexConfigProblem;

/**
 * Brak albo niedozwolona konfiguracja AI. Komunikat bez wartości zmiennych
 * (nazwa projektu nie trafia ani do odpowiedzi, ani do komunikatu wyjątku).
 */
export class AIUnavailableError extends Error {
  readonly code = "AI_UNAVAILABLE";

  constructor(readonly reason: AIUnavailableReason) {
    super(`AI is not configured (${reason})`);
    this.name = "AIUnavailableError";
  }
}

/** Odpowiedź modelu zablokowana przez filtr treści dostawcy. */
export class AIResponseBlockedError extends Error {
  readonly code = "AI_RESPONSE_BLOCKED";

  constructor() {
    super("AI response blocked by the provider content filter");
    this.name = "AIResponseBlockedError";
  }
}

/**
 * Globalny dzienny sufit wywołań modelu wyczerpany (global-limit.ts). Kod jak
 * odmowa budżetu w bramce (`AI_BUDGET_EXCEEDED`, 429).
 */
export class AIDailyLimitError extends Error {
  readonly code = "AI_BUDGET_EXCEEDED";

  constructor() {
    super("Global daily AI request limit exceeded");
    this.name = "AIDailyLimitError";
  }
}

/** Odpowiedź ucięta przez limit długości tam, gdzie trasa oczekuje pełnego JSON. */
export class AIResponseTruncatedError extends Error {
  readonly code = "AI_RESPONSE_TRUNCATED";

  constructor() {
    super("AI response truncated by the output token limit");
    this.name = "AIResponseTruncatedError";
  }
}

// ────────────────────────────────────────────────────────────
// Sufit dzienny
// ────────────────────────────────────────────────────────────

/** Zalicza wywołanie do sufitu dziennego; po przekroczeniu rzuca, zanim zapytanie wyjdzie. */
async function enforceGlobalDailyLimit(): Promise<void> {
  const { allowed } = await checkAIGlobalDailyLimit();
  if (!allowed) throw new AIDailyLimitError();
}

/**
 * Middleware sufitu dziennego. Siedzi w modelu z `getChatModel()`, więc każde
 * wywołanie modelu (`generateText`, `streamText`, każdy krok i każde ponowienie)
 * przechodzi przez licznik — bez wpinania w trasy i crony.
 */
const GLOBAL_DAILY_LIMIT_MIDDLEWARE: LanguageModelMiddleware = {
  wrapGenerate: async ({ doGenerate }) => {
    await enforceGlobalDailyLimit();
    return doGenerate();
  },
  wrapStream: async ({ doStream }) => {
    await enforceGlobalDailyLimit();
    return doStream();
  },
};

// ────────────────────────────────────────────────────────────
// getChatModel
// ────────────────────────────────────────────────────────────

/**
 * Model czatu dla wszystkich wywołań AI. Rzuca `AIUnavailableError`, zanim
 * cokolwiek wyjdzie do sieci, gdy `checkVertexConfig()` (vertex-config.ts)
 * zgłosi problem: klucz w pliku, brak/pusty projekt albo projekt spoza formatu
 * identyfikatora GCP. Ta sama kontrola liczy `ai.configured` w diagnostyce.
 *
 * Zwrócony model ma wbudowane `CHAT_PROVIDER_OPTIONS` (niski poziom myślenia).
 * Wywołanie może je świadomie nadpisać własnym `providerOptions`; bez tego
 * dostaje wartości domyślne.
 */
export function getChatModel(): ChatModel {
  const config = checkVertexConfig();
  if (!config.ok) {
    throw new AIUnavailableError(config.reason);
  }
  const { project } = config;

  const vertex = createVertex({
    project,
    location: VERTEX_LOCATION,
    baseURL: `https://${VERTEX_HOST}/v1/projects/${project}/locations/${VERTEX_LOCATION}/publishers/google`,
    googleAuthOptions: VERTEX_AUTH_OPTIONS,
  });
  return wrapLanguageModel({
    model: vertex(CHAT_MODEL_ID),
    // Pierwszy middleware jest zewnętrzny: sufit odmawia przed czymkolwiek innym.
    middleware: [
      GLOBAL_DAILY_LIMIT_MIDDLEWARE,
      defaultSettingsMiddleware({
        settings: { providerOptions: freshProviderOptions() },
      }),
    ],
  });
}

// ────────────────────────────────────────────────────────────
// Opcje wywołania
// ────────────────────────────────────────────────────────────

type CallProviderOptions = NonNullable<
  Parameters<typeof generateText>[0]["providerOptions"]
>;

/**
 * Niski poziom myślenia dla zwykłych pytań: tokeny myślenia liczą się jako
 * wyjście, więc wyższy poziom podnosi koszt i zjada `maxOutputTokens`.
 * `low`, nie `minimal` — `minimal` ten model odrzuca błędem walidacji.
 * Bez `temperature` i `topP`: wartości domyślne modelu wystarczają.
 */
export const CHAT_PROVIDER_OPTIONS = {
  google: {
    thinkingConfig: { thinkingLevel: "low", includeThoughts: false },
  },
} as const satisfies CallProviderOptions;

/**
 * Świeża kopia `CHAT_PROVIDER_OPTIONS` dla middleware modelu, żeby żaden model
 * ani wywołanie nie zmieniło stałej dla innych.
 */
function freshProviderOptions(): CallProviderOptions {
  return {
    google: {
      thinkingConfig: { ...CHAT_PROVIDER_OPTIONS.google.thinkingConfig },
    },
  };
}

/**
 * Transformacja strumienia dla `streamText({ experimental_transform })`:
 * odpowiedź zatrzymaną przez filtr treści dostawcy (`finishReason:
 * "content-filter"`, także zablokowane pytanie) zamienia na część `error`
 * z `AIResponseBlockedError`, zanim strumień się zakończy. Klient dostaje wtedy
 * tekst `AI_RESPONSE_BLOCKED` przez `onError` zamiast pustej odpowiedzi.
 * Strumień idzie dalej kawałkami — nic nie jest buforowane.
 */
export function contentFilterTransform<
  TOOLS extends ToolSet,
>(): StreamTextTransform<TOOLS> {
  return () =>
    new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "finish-step" && part.finishReason === "content-filter") {
          controller.enqueue({ type: "error", error: new AIResponseBlockedError() });
        }
        controller.enqueue(part);
      },
    });
}

/**
 * Zamienia powód zakończenia na wyjątek tam, gdzie odpowiedź nie nadaje się
 * do użycia: filtr treści zawsze, ucięcie przez limit długości tylko wtedy,
 * gdy trasa oczekuje kompletnego JSON.
 */
export function assertUsableFinish(
  finishReason: FinishReason,
  options: { expectJson?: boolean } = {},
): void {
  if (finishReason === "content-filter") {
    throw new AIResponseBlockedError();
  }
  if (finishReason === "length" && options.expectJson) {
    throw new AIResponseTruncatedError();
  }
}

// ────────────────────────────────────────────────────────────
// Błędy dostawcy → odpowiedź HTTP
// ────────────────────────────────────────────────────────────

export const AI_ERROR_MESSAGES = {
  AI_UNAVAILABLE:
    "Asystent AI jest chwilowo niedostępny. Spróbuj ponownie później.",
  AI_PROVIDER_BUSY:
    "Asystent AI ma teraz zbyt wiele zapytań. Spróbuj ponownie za minutę.",
  AI_PROVIDER_ERROR: "Asystent AI nie odpowiedział. Spróbuj ponownie za chwilę.",
  AI_RESPONSE_BLOCKED:
    "Asystent nie może odpowiedzieć na to pytanie. Spróbuj zapytać inaczej.",
  AI_BUDGET_EXCEEDED:
    "Dzienny limit zapytań AI został wyczerpany. Spróbuj ponownie jutro.",
} as const;

export type AIErrorCode = keyof typeof AI_ERROR_MESSAGES;

const AI_ERROR_STATUS: Record<AIErrorCode, number> = {
  AI_UNAVAILABLE: 503,
  AI_PROVIDER_BUSY: 503,
  AI_PROVIDER_ERROR: 502,
  AI_RESPONSE_BLOCKED: 422,
  AI_BUDGET_EXCEEDED: 429,
};

/** Po ilu sekundach klient może ponowić zapytanie przy limicie dostawcy. */
const PROVIDER_BUSY_RETRY_AFTER_SEC = 60;

/** Statusy dostawcy oznaczające brak dostępu albo brak modelu (rola IAM, lokalizacja). */
const PROVIDER_ACCESS_STATUSES = new Set([401, 403, 404]);

/**
 * Znacznik błędów `gaxios` (klient HTTP biblioteki uwierzytelnienia Google).
 * Symbol z globalnego rejestru, więc działa niezależnie od kopii paczki.
 */
const GAXIOS_ERROR_SYMBOL = Symbol.for("gaxios-gaxios-error");

/**
 * Początki komunikatów, którymi biblioteka uwierzytelnienia Google zgłasza brak
 * poświadczeń ADC (błędy bez kodu HTTP, rzucane przed wysłaniem zapytania).
 */
const ADC_ERROR_PREFIXES = [
  "Could not load the default credentials",
  "Could not refresh access token",
  "Unable to detect a Project Id",
];

/** Błąd uwierzytelnienia ADC — pojawia się dopiero przy wywołaniu modelu. */
function isAuthLibraryError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (GAXIOS_ERROR_SYMBOL in error) return true;
  return ADC_ERROR_PREFIXES.some((prefix) => error.message.startsWith(prefix));
}

/** Kod stanu Google (np. `RESOURCE_EXHAUSTED`) z treści błędu, bez komunikatu. */
function providerErrorStatus(error: APICallError): string | undefined {
  const data = error.data as { error?: { status?: unknown } } | undefined;
  const status = data?.error?.status;
  return typeof status === "string" ? status.slice(0, 64) : undefined;
}

export type AIErrorClassification = {
  code: AIErrorCode;
  /** Status HTTP od dostawcy, jeśli zapytanie do niego doszło. */
  providerStatus?: number | undefined;
  /** Kod stanu Google z treści błędu (np. `RESOURCE_EXHAUSTED`). */
  providerErrorStatus?: string | undefined;
  /** Nazwa klasy błędu — do logu zamiast komunikatu. */
  errorName: string;
};

/**
 * Przypisuje błąd do jednego z kodów z tabeli. Wyjątek po ponowieniach
 * (`RetryError`) oceniamy po ostatnim błędzie. Nieznany błąd to błąd dostawcy
 * (502), nigdy „niedostępny” — żeby awaria sieci nie wyglądała na brak konfiguracji.
 */
export function classifyAIError(error: unknown): AIErrorClassification {
  const inner = RetryError.isInstance(error) ? error.lastError : error;
  const errorName = inner instanceof Error ? inner.name : typeof inner;

  if (inner instanceof AIUnavailableError || isAuthLibraryError(inner)) {
    return { code: "AI_UNAVAILABLE", errorName };
  }
  if (inner instanceof AIResponseBlockedError) {
    return { code: "AI_RESPONSE_BLOCKED", errorName };
  }
  if (inner instanceof AIDailyLimitError) {
    return { code: "AI_BUDGET_EXCEEDED", errorName };
  }
  if (APICallError.isInstance(inner)) {
    const providerStatus = inner.statusCode;
    const googleStatus = providerErrorStatus(inner);
    const details = { providerStatus, providerErrorStatus: googleStatus, errorName };
    if (providerStatus === 429 || googleStatus === "RESOURCE_EXHAUSTED") {
      return { code: "AI_PROVIDER_BUSY", ...details };
    }
    if (providerStatus !== undefined && PROVIDER_ACCESS_STATUSES.has(providerStatus)) {
      return { code: "AI_UNAVAILABLE", ...details };
    }
    return { code: "AI_PROVIDER_ERROR", ...details };
  }
  return { code: "AI_PROVIDER_ERROR", errorName };
}

/** Kontekst błędu do logu. */
export type AIErrorContext = {
  /** Nazwa funkcji AI. */
  feature?: string;
  /** Salon, dla którego szło zapytanie. */
  salonId?: string;
};

/**
 * Jedno miejsce, które klasyfikuje błąd i pisze log. Pola logu są stałe (także
 * gdy wartość jest pusta): stałe kody, liczby i nazwa klasy błędu, bez
 * komunikatu wyjątku, adresu żądania i konfiguracji.
 */
function classifyAndLog(error: unknown, context: AIErrorContext): AIErrorCode {
  const classification = classifyAIError(error);
  const { code } = classification;

  logger.warn("[AI] Model call failed", {
    feature: context.feature,
    salonId: context.salonId,
    code,
    errorName: classification.errorName,
    providerStatus: classification.providerStatus,
    providerErrorStatus: classification.providerErrorStatus,
    reason: error instanceof AIUnavailableError ? error.reason : undefined,
  });

  return code;
}

/**
 * Polski tekst dla błędu wywołania modelu, gdy odpowiedź HTTP już wyszła
 * (błąd w trakcie strumienia, `toUIMessageStreamResponse({ onError })`).
 * Ten sam log i to samo mapowanie co `aiErrorResponse`.
 */
export function aiErrorMessage(error: unknown, context: AIErrorContext = {}): string {
  return AI_ERROR_MESSAGES[classifyAndLog(error, context)];
}

/**
 * Odpowiedź HTTP dla błędu wywołania modelu: polski tekst i kod z tabeli,
 * przy limicie dostawcy `retryAfter` w ciele i nagłówek `Retry-After` (kształt
 * jak `RATE_LIMITED` z bramki). Ciało nigdy nie zawiera komunikatu wyjątku ani
 * konfiguracji. Interfejs rozróżnia błędy po `code`, nie po statusie: 503 ma
 * dwa znaczenia (`AI_UNAVAILABLE`, `AI_PROVIDER_BUSY`).
 */
export function aiErrorResponse(error: unknown, context: AIErrorContext = {}): Response {
  const code = classifyAndLog(error, context);

  if (code === "AI_PROVIDER_BUSY") {
    return Response.json(
      {
        error: AI_ERROR_MESSAGES[code],
        code,
        retryAfter: PROVIDER_BUSY_RETRY_AFTER_SEC,
      },
      {
        status: AI_ERROR_STATUS[code],
        headers: { "Retry-After": String(PROVIDER_BUSY_RETRY_AFTER_SEC) },
      },
    );
  }
  return Response.json(
    { error: AI_ERROR_MESSAGES[code], code },
    { status: AI_ERROR_STATUS[code] },
  );
}
