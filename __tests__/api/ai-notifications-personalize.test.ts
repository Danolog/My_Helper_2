/**
 * Integration tests for POST /api/ai/notifications/personalize endpoint.
 *
 * Tests cover:
 * - Auth gating (401 when not authenticated)
 * - Pro plan gating (403 when not on Pro plan)
 * - Input validation (400 for invalid JSON, missing fields)
 * - Not found (404 for non-existent client)
 * - Happy path (successful personalized message)
 * - SMS message truncation to 160 characters
 * - AI response parse failure (graceful fallback, log without the answer)
 * - Server error handling (500 for an empty answer)
 * - Model errors (502 provider error, 503 missing configuration, 422 blocked)
 * - Frozen module (404 MODULE_DISABLED before session, database and model)
 * - Request sent to the model: no name, contact data, allergies, notes,
 *   preferences or birth date from the client record; the first name is
 *   inserted by the server in place of the {imie} token
 *
 * Prawdziwe: `generateText` z paczki `ai` i mapowanie błędów z `@/lib/ai/model`;
 * model to `MockLanguageModelV2` zamiast `getChatModel()`. `fetch` rzuca błąd.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";
import { createMockRequest, parseResponse, TEST_IDS } from "./helpers";
import { failingModel, providerError, sentRequest, textModel } from "./ai-text-model";

// -------------------------------------------------------
// Module registry: the real state of the registry is used by the frozen-module
// test; every other test unfreezes this module so it checks the route itself.
// -------------------------------------------------------

const frozenState = vi.hoisted(() => ({ unfreezeAiNotifications: true }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      frozenState.unfreezeAiNotifications && key === "aiNotifications"
        ? false
        : actual.isModuleFrozen(key),
  };
});

/**
 * Zod v4 enforces strict RFC 4122 UUID format (valid version + variant bits).
 * The TEST_IDS constants use simplified UUIDs that work for DB mocks but fail
 * Zod's uuid() validation. We define a valid UUID here for request bodies.
 */
const VALID_CLIENT_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";

// -------------------------------------------------------
// Mocks
// -------------------------------------------------------

const mockRequireProAI = vi.fn();
const mockIsProAIError = vi.fn();
const mockGetSalonContext = vi.fn();
const mockTrackAIUsage = vi.fn();
const mockGetChatModel = vi.fn();

vi.mock("@/lib/ai/helpers", () => ({
  requireProAI: (...args: unknown[]) => mockRequireProAI(...args),
  isProAIError: (...args: unknown[]) => mockIsProAIError(...args),
  getSalonContext: (...args: unknown[]) => mockGetSalonContext(...args),
  trackAIUsage: (...args: unknown[]) => mockTrackAIUsage(...args),
}));

vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...args: unknown[]) => mockGetChatModel(...args),
}));

const mockDbSelect = vi.fn();
// `tx` w transakcji deleguje do tych samych mocków co `db` — warstwa repo
// (forSalon) otwiera db.transaction() i woła tx.select(...). Po migracji tras
// na forSalon(salonId).raw(tx => ...) istniejące asercje na mockDbSelect dalej
// działają (ADR-001 R2).
const mockTx = {
  select: (...args: unknown[]) => mockDbSelect(...args),
  execute: vi.fn().mockResolvedValue(undefined),
};
vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
  },
}));

