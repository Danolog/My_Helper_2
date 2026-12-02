/**
 * ai/content/newsletter — odczyty i zapis danych salonu przez forSalon.
 *
 * Każde zapytanie trasy (salon, usługi, promocje, zapis newslettera, lista)
 * idzie przez `forSalon(salonId).raw(...)` z salonem z bramki albo z sesji
 * (salon i usługi w jednej transakcji, promocje i zapis w osobnych),
 * nigdy z treści ani z parametrów żądania. Wyniki i odpowiedzi jak przed
 * przeniesieniem; błąd odczytu promocji nie unieważnia salonu i usług.
 *
 * Bramka i zapis zużycia są mockowane; surowe `db` nie ma metod, więc
 * zapytanie z pominięciem `forSalon` nie trafi do atrapy. Prawdziwe:
 * `generateText` z paczki `ai` i mapowanie błędów z `@/lib/ai/model`; model to
 * `MockLanguageModelV2` zamiast `getChatModel()`. `fetch` rzuca błąd.
 *
 * Moduł newsletterów jest zamrożony (`hardOff` w `src/lib/features.ts`).
 * Logikę trasy testujemy z flagą podmienioną na włączoną; blok „moduł
 * zamrożony” sprawdza zamrożenie obu handlerów.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";
import { createMockRequest, parseResponse } from "./helpers";
import { failingModel, providerError, sentRequest, textModel } from "./ai-text-model";

const m = vi.hoisted(() => {
  /** Wyniki zapytań w kolejności wykonania (wspólna kolejka dla wszystkich tx). */
  const results: Array<unknown | Error> = [];
  const next = () => {
    const r = results.shift();
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  const calls = { where: [] as unknown[], values: [] as unknown[] };
  const makeTx = () => {
    const chain: Record<string, unknown> = {};
    for (const name of ["select", "from", "orderBy", "insert"]) {
      chain[name] = () => chain;
    }
    chain.where = (w: unknown) => {
      calls.where.push(w);
      return chain;
    };
    chain.values = (v: unknown) => {
      calls.values.push(v);
      return chain;
    };
    chain.limit = () => next();
    chain.returning = () => next();
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      next().then(resolve, reject);
    return chain;
  };
  const forSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return { salonId, raw: (fn: (tx: unknown) => unknown) => fn(makeTx()) };
  });
  return {
    results,
    calls,
    forSalon,
    requireProAI: vi.fn(),
    trackAIUsage: vi.fn(),
    getChatModel: vi.fn(),
    requireAuth: vi.fn(),
    getUserSalonId: vi.fn(),
    unfreezeNewsletters: true,
  };
});

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      m.unfreezeNewsletters && key === "newsletters" ? false : actual.isModuleFrozen(key),
  };
});
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => m.forSalon(salonId),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ai/helpers", () => ({
  requireProAI: (...a: unknown[]) => m.requireProAI(...a),
  isProAIError: (r: unknown) => r instanceof Response,
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...a: unknown[]) => m.getUserSalonId(...a),
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET, POST } from "@/app/api/ai/content/newsletter/route";
import { AI_ERROR_MESSAGES } from "@/lib/ai/model";
import { logger } from "@/lib/logger";

const SALON = "salon-1";
const OTHER = "salon-2";

const SALON_ROW = {
  name: "Salon Testowy",
  industryType: "hair_salon",
  address: "ul. Testowa 1",
  phone: "000000000",
};
const SERVICES = [{ name: "Strzyzenie", basePrice: "80" }];
const PROMOS = [{ name: "Jesien", type: "percentage", value: "10" }];

function post(body: Record<string, unknown>) {
  return POST(
    createMockRequest("http://localhost/api/ai/content/newsletter", { method: "POST", body }),
  );
}

/** Model of the current test; `getChatModel()` returns it. */
let model: MockLanguageModelV2;

