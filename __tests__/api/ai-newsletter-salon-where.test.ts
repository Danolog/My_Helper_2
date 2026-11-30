/**
 * ai/content/newsletter — warunek salonu w WHERE odczytów.
 *
 * POST: trzy odczyty (salon, usługi, promocje) idą przez
 * `forSalon(salonId).raw(...)` (RLS na bazie) — salon i usługi w jednej
 * transakcji, promocje w osobnej — i mają dodatkowo w WHERE
 * równość kolumny salonu z salonem z bramki. GET (lista zapisanych
 * newsletterów): jeden odczyt z równością `newsletters.salon_id` z salonem
 * zalogowanego użytkownika. Test bazy tego nie sprawdzi (RLS sam odcina cudze wiersze), więc
 * sprawdza to ten test: dla każdego odczytu osobno, z tabelą rozpoznaną po
 * `.from(...)`.
 *
 * Moduł newsletterów jest zamrożony (`hardOff` w `src/lib/features.ts`):
 * test podmienia flagę na włączoną. Bramka, logowanie, salon użytkownika
 * i zapis zużycia mockowane,
 * prawdziwe `generateText` z `MockLanguageModelV2`, `fetch` rzuca błąd.
 * Atrapy: `eq`/`and` zwracają węzły (zob. ../lib/salon-where-conditions),
 * schema prawdziwa, surowe `db` bez metod.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";
import { createMockRequest } from "./helpers";
import { sentRequest, textModel } from "./ai-text-model";

const m = vi.hoisted(() => {
  interface Query {
    from: unknown;
    where: unknown[];
    /** Numer wywołania `raw` (transakcji), w którym poszło zapytanie. */
    txId: number;
  }
  const queries: Query[] = [];
  /** Wyniki zapytań w kolejności wykonania (wspólna kolejka dla wszystkich tx). */
  const results: Array<unknown | Error> = [];
  const next = () => {
    const r = results.shift();
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  let txCount = 0;
  const makeTx = (txId: number) => ({
    select: () => {
      const query: Query = { from: undefined, where: [], txId };
      queries.push(query);
      const chain: Record<string, unknown> = {};
      chain.from = (table: unknown) => {
        query.from = table;
        return chain;
      };
      chain.where = (w: unknown) => {
        query.where.push(w);
        return chain;
      };
      chain.orderBy = () => chain;
      chain.limit = () => next();
      chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        next().then(resolve, reject);
      return chain;
    },
  });
  const raw = vi.fn((fn: (tx: unknown) => unknown) => fn(makeTx(++txCount)));
  const forSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return { salonId, raw };
  });
  return {
    queries,
    results,
    resetTx: () => {
      txCount = 0;
    },
    raw,
    forSalon,
    requireProAI: vi.fn(),
    requireAuth: vi.fn(),
    getUserSalonId: vi.fn(),
    trackAIUsage: vi.fn(),
    getChatModel: vi.fn(),
  };
});

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "newsletters" ? false : actual.isModuleFrozen(key),
  };
});
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => m.forSalon(salonId),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("drizzle-orm", async (importActual) => ({
  ...(await importActual<typeof import("drizzle-orm")>()),
  eq: (column: unknown, value: unknown) => ({ op: "eq", column, value }),
  and: (...conditions: unknown[]) => ({ op: "and", conditions }),
}));
vi.mock("@/lib/ai/helpers", () => ({
  requireProAI: (...a: unknown[]) => m.requireProAI(...a),
  isProAIError: (r: unknown) => r instanceof Response,
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof Response,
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
import { logger } from "@/lib/logger";
import { newsletters, promotions, salons, services } from "@/lib/schema";
import { expectSalonCondition, salonEqualities } from "../lib/salon-where-conditions";

const SALON_A = "salon-A";
const SALON_B = "salon-B";

const SALON_ROW = {
  name: "Salon Testowy",
  industryType: "hair_salon",
  address: "ul. Testowa 1",
  phone: "000000000",
};
const SERVICES = [{ name: "Strzyzenie", basePrice: "80" }];
const PROMOS = [{ name: "Jesien", type: "percentage", value: "10" }];

/** Odczyty POST w kolejności wykonania: nazwa, tabela z `from`, kolumna salonu. */
const READS = [
  { name: "salon", from: salons, column: "salons.id" },
  { name: "aktywne usługi", from: services, column: "services.salon_id" },
  { name: "aktywne promocje", from: promotions, column: "promotions.salon_id" },
] as const;

let model: MockLanguageModelV2;

/** POST z salonem B w ciele żądania — trasa ma go zignorować. */
function post() {
  return POST(
    createMockRequest("http://localhost/api/ai/content/newsletter", {
      method: "POST",
      body: { topic: "Nowosci", salonId: SALON_B },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  m.queries.length = 0;
  m.results.length = 0;
  m.resetTx();
  vi.stubEnv("GOOGLE_VERTEX_PROJECT", "test-project");
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("sieć zablokowana w testach");
    }),
  );
  m.requireProAI.mockResolvedValue({ salonId: SALON_A });
  m.requireAuth.mockResolvedValue({ userId: "user-A" });
  m.getUserSalonId.mockResolvedValue(SALON_A);
  m.trackAIUsage.mockResolvedValue(undefined);
  model = textModel("TEMAT: Nowosci\n\nTresc newslettera.");
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST newsletter — warunek salonu w każdym odczycie", () => {
  it("salon, usługi i promocje przez forSalon z salonem z bramki", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);

    const res = await post();

    expect(res.status).toBe(200);
    // Salon i usługi w jednej transakcji, promocje w drugiej.
    expect(m.forSalon).toHaveBeenCalledTimes(2);
    for (const [salonId] of m.forSalon.mock.calls) expect(salonId).toBe(SALON_A);
    expect(m.queries.map((q) => q.from)).toEqual(READS.map((r) => r.from));
  });

  it.each(READS.map((r, index) => ({ ...r, index })))(
    "$name: WHERE $column = salon z bramki",
    async ({ index, from, column }) => {
      m.results.push([SALON_ROW], SERVICES, PROMOS);

      await post();

      const query = m.queries[index];
      expect(query?.from).toBe(from);
      expect(query?.where).toHaveLength(1);
      expectSalonCondition(query?.where[0], column, SALON_A);
    },
  );

  it("salon i usługi: forSalon raz, oba odczyty w tej samej transakcji; promocje osobno", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);

    await post();

    expect(m.forSalon).toHaveBeenCalledTimes(2);
    expect(m.raw).toHaveBeenCalledTimes(2);
    expect(m.queries.map((q) => [q.from, q.txId])).toEqual([
      [salons, 1],
      [services, 1],
      [promotions, 2],
    ]);
  });

  it("salon B z ciała żądania nie trafia do żadnego warunku", async () => {
    m.results.push([SALON_ROW], SERVICES, PROMOS);

    await post();

    const values = m.queries.flatMap((q) => q.where.flatMap(salonEqualities)).map((e) => e.value);
    expect(values).not.toContain(SALON_B);
  });

  it("błąd odczytu usług: dane salonu zostają, promocje nieczytane", async () => {
    m.results.push([SALON_ROW], new Error("services down"));

    const res = await post();

    expect(res.status).toBe(200);
    expect(m.queries.map((q) => q.from)).toEqual([salons, services]);
    // Błąd usług przerywa wspólną transakcję; promocje nie startują.
    expect(m.forSalon).toHaveBeenCalledTimes(1);
    const { prompt } = sentRequest(model);
    expect(prompt).toContain('Salon: "Salon Testowy" (salon fryzjerski)');
    expect(prompt).toContain("Adres: ul. Testowa 1");
    expect(prompt).not.toContain("Dostepne uslugi");
    expect(prompt).not.toContain("Aktywne promocje");
  });
});

