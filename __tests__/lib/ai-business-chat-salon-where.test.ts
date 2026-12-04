/**
 * gatherSalonData (@/lib/ai/business/chat) — warunek salonu w WHERE.
 *
 * Odczyty idą przez jedno `forSalon(salonId).raw(...)` (jedna transakcja,
 * jedno ustawienie kontekstu RLS na bazie), a każde
 * z 11 zapytań ma dodatkowo w WHERE równość kolumny salonu z salonId
 * wołającego. Test bazy tego nie sprawdzi (RLS sam odcina cudze wiersze),
 * więc sprawdza to ten test: dla każdego zapytania osobno, z tabelą zapytania
 * rozpoznaną po `.from(...)`.
 *
 * Atrapy: `eq`/`and` zwracają węzły (zob. ./salon-where-conditions), schema
 * prawdziwa, surowe `db` bez metod.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => {
  interface Query {
    from: unknown;
    where: unknown[];
  }
  const queries: Query[] = [];
  const results: unknown[] = [];
  const tx = {
    select: () => {
      const query: Query = { from: undefined, where: [] };
      const result = results[queries.length] ?? [];
      queries.push(query);
      const chain: Record<string, unknown> = {};
      for (const step of ["innerJoin", "groupBy", "orderBy", "limit"]) {
        chain[step] = () => chain;
      }
      chain.from = (table: unknown) => {
        query.from = table;
        return chain;
      };
      chain.where = (w: unknown) => {
        query.where.push(w);
        return chain;
      };
      chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(
          resolve,
          reject,
        );
      return chain;
    },
  };
  const raw = vi.fn((fn: (t: typeof tx) => unknown) => fn(tx));
  const forSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return { salonId, raw };
  });
  return { queries, results, raw, forSalon };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => m.forSalon(salonId),
}));
// Surowe `db` bez metod: zapytanie z pominięciem `forSalon` nie trafi do atrapy.
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("drizzle-orm", async (importActual) => ({
  ...(await importActual<typeof import("drizzle-orm")>()),
  eq: (column: unknown, value: unknown) => ({ op: "eq", column, value }),
  and: (...conditions: unknown[]) => ({ op: "and", conditions }),
}));
vi.mock("ai", () => ({ streamText: vi.fn(), convertToModelMessages: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { gatherSalonData } from "@/lib/ai/business/chat";
import {
  appointments,
  clients,
  employees,
  products,
  reviews,
  salons,
  services,
} from "@/lib/schema";
import { expectSalonCondition, salonEqualities } from "./salon-where-conditions";

const SALON_A = "salon-A";
const SALON_B = "salon-B";

/** Okno 30 dni wizyt: `gte(appointments.startTime, thirtyDaysAgo)`. */
const LAST_30_DAYS = '"appointments"."start_time" >= $1';

/**
 * Zapytania w kolejności wykonania: nazwa (tabela/agregat), tabela z `from`,
 * kolumna salonu w WHERE (nazwy z bazy) i dozwolone fragmenty obok niej.
 */