function promptSent(): string {
  return sentRequest(model).prompt;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.results.length = 0;
  m.calls.where.length = 0;
  m.calls.values.length = 0;
  m.unfreezeNewsletters = true;
  vi.stubEnv("GOOGLE_VERTEX_PROJECT", "test-project");
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
  vi.stubEnv("google_application_credentials", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("sieć zablokowana w testach");
    }),
  );
  m.requireProAI.mockResolvedValue({ salonId: SALON });
  m.trackAIUsage.mockResolvedValue(undefined);
  model = textModel("TEMAT: Nowosci\n\nTresc newslettera.");
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
  m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
  m.getUserSalonId.mockResolvedValue(SALON);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("moduł newsletterów zamrożony", () => {
  it("POST → 404 MODULE_DISABLED przed bramką, bazą i modelem", async () => {
    m.unfreezeNewsletters = false;

    const res = await parseResponse(await post({ topic: "Nowosci" }));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      code: "MODULE_DISABLED",
      error: "Ta funkcja jest obecnie niedostępna.",
    });
    expect(m.requireProAI).not.toHaveBeenCalled();
    expect(m.forSalon).not.toHaveBeenCalled();
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("GET → 404 MODULE_DISABLED przed sesją i bazą", async () => {
    m.unfreezeNewsletters = false;

    const res = await GET();

    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("MODULE_DISABLED");
    expect(m.requireAuth).not.toHaveBeenCalled();
    expect(m.getUserSalonId).not.toHaveBeenCalled();
    expect(m.forSalon).not.toHaveBeenCalled();
  });
});

describe("POST — model", () => {
  it("brak GOOGLE_VERTEX_PROJECT → 503 AI_UNAVAILABLE przed bazą, bez zużycia, model niewołany", async () => {
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "");
    const actual = await vi.importActual<typeof import("@/lib/ai/model")>("@/lib/ai/model");
    m.getChatModel.mockImplementation(actual.getChatModel);

    const res = await parseResponse(await post({ topic: "Nowosci" }));

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(m.forSalon).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("błąd dostawcy → 502 AI_PROVIDER_ERROR po polsku, bez zużycia i zapisu", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);
    model = failingModel(providerError(500, "INTERNAL"));

    const res = await post({ topic: "Nowosci", save: true });
    const raw = await res.text();

    expect(res.status).toBe(502);
    expect(JSON.parse(raw)).toEqual({
      error: AI_ERROR_MESSAGES.AI_PROVIDER_ERROR,
      code: "AI_PROVIDER_ERROR",
    });
    expect(raw).not.toContain("znacznik");
    expect(m.trackAIUsage).not.toHaveBeenCalled();
    expect(m.calls.values).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ feature: "newsletter", salonId: SALON }),
    );
  });

  it("filtr treści dostawcy → 422 AI_RESPONSE_BLOCKED, zużycie zapisane (model odpowiedział)", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);
    model = textModel("", "content-filter");

    const res = await parseResponse<{ code: string }>(await post({ topic: "Nowosci" }));

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("AI_RESPONSE_BLOCKED");
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "newsletter", { outcome: "unusable" });
  });

  it("pusta odpowiedź → 500, zużycie zapisane (model odpowiedział)", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);
    model = textModel("   ");

    const res = await parseResponse<{ error: string }>(await post({ topic: "Nowosci" }));

    expect(res.status).toBe(500);
    expect(res.body.error).toBe("AI nie wygenerowalo newslettera. Sprobuj ponownie.");
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "newsletter", { outcome: "unusable" });
  });

  it("503 dostawcy → 502, bez zapisu zużycia (model nie odpowiedział)", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);
    model = failingModel(providerError(503, "UNAVAILABLE"));

    const res = await parseResponse<{ code: string }>(await post({ topic: "Nowosci" }));

    expect(res.status).toBe(502);
    expect(res.body.code).toBe("AI_PROVIDER_ERROR");
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("sukces: jedno wywołanie modelu bez opcji trasy, zużycie raz", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);

    const res = await post({ topic: "Nowosci" });

    expect(res.status).toBe(200);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(model.doGenerateCalls).toHaveLength(1);
    // Opcje myślenia daje model z getChatModel(), nie trasa.
    expect(model.doGenerateCalls[0]!.providerOptions).toBeUndefined();
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "newsletter", { outcome: "ok" });
  });
});