describe("GET newsletter — lista z warunkiem salonu", () => {
  const SAVED = [{ id: "nl-1", salonId: SALON_A, subject: "Jesien", content: "Tresc" }];

  it("jeden odczyt przez forSalon: WHERE newsletters.salon_id = salon użytkownika", async () => {
    m.results.push(SAVED);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ newsletters: SAVED });
    expect(m.forSalon).toHaveBeenCalledTimes(1);
    expect(m.forSalon).toHaveBeenCalledWith(SALON_A);
    expect(m.queries).toHaveLength(1);
    expect(m.queries[0]?.from).toBe(newsletters);
    expect(m.queries[0]?.where).toHaveLength(1);
    expectSalonCondition(m.queries[0]?.where[0], "newsletters.salon_id", SALON_A);
  });

  it("inny użytkownik (salon B): warunek z salonem B, bez salonu A", async () => {
    m.getUserSalonId.mockResolvedValue(SALON_B);
    m.results.push([]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(m.forSalon).toHaveBeenCalledWith(SALON_B);
    expectSalonCondition(m.queries[0]?.where[0], "newsletters.salon_id", SALON_B);
    const values = salonEqualities(m.queries[0]?.where[0]).map((e) => e.value);
    expect(values).not.toContain(SALON_A);
  });

  it("401 bez logowania: bez odczytu", async () => {
    m.requireAuth.mockResolvedValue(Response.json({ error: "Unauthorized" }, { status: 401 }));

    const res = await GET();

    expect(res.status).toBe(401);
    expect(m.getUserSalonId).not.toHaveBeenCalled();
    expect(m.forSalon).not.toHaveBeenCalled();
  });

  it("404 bez salonu użytkownika: bez odczytu", async () => {
    m.getUserSalonId.mockResolvedValue(null);

    const res = await GET();

    expect(res.status).toBe(404);
    expect(m.forSalon).not.toHaveBeenCalled();
  });

  it("500 przy błędzie odczytu, z wpisem w logu", async () => {
    m.results.push(new Error("db down"));

    const res = await GET();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Blad podczas pobierania newsletterow" });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