vi.mock("@/lib/schema", () => {
  const createTable = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === "_table") return name;
          return `${name}.${String(prop)}`;
        },
      },
    );
  return {
    clients: createTable("clients"),
    appointments: createTable("appointments"),
    services: createTable("services"),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
  desc: vi.fn((...args: unknown[]) => ({ type: "desc", args })),
  // sql + sql.raw — używane przez warstwę repo (withSalonContext: SET LOCAL ROLE
  // + set_config). Bez tego forSalon().raw() rzuca i trasa zwraca 500.
  sql: Object.assign(
    vi.fn((...args: unknown[]) => ({ type: "sql", args, as: vi.fn(() => "sql_column") })),
    { raw: vi.fn((...args: unknown[]) => ({ type: "sql_raw", args })) },
  ),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// -------------------------------------------------------
// Import route handler (after mocks are set up)
// -------------------------------------------------------

import { POST } from "@/app/api/ai/notifications/personalize/route";
import { AI_ERROR_MESSAGES } from "@/lib/ai/model";
import { logger } from "@/lib/logger";

// -------------------------------------------------------
// Chain builder
// -------------------------------------------------------

function chainMock(result: unknown[] = []) {
  const chain: Record<string, unknown> = {};
  const methods = [
    "select",
    "from",
    "where",
    "leftJoin",
    "innerJoin",
    "limit",
    "orderBy",
  ];
  for (const method of methods) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }
  chain.then = (resolve: (val: unknown[]) => unknown) => resolve(result);
  return chain;
}

// -------------------------------------------------------
// Helpers
// -------------------------------------------------------

function setupAuthenticatedPro() {
  mockRequireProAI.mockResolvedValue({ salonId: TEST_IDS.SALON_UUID });
  mockIsProAIError.mockReturnValue(false);
  mockGetSalonContext.mockResolvedValue({
    salonName: "Test Salon",
    industryType: "beauty_salon",
    industryLabel: "salon kosmetyczny",
  });
}

/** Model of the current test; `getChatModel()` returns it. */
let model: MockLanguageModelV2;

function setModel(next: MockLanguageModelV2) {
  model = next;
}

/** Valid request for the client found by the default database mocks. */
function makeRequest(notificationType = "birthday") {
  return createMockRequest(URL, {
    method: "POST",
    body: { clientId: VALID_CLIENT_ID, notificationType },
  });
}

function makeClientData(overrides: Record<string, unknown> = {}) {
  return {
    id: TEST_IDS.CLIENT_UUID,
    salonId: TEST_IDS.SALON_UUID,
    firstName: "Anna",
    lastName: "Kowalska",
    phone: "+48123456789",
    email: "anna@example.com",
    preferences: "Preferuje poranne wizyty",
    allergies: null,
    birthday: "1990-06-15",
    ...overrides,
  };
}

// -------------------------------------------------------
// Tests
// -------------------------------------------------------

const URL = "http://localhost:3000/api/ai/notifications/personalize";

/** Full client record, as `select()` without a column list would return it. */
function makeFullClient(overrides: Record<string, unknown> = {}) {
  return makeClientData({
    phone: "+48600111222",
    email: "anna.kowalska@example.com",
    allergies: "Alergia na amoniak",
    notes: "Notatka wewnetrzna o kliencie",
    preferences: "Lubi cisze\nPreferuje poranne terminy",
    birthday: "1990-06-15",
    ...overrides,
  });
}

const FORBIDDEN_VALUES = [
  "Anna",
  "Kowalska",
  "+48600111222",
  "600111222",
  "anna.kowalska@example.com",
  "Alergia na amoniak",
  "amoniak",
  "Notatka wewnetrzna",
  "1990",
  "15.06",
  "06-15",
  "15.6",
  // Preferencje z kartoteki: ta trasa nigdy ich nie wysyła (trafiają do modelu
  // tylko w podsumowaniu wizyty po włączeniu opcji przez salon).
  "Lubi cisze",
  "poranne terminy",
  "Preferencje",
];