const QUERIES: ReadonlyArray<{
  name: string;
  from: unknown;
  column: string;
  fragments?: readonly string[];
}> = [
  { name: "salon (nazwa i branża)", from: salons, column: "salons.id" },
  { name: "liczba klientów", from: clients, column: "clients.salon_id" },
  { name: "aktywni pracownicy", from: employees, column: "employees.salon_id" },
  { name: "aktywne usługi", from: services, column: "services.salon_id" },
  {
    name: "liczba wizyt z 30 dni",
    from: appointments,
    column: "appointments.salon_id",
    fragments: [LAST_30_DAYS],
  },
  {
    name: "wizyty według statusu",
    from: appointments,
    column: "appointments.salon_id",
    fragments: [LAST_30_DAYS],
  },
  {
    name: "najpopularniejsze usługi",
    from: appointments,
    column: "appointments.salon_id",
    fragments: [LAST_30_DAYS],
  },
  {
    name: "najaktywniejsi pracownicy",
    from: appointments,
    column: "appointments.salon_id",
    fragments: [LAST_30_DAYS],
  },
  {
    name: "średnia ocena opinii",
    from: reviews,
    column: "reviews.salon_id",
    fragments: ['"reviews"."rating" IS NOT NULL'],
  },
  {
    name: "produkty z niskim stanem",
    from: products,
    column: "products.salon_id",
    fragments: [
      'CAST("products"."quantity" AS numeric) <= COALESCE(CAST("products"."min_quantity" AS numeric), 5)',
    ],
  },
  {
    name: "przychód z ukończonych wizyt",
    from: appointments,
    column: "appointments.salon_id",
    fragments: [LAST_30_DAYS],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  m.queries.length = 0;
  m.results.length = 0;
  m.results.push(
    [{ name: "Salon Testowy", industryType: "hair_salon" }],
    [{ count: 10 }],
    [{ count: 3 }],
    [{ count: 5 }],
    [{ count: 20 }],
    [{ status: "completed", count: 18 }, { status: "cancelled", count: 2 }],
    [{ serviceName: "Strzyzenie", servicePrice: "80", count: 12 }],
    [{ firstName: "Ewa", lastName: "Nowak", count: 6 }],
    [{ avg: "4.5", count: 7 }],
    [],
    [{ total: "1440" }],
  );
});

describe("gatherSalonData — warunek salonu w każdym zapytaniu", () => {
  it("11 zapytań przez forSalon z salonId wołającego", async () => {
    const result = await gatherSalonData(SALON_A);

    expect(m.forSalon).toHaveBeenCalledTimes(1);
    expect(m.forSalon).toHaveBeenCalledWith(SALON_A);
    expect(m.queries).toHaveLength(QUERIES.length);
    expect(result.salonName).toBe("Salon Testowy");
    expect(result.data).toContain("- Przychód z ukończonych wizyt: 1440.00 PLN");
  });

  it.each(QUERIES.map((q, index) => ({ ...q, index })))(
    "$name: WHERE $column = salonId wołającego",
    async ({ index, from, column, fragments }) => {
      await gatherSalonData(SALON_A);

      const query = m.queries[index];
      expect(query?.from).toBe(from);
      expect(query?.where).toHaveLength(1);
      expectSalonCondition(query?.where[0], column, SALON_A, { allowedFragments: fragments ?? [] });
    },
  );

  it("jedna transakcja: forSalon i raw dokładnie raz, w niej wszystkie 11 zapytań", async () => {
    await gatherSalonData(SALON_A);

    expect(m.forSalon).toHaveBeenCalledTimes(1);
    // `tx` istnieje tylko w callbacku `raw`, a surowe `db` nie ma metod:
    // jedno wywołanie `raw` i 11 zapytań = wszystkie w tej jednej transakcji.
    expect(m.raw).toHaveBeenCalledTimes(1);
    expect(m.queries).toHaveLength(QUERIES.length);
  });

  it("inny wołający (salon B): każde zapytanie z salonem B, bez salonu A", async () => {
    await gatherSalonData(SALON_B);

    expect(m.queries).toHaveLength(QUERIES.length);
    QUERIES.forEach(({ column, fragments }, index) => {
      expectSalonCondition(m.queries[index]?.where[0], column, SALON_B, {
        allowedFragments: fragments ?? [],
      });
    });
    const values = m.queries.flatMap((q) => q.where.flatMap(salonEqualities)).map((e) => e.value);
    expect(values).not.toContain(SALON_A);
  });

  it("błąd jednego z agregatów: komunikat o braku danych, bez wyjątku", async () => {
    m.results[3] = new Error("db down");

    const result = await gatherSalonData(SALON_A);

    expect(result.salonName).toBe("Salon");
    expect(result.data).toBe("Nie udało się pobrać danych salonu. Proszę spróbować ponownie.");
  });
});