describe("POST — odczyty i zapis przez forSalon", () => {
  it("salon, usługi, promocje i zapis: każde przez forSalon z salonem z bramki", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS, [{ id: "nl-1" }]);

    const res = await parseResponse<{ savedId: string; subject: string }>(
      await post({ topic: "Nowosci", save: true, salonId: OTHER }),
    );

    expect(res.status).toBe(200);
    expect(res.body.savedId).toBe("nl-1");
    expect(res.body.subject).toBe("Nowosci");
    // Salon + usługi, promocje, zapis: trzy transakcje.
    expect(m.forSalon).toHaveBeenCalledTimes(3);
    for (const call of m.forSalon.mock.calls) expect(call[0]).toBe(SALON);
    expect(m.calls.values).toEqual([
      { salonId: SALON, subject: "Nowosci", content: "Tresc newslettera." },
    ]);
    const prompt = promptSent();
    expect(prompt).toContain('Salon: "Salon Testowy" (salon fryzjerski)');
    expect(prompt).toContain("Dostepne uslugi: Strzyzenie (80 PLN)");
    expect(prompt).toContain("Aktywne promocje: Jesien (-10%)");
  });

  it("bez zapisu: trzy odczyty w dwóch transakcjach forSalon, brak insertu", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);

    const res = await post({ topic: "Nowosci" });

    expect(res.status).toBe(200);
    expect(m.forSalon).toHaveBeenCalledTimes(2);
    expect(m.calls.values).toEqual([]);
  });

  it("błąd odczytu promocji: salon i usługi zostają w zapytaniu do modelu", async () => {
    m.results.push([SALON_ROW], SERVICES, new Error("promotions down"));

    const res = await post({ topic: "Nowosci" });

    expect(res.status).toBe(200);
    const prompt = promptSent();
    expect(prompt).toContain('Salon: "Salon Testowy"');
    expect(prompt).toContain("Dostepne uslugi: Strzyzenie (80 PLN)");
    expect(prompt).not.toContain("Aktywne promocje");
  });

  it("błąd odczytu salonu: wartości domyślne, model wołany", async () => {
    m.results.push(new Error("db down"));

    const res = await post({ topic: "Nowosci" });

    expect(res.status).toBe(200);
    expect(promptSent()).toContain('Salon: "Salon" (salon uslugowy)');
  });

  it("błąd zapisu: 200 bez savedId", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS, new Error("insert down"));

    const res = await parseResponse<{ savedId: string | null }>(
      await post({ topic: "Nowosci", save: true }),
    );

    expect(res.status).toBe(200);
    expect(res.body.savedId).toBeNull();
  });

  it("bramka odmawia: brak zapytań do bazy", async () => {
    m.requireProAI.mockResolvedValue(Response.json({ error: "x" }, { status: 403 }));

    const res = await post({ topic: "Nowosci" });

    expect(res.status).toBe(403);
    expect(m.forSalon).not.toHaveBeenCalled();
  });
});

describe("GET — lista przez forSalon", () => {
  it("lista z salonu z sesji, nie z parametru zapytania", async () => {
    const rows = [{ id: "nl-1", salonId: SALON, subject: "A", content: "B" }];
    m.results.push(rows);

    const res = await parseResponse<{ newsletters: unknown[] }>(
      await GET(),
    );

    expect(res.status).toBe(200);
    expect(res.body.newsletters).toEqual(rows);
    expect(m.forSalon).toHaveBeenCalledTimes(1);
    expect(m.forSalon).toHaveBeenCalledWith(SALON);
  });

  it("brak salonu w sesji → 404 bez zapytania", async () => {
    m.getUserSalonId.mockResolvedValue(null);

    const res = await GET();

    expect(res.status).toBe(404);
    expect(m.forSalon).not.toHaveBeenCalled();
  });

  it("błąd bazy → 500 ze stałą treścią", async () => {
    m.results.push(new Error("db down"));

    const res = await parseResponse<{ error: string }>(await GET());

    expect(res.status).toBe(500);
    expect(res.body.error).toBe("Blad podczas pobierania newsletterow");
  });
});