/** Calls the route with the given client and model answer; returns body and request. */
async function callRoute(opts: {
  client?: Record<string, unknown>;
  modelText?: string;
  body?: Record<string, unknown>;
}) {
  setupAuthenticatedPro();
  mockDbSelect.mockReturnValueOnce(chainMock([opts.client ?? makeFullClient()]));
  mockDbSelect.mockReturnValueOnce(chainMock([]));
  setModel(
    textModel(
      opts.modelText ?? JSON.stringify({ message: "Zapraszamy!", smsMessage: "Zapraszamy!" }),
    ),
  );
  const response = await POST(
    createMockRequest(URL, {
      method: "POST",
      body: opts.body ?? { clientId: VALID_CLIENT_ID, notificationType: "birthday" },
    }),
  );
  const { status, body } = await parseResponse(response);
  const sent = model.doGenerateCalls.length > 0 ? sentRequest(model) : undefined;
  return { status, body: body as Record<string, unknown>, system: sent?.system, prompt: sent?.prompt };
}

function modelJson(message: string, smsMessage: string) {
  return JSON.stringify({ message, smsMessage });
}

describe("POST /api/ai/notifications/personalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    frozenState.unfreezeAiNotifications = true;
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "test-project");
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
    vi.stubEnv("google_application_credentials", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("sieć zablokowana w testach");
      }),
    );
    mockTrackAIUsage.mockResolvedValue(undefined);
    setModel(textModel(JSON.stringify({ message: "Zapraszamy!", smsMessage: "Zapraszamy!" })));
    mockGetChatModel.mockImplementation(() => model as unknown as LanguageModel);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  describe("frozen module", () => {
    it("returns 404 MODULE_DISABLED before session, database and model", async () => {
      frozenState.unfreezeAiNotifications = false;
      const { isModuleFrozen } =
        await vi.importActual<typeof import("@/lib/features")>("@/lib/features");
      expect(isModuleFrozen("aiNotifications")).toBe(true);

      const response = await POST(
        createMockRequest(URL, {
          method: "POST",
          body: { clientId: VALID_CLIENT_ID, notificationType: "birthday" },
        }),
      );
      const { status, body } = await parseResponse(response);

      expect(status).toBe(404);
      expect(body.code).toBe("MODULE_DISABLED");
      expect(mockRequireProAI).not.toHaveBeenCalled();
      expect(mockIsProAIError).not.toHaveBeenCalled();
      expect(mockDbSelect).not.toHaveBeenCalled();
      expect(mockGetSalonContext).not.toHaveBeenCalled();
      expect(mockGetChatModel).not.toHaveBeenCalled();
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(mockTrackAIUsage).not.toHaveBeenCalled();
    });
  });

  describe("model errors", () => {
    function setupClientFound() {
      setupAuthenticatedPro();
      mockDbSelect.mockReturnValueOnce(chainMock([makeFullClient()]));
      mockDbSelect.mockReturnValueOnce(chainMock([]));
    }

    it("returns 503 AI_UNAVAILABLE without GOOGLE_VERTEX_PROJECT, before the database, model not called", async () => {
      setupAuthenticatedPro();
      vi.stubEnv("GOOGLE_VERTEX_PROJECT", "");
      const actual = await vi.importActual<typeof import("@/lib/ai/model")>("@/lib/ai/model");
      mockGetChatModel.mockImplementation(actual.getChatModel);

      const { status, body } = await parseResponse(await POST(makeRequest()));

      expect(status).toBe(503);
      expect(body).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
      expect(mockDbSelect).not.toHaveBeenCalled();
      expect(mockGetSalonContext).not.toHaveBeenCalled();
      expect(mockTrackAIUsage).not.toHaveBeenCalled();
      expect(model.doGenerateCalls).toHaveLength(0);
    });

    it("returns 502 AI_PROVIDER_ERROR with Polish text when the provider fails", async () => {
      setupClientFound();
      setModel(failingModel(providerError(500, "INTERNAL")));

      const response = await POST(makeRequest("reminder"));
      const raw = await response.text();

      expect(response.status).toBe(502);
      expect(JSON.parse(raw)).toEqual({
        error: AI_ERROR_MESSAGES.AI_PROVIDER_ERROR,
        code: "AI_PROVIDER_ERROR",
      });
      expect(raw).not.toContain("znacznik");
      expect(mockTrackAIUsage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        "[AI] Model call failed",
        expect.objectContaining({
          feature: "notifications_personalize",
          salonId: TEST_IDS.SALON_UUID,
        }),
      );
    });

    it("returns 422 AI_RESPONSE_BLOCKED when the provider content filter blocks the answer, usage recorded", async () => {
      setupClientFound();
      setModel(textModel("", "content-filter"));

      const { status, body } = await parseResponse(await POST(makeRequest()));

      expect(status).toBe(422);
      expect(body.code).toBe("AI_RESPONSE_BLOCKED");
      // Model odpowiedział, więc wywołanie liczy się do budżetu (także zablokowane).
      expect(mockTrackAIUsage).toHaveBeenCalledTimes(1);
      expect(mockTrackAIUsage).toHaveBeenCalledWith(
        TEST_IDS.SALON_UUID,
        "notifications_personalize",
        { outcome: "unusable" },
      );
    });

    it.each([
      ["503 dostawcy", () => providerError(503, "UNAVAILABLE"), 502],
      ["429 dostawcy", () => providerError(429, "RESOURCE_EXHAUSTED"), 503],
    ])("%s → bez odpowiedzi modelu: kod jak dotąd, bez zapisu zużycia", async (_label, error, status) => {
      setupClientFound();
      setModel(failingModel(error()));

      const response = await POST(makeRequest());

      expect(response.status).toBe(status);
      expect(model.doGenerateCalls).toHaveLength(1);
      expect(mockTrackAIUsage).not.toHaveBeenCalled();
    });

    it("records usage once on success, without route-level provider options", async () => {
      setupClientFound();

      const { status } = await parseResponse(await POST(makeRequest()));

      expect(status).toBe(200);
      expect(mockGetChatModel).toHaveBeenCalledTimes(1);
      expect(model.doGenerateCalls).toHaveLength(1);
      // Opcje myślenia daje model z getChatModel(), nie trasa.
      expect(model.doGenerateCalls[0]!.providerOptions).toBeUndefined();
      expect(mockTrackAIUsage).toHaveBeenCalledTimes(1);
      expect(mockTrackAIUsage).toHaveBeenCalledWith(
        TEST_IDS.SALON_UUID,
        "notifications_personalize",
        { outcome: "ok" },
      );
    });
  });

  describe("request sent to the model", () => {
    it("has no name, contact data, allergies, notes, preferences or birth date from the client record", async () => {
      const { status, system, prompt } = await callRoute({});

      expect(status).toBe(200);
      for (const text of [system!, prompt!]) {
        for (const value of FORBIDDEN_VALUES) {
          expect(text).not.toContain(value);
        }
      }
    });

    it("labels the client and sends no preferences, even when the row carries them", async () => {
      // Atrapa bazy zwraca preferencje, jakby kolumna przyszła mimo selectu.
      const { status, system, prompt } = await callRoute({
        client: makeFullClient({ preferences: "alergia na lateks\nlubi ciszę" }),
      });

      expect(status).toBe(200);
      expect(prompt).toMatch(/(^|\n)Klient(\n|$)/);
      for (const text of [system!, prompt!]) {
        expect(text).not.toContain("lateks");
        expect(text).not.toContain("ciszę");
        expect(text).not.toContain("Preferencje");
      }
    });

    it("ignores record fields smuggled in the request body (preferences, allergies, notes)", async () => {
      // Atrapa bazy bez kartoteki: jedyne źródło tych wartości to body żądania.
      const { status, system, prompt } = await callRoute({
        client: { id: TEST_IDS.CLIENT_UUID, firstName: "Anna" },
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "we_miss_you",
          preferences: "Przemyt preferencji z body",
          allergies: "Przemyt alergii na lateks",
          notes: "Przemyt notatki wewnetrznej",
          appointmentNotes: "Przemyt notatki z wizyty",
        },
      });

      expect(status).toBe(200);
      for (const text of [system!, prompt!]) {
        expect(text).not.toContain("Przemyt");
        expect(text).not.toContain("lateks");
        expect(text).not.toMatch(/preferencj|alergi|notatk/i);
      }
      expect(prompt).toBe('Salon: "Test Salon" (salon kosmetyczny)\nKlient');
    });

    it("does not ask the model for client preferences in the system prompt", async () => {
      const { system } = await callRoute({});

      expect(system).not.toMatch(/preferencj/i);
      expect(system).toContain("Uwzglednij historie wizyt klienta");
    });

    it("selects only id and firstName for the client", async () => {
      await callRoute({});

      const selectArg = mockDbSelect.mock.calls[0]![0] as Record<string, unknown> | undefined;
      expect(selectArg).toBeDefined();
      expect(Object.keys(selectArg!).sort()).toEqual(["firstName", "id"]);
    });

    it("visit dates in the history are on the salon's calendar (TZ=UTC: 00:30 Warsaw, DST day)", async () => {
      vi.stubEnv("TZ", "UTC");
      // Proces naprawdę w UTC: 31.03 22:30Z to w UTC jeszcze 31 marca.
      expect(new Date("2026-03-31T22:30:00Z").getDate()).toBe(31);
      setupAuthenticatedPro();
      mockDbSelect.mockReturnValueOnce(chainMock([makeFullClient()]));
      mockDbSelect.mockReturnValueOnce(
        chainMock([
          { serviceName: "Manicure", startTime: new Date("2026-03-31T22:30:00Z"), status: "completed" },
          { serviceName: "Pedicure", startTime: new Date("2026-10-25T09:00:00Z"), status: "completed" },
        ]),
      );

      const { status } = await parseResponse(await POST(makeRequest()));

      expect(status).toBe(200);
      expect(sentRequest(model).prompt).toContain(
        "Ostatnie wizyty: 1.04.2026: Manicure (completed); 25.10.2026: Pedicure (completed)",
      );
    });

    it("sends only the salon line and the client label for a client without visits", async () => {
      const { status, prompt } = await callRoute({});

      expect(status).toBe(200);
      expect(prompt).toBe('Salon: "Test Salon" (salon kosmetyczny)\nKlient');
    });

    it("asks for the {imie} token when the client has a first name", async () => {
      const { system } = await callRoute({});

      expect(system).toContain("{imie}");
    });

    it("asks for no token and no first-name address when the client has no first name", async () => {
      const { system } = await callRoute({ client: makeFullClient({ firstName: "  " }) });

      expect(system).not.toContain("{imie}");
      expect(system).not.toMatch(/Zwroc sie do klienta po imieniu/);
    });

    it("puts the context field on one line", async () => {
      const { prompt } = await callRoute({
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "follow_up",
          context: "Koloryzacja wczoraj\nKlientka prosi o krotsza wizyte\r\n  Uwaga",
        },
      });

      expect(prompt).toMatch(
        /(^|\n)Dodatkowy kontekst: Koloryzacja wczoraj Klientka prosi o krotsza wizyte Uwaga(\n|$)/,
      );
    });
  });

  describe("first name inserted by the server", () => {
    it("replaces the token in the message", async () => {
      const { status, body } = await callRoute({
        modelText: modelJson("Droga {imie}, zapraszamy!", "Zapraszamy!"),
      });

      expect(status).toBe(200);
      expect(body.message).toBe("Droga Anna, zapraszamy!");
    });

    it("replaces every token in both fields", async () => {
      const { body } = await callRoute({
        modelText: modelJson(
          "{imie}, wszystkiego dobrego! {imie}, czekamy na Ciebie.",
          "{imie}, sto lat! Do zobaczenia, {imie}!",
        ),
      });

      expect(body.message).toBe("Anna, wszystkiego dobrego! Anna, czekamy na Ciebie.");
      expect(body.smsMessage).toBe("Anna, sto lat! Do zobaczenia, Anna!");
    });

    it("uses only the first word of a multi-word first name", async () => {
      const { body } = await callRoute({
        client: makeFullClient({ firstName: "Anna Maria" }),
        modelText: modelJson("Witaj {imie}!", "Witaj {imie}!"),
      });

      expect(body.message).toBe("Witaj Anna!");
      expect(body.smsMessage).toBe("Witaj Anna!");
    });

    it("removes the token with correct spacing when the client has no first name", async () => {
      const { body } = await callRoute({
        client: makeFullClient({ firstName: null }),
        modelText: modelJson(
          "Droga {imie}, zapraszamy! Witaj {imie}! Do zobaczenia {imie} w salonie.",
          "{imie}, sto lat!",
        ),
      });

      expect(body.message).toBe("Droga, zapraszamy! Witaj! Do zobaczenia w salonie.");
      expect(body.smsMessage).toBe("sto lat!");
      for (const text of [body.message as string, body.smsMessage as string]) {
        expect(text).not.toContain("{imie}");
        expect(text).not.toMatch(/ {2}/);
        expect(text).not.toMatch(/ [,!.?]/);
      }
    });

    it("replaces the token in the fallback when the answer is not JSON", async () => {
      const { status, body } = await callRoute({
        modelText: "Droga {imie}, tesknimy! Do zobaczenia, {imie}.",
      });

      expect(status).toBe(200);
      expect(body.message).toBe("Droga Anna, tesknimy! Do zobaczenia, Anna.");
      expect(body.smsMessage).toBe("Droga Anna, tesknimy! Do zobaczenia, Anna.");
    });

    it("applies the 160-character SMS limit after inserting a long first name", async () => {
      const longName = "Konstantynopolitanka";
      const sms = "{imie}, " + "x".repeat(150);
      expect(sms.length).toBeLessThanOrEqual(160);

      const { body } = await callRoute({
        client: makeFullClient({ firstName: longName }),
        modelText: modelJson("Wiadomosc", sms),
      });

      const smsOut = body.smsMessage as string;
      expect(smsOut.length).toBe(160);
      expect(smsOut.startsWith(`${longName}, `)).toBe(true);
      expect(smsOut.endsWith("...")).toBe(true);
    });
  });

  it("should return 401 when not authenticated", async () => {
    const authError = Response.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
    mockRequireProAI.mockResolvedValue(authError);
    mockIsProAIError.mockReturnValue(true);

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "birthday",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(401);
    expect(body.error).toBe("Unauthorized");
  });

  it("should return 403 when not on Pro plan", async () => {
    const planError = Response.json(
      {
        error: "Funkcje AI sa dostepne tylko w Planie Pro.",
        code: "PLAN_UPGRADE_REQUIRED",
      },
      { status: 403 },
    );
    mockRequireProAI.mockResolvedValue(planError);
    mockIsProAIError.mockReturnValue(true);

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "birthday",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(403);
    expect(body.code).toBe("PLAN_UPGRADE_REQUIRED");
  });

  it("should return 400 for invalid JSON body", async () => {
    setupAuthenticatedPro();

    const request = new Request(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: "not json",
        headers: { "Content-Type": "application/json" },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.error).toBe("Invalid JSON");
  });

  it("should return 400 for missing clientId", async () => {
    setupAuthenticatedPro();

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: { notificationType: "birthday" },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.error).toBe("Invalid request");
    expect(body.details).toBeDefined();
  });

  it("should return 400 for invalid clientId format", async () => {
    setupAuthenticatedPro();

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: { clientId: "not-a-uuid", notificationType: "birthday" },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.error).toBe("Invalid request");
  });

  it("should return 400 for invalid notificationType", async () => {
    setupAuthenticatedPro();

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "invalid_type",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.error).toBe("Invalid request");
  });

  it("should return 404 for non-existent client", async () => {
    setupAuthenticatedPro();

    // Client lookup returns empty
    mockDbSelect.mockReturnValueOnce(chainMock([]));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "birthday",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.error).toContain("Klient nie znaleziony");
  });

  it("should return personalized message for valid birthday request", async () => {
    setupAuthenticatedPro();

    const clientData = makeClientData();

    // 1st select: client lookup
    mockDbSelect.mockReturnValueOnce(chainMock([clientData]));
    // 2nd select: recent appointments
    mockDbSelect.mockReturnValueOnce(
      chainMock([
        {
          serviceName: "Manicure hybrydowy",
          startTime: new Date("2026-03-01T10:00:00Z"),
          status: "completed",
        },
      ]),
    );

    const aiResponse = {
      message:
        "Droga Anno, z okazji Twoich urodzin zyczymy Ci wszystkiego najlepszego! Zapraszamy na specjalny zabieg w naszym salonie ze znizka 20%.",
      smsMessage: "Anno, wszystkiego najlepszego! Zapraszamy na zabieg ze znizka 20%. Test Salon",
    };

    setModel(textModel(JSON.stringify(aiResponse)));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "birthday",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBeDefined();
    expect(body.smsMessage).toBeDefined();
    expect(typeof body.message).toBe("string");
    expect(typeof body.smsMessage).toBe("string");
  });

  it("should ensure SMS message is max 160 chars", async () => {
    setupAuthenticatedPro();

    const clientData = makeClientData();

    mockDbSelect.mockReturnValueOnce(chainMock([clientData]));
    mockDbSelect.mockReturnValueOnce(chainMock([]));

    // AI returns an smsMessage that exceeds 160 characters
    const longSms = "A".repeat(200);
    const aiResponse = {
      message: "Full message content",
      smsMessage: longSms,
    };

    setModel(textModel(JSON.stringify(aiResponse)));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "we_miss_you",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    // SMS should be truncated to 160 characters (157 chars + "...")
    expect((body.smsMessage as string).length).toBeLessThanOrEqual(160);
    expect((body.smsMessage as string).endsWith("...")).toBe(true);
  });

  it("should handle AI JSON parse failure gracefully", async () => {
    setupAuthenticatedPro();

    const clientData = makeClientData();

    mockDbSelect.mockReturnValueOnce(chainMock([clientData]));
    mockDbSelect.mockReturnValueOnce(chainMock([]));

    // AI returns non-JSON text
    setModel(textModel("Droga Anno, tesknimy za Toba! Zapraszamy ponownie."));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "we_miss_you",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    // The endpoint falls back to using the raw text for both message and sms
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBeDefined();
    expect(body.smsMessage).toBeDefined();
    // W logu bez treści odpowiedzi modelu.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("tesknimy");
  });

  it("should accept optional context field", async () => {
    setupAuthenticatedPro();

    const clientData = makeClientData();

    mockDbSelect.mockReturnValueOnce(chainMock([clientData]));
    mockDbSelect.mockReturnValueOnce(chainMock([]));

    const aiResponse = {
      message: "Follow-up po zabiegu koloryzacji.",
      smsMessage: "Anno, jak samopoczucie po koloryzacji? Zapraszamy!",
    };

    setModel(textModel(JSON.stringify(aiResponse)));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "follow_up",
          context: "Klientka miala koloryzacje wczoraj",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBeDefined();
    // Verify the model was called (context was built and passed)
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("should return 500 when AI returns empty response", async () => {
    setupAuthenticatedPro();

    const clientData = makeClientData();

    mockDbSelect.mockReturnValueOnce(chainMock([clientData]));
    mockDbSelect.mockReturnValueOnce(chainMock([]));

    setModel(textModel(""));

    const request = createMockRequest(
      "http://localhost:3000/api/ai/notifications/personalize",
      {
        method: "POST",
        body: {
          clientId: VALID_CLIENT_ID,
          notificationType: "birthday",
        },
      },
    );

    const response = await POST(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(500);
    expect(body.error).toContain("AI nie wygenerowalo wiadomosci");
  });
});
