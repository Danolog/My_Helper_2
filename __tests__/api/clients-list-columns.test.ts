/**
 * GET /api/clients — kontrakt pól listy klientów (minimalizacja danych).
 *
 * Lista klientów (kartoteka, wybór klienta w oknach wizyty, rezerwacji i
 * listy oczekujących) wysyła do przeglądarki wyłącznie jawne kolumny. Atrapa
 * bazy zwraca dokładnie te klucze, które trasa wybrała w select (jak
 * Postgres), a wiersz źródłowy ma wypełnione wszystkie pola wrażliwe — gdyby
 * trasa wróciła do całego wiersza `clients`, powód blokady, zgoda na dane o
 * zdrowiu, urodziny i ustawienia zadatku trafiłyby do odpowiedzi i testy by
 * to wykazały.
 *
 * Role: właściciel i recepcja — ten sam zestaw pól; pracownik 403. Do tego
 * 401, 404 i 500 (trasa nie zwraca 400: parametry filtrów nie mają schematu).
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SALON_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";

type Ctx = { salonId: string; role: "owner" | "receptionist" | "employee"; employeeId: string | null; userId: string };
type Selection = Record<string, unknown>;
type FullRow = Record<string, unknown>;

const h = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getSalonContext: vi.fn(),
  forSalon: vi.fn(),
  select: vi.fn(),
  where: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  rows: [] as Record<string, unknown>[],
  fail: null as Error | null,
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: () => h.requireAuth(),
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: () => h.getSalonContext(),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

/** Wiersz tak, jak zwróciłby go Postgres dla danego select: tylko wybrane klucze. */
function project(selection: Selection, row: FullRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, columns] of Object.entries(selection)) {
    const source = row[key];
    const isColumnGroup = columns !== null && typeof columns === "object" && columns.constructor === Object;
    if (!isColumnGroup) {
      out[key] = source ?? null;
      continue;
    }
    out[key] =
      source == null
        ? null
        : Object.fromEntries(
            Object.keys(columns as Record<string, unknown>).map((column) => [
              column,
              (source as Record<string, unknown>)[column] ?? null,
            ])
          );
  }
  return out;
}

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    h.forSalon(salonId);
    return {
      raw: (fn: (tx: unknown) => unknown) =>
        fn({
          select: (selection: Selection) => {
            h.select(selection);
            const chain: Record<string, unknown> = {};
            for (const m of ["from", "leftJoin", "innerJoin", "limit", "orderBy", "groupBy"]) {
              chain[m] = () => chain;
            }
            chain.where = (condition: unknown) => {
              h.where(condition);
              return chain;
            };
            // Podzapytanie ostatniej wizyty: kolumny jak w selekcji podzapytania.
            chain.as = () => selection;
            chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              h.fail ? reject(h.fail) : resolve(h.rows.map((r) => project(selection, r)));
            return chain;
          },
        }),
    };
  },
}));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { GET } from "@/app/api/clients/route";

/** Warunek WHERE głównego zapytania (ostatnie where) jako SQL z parametrami. */
function lastWhere(): { sql: string; params: unknown[] } {
  const condition = h.where.mock.calls.at(-1)?.[0] as SQL | undefined;
  if (!condition) throw new Error("zapytanie bez WHERE");
  return new PgDialect().sqlToQuery(condition);
}

// --- Dozwolone pola (kontrakt) ---------------------------------------------

const LIST_KEYS = [
  "allergies",
  "createdAt",
  "email",
  "favoriteEmployeeId",
  "firstName",
  "id",
  "lastName",
  "lastVisit",
  "notes",
  "phone",
];

// --- Wiersz źródłowy z kompletem pól wrażliwych ----------------------------

const FULL_CLIENT = {
  id: CLIENT_ID,
  salonId: SALON_ID,
  firstName: "Anna",
  lastName: "Test",
  phone: "+48000600701",
  email: "anna@example.com",
  notes: "notatka o kliencie",
  preferences: "kawa bez cukru",
  allergies: "lateks",
  healthDataConsentAt: new Date("2026-11-01T00:00:00.000Z"),
  healthDataConsentBy: "user-consent-owner",
  blockedAt: new Date("2026-11-02T00:00:00.000Z"),
  blockedBy: "user-block-owner",
  blockNote: "trzy nieobecności",
  favoriteEmployeeId: EMPLOYEE_ID,
  birthday: "1990-05-05",
  requireDeposit: true,
  depositType: "fixed",
  depositValue: "50.00",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-06T06:06:06.000Z"),
};
const LAST_VISIT = "2026-11-20 10:00:00+00";
const FULL_ROW = { client: FULL_CLIENT, lastVisit: LAST_VISIT };

const OWNER: Ctx = { salonId: SALON_ID, role: "owner", employeeId: null, userId: "user-owner" };
const RECEPTION: Ctx = { salonId: SALON_ID, role: "receptionist", employeeId: null, userId: "user-reception" };
const EMPLOYEE: Ctx = { salonId: SALON_ID, role: "employee", employeeId: EMPLOYEE_ID, userId: "user-employee-1" };

async function list(query = "") {
  const res = await GET(new Request(`http://localhost:3000/api/clients${query}`));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.fail = null;
  h.rows = [FULL_ROW];
  h.requireAuth.mockResolvedValue({ user: { id: "user-owner" }, session: {} });
  h.getSalonContext.mockResolvedValue(OWNER);
});

describe.each([
  ["właściciel", OWNER],
  ["recepcja", RECEPTION],
])("GET /api/clients — pola listy (%s)", (_label, ctx) => {
  beforeEach(() => {
    h.getSalonContext.mockResolvedValue(ctx);
  });

  it("klient ma dokładnie dozwolone pola", async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.count).toBe(1);
    const [item] = body.data as Record<string, unknown>[];
    expect(Object.keys(item!).sort()).toEqual(LIST_KEYS);
  });

  it("bez blokady, zgody na dane o zdrowiu, urodzin, preferencji, zadatku i salonu", async () => {
    const { body } = await list();
    const [item] = body.data as Record<string, unknown>[];
    for (const key of [
      "salonId",
      "preferences",
      "healthDataConsentAt",
      "healthDataConsentBy",
      "blockedAt",
      "blockedBy",
      "blockNote",
      "birthday",
      "requireDeposit",
      "depositType",
      "depositValue",
      "updatedAt",
    ]) {
      expect(item).not.toHaveProperty(key);
    }
    // Ciąg całej odpowiedzi: żadna wartość wrażliwa nie wychodzi pod inną nazwą.
    const raw = JSON.stringify(body);
    for (const secret of [
      "kawa bez cukru",
      "trzy nieobecności",
      "user-block-owner",
      "user-consent-owner",
      "1990-05-05",
      "50.00",
      "fixed",
      "2026-11-01",
      "2026-11-02",
      "2026-06-06",
      SALON_ID,
    ]) {
      expect(raw).not.toContain(secret);
    }
  });

  it("pola używane przez ekrany mają wartości z wiersza", async () => {
    const { body } = await list();
    const [item] = body.data as Record<string, unknown>[];
    expect(item).toEqual({
      id: CLIENT_ID,
      firstName: "Anna",
      lastName: "Test",
      phone: "+48000600701",
      email: "anna@example.com",
      notes: "notatka o kliencie",
      allergies: "lateks",
      favoriteEmployeeId: EMPLOYEE_ID,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastVisit: LAST_VISIT,
    });
  });
});

describe("GET /api/clients — zapytanie", () => {
  it("select klienta to jawna lista kolumn (nie cały wiersz clients)", async () => {
    await list();
    const main = h.select.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(Object.keys(main).sort()).toEqual(["client", "lastVisit"]);
    const columns = main.client as Record<string, unknown>;
    expect(columns.constructor).toBe(Object);
    expect(Object.keys(columns).sort()).toEqual(LIST_KEYS.filter((k) => k !== "lastVisit"));
  });

  it("salon z sesji: forSalon i warunek salon_id", async () => {
    await list("?salonId=99999999-9999-4999-8999-999999999999");
    expect(h.forSalon).toHaveBeenCalledWith(SALON_ID);
    expect(h.forSalon).not.toHaveBeenCalledWith("99999999-9999-4999-8999-999999999999");
    const { sql, params } = lastWhere();
    expect(sql).toContain('"clients"."salon_id" = $1');
    expect(params[0]).toBe(SALON_ID);
  });

  it("filtr hasAllergies=true: warunek allergies is not null", async () => {
    await list("?hasAllergies=true");
    expect(lastWhere().sql).toContain('"clients"."allergies" is not null');
  });

  it("klient bez alergii, notatek i wizyt: null w polach, te same klucze", async () => {
    h.rows = [{ client: { ...FULL_CLIENT, allergies: null, notes: null, favoriteEmployeeId: null }, lastVisit: null }];
    const { status, body } = await list();
    expect(status).toBe(200);
    const [item] = body.data as Record<string, unknown>[];
    expect(Object.keys(item!).sort()).toEqual(LIST_KEYS);
    expect(item).toMatchObject({ allergies: null, notes: null, favoriteEmployeeId: null, lastVisit: null });
  });

  it("pusta kartoteka: 200 z pustą listą", async () => {
    h.rows = [];
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: [], count: 0 });
  });
});

describe("GET /api/clients — odmowy i błędy", () => {
  it("401 bez sesji: bez kontekstu salonu i bez zapytania", async () => {
    h.requireAuth.mockResolvedValue(
      NextResponse.json({ success: false, error: "Wymagane logowanie" }, { status: 401 })
    );
    const { status, body } = await list();
    expect(status).toBe(401);
    expect(body.success).toBe(false);
    expect(h.getSalonContext).not.toHaveBeenCalled();
    expect(h.select).not.toHaveBeenCalled();
  });

  it("403 dla pracownika: bez zapytania i bez danych klientów", async () => {
    h.getSalonContext.mockResolvedValue(EMPLOYEE);
    const { status, body } = await list();
    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: "Brak uprawnień" });
    expect(h.forSalon).not.toHaveBeenCalled();
    expect(h.select).not.toHaveBeenCalled();
  });

  it("404 bez salonu w sesji: bez zapytania", async () => {
    h.getSalonContext.mockResolvedValue(null);
    const { status, body } = await list();
    expect(status).toBe(404);
    expect(body).toEqual({ success: false, error: "Salon not found" });
    expect(h.select).not.toHaveBeenCalled();
  });

  it("500 przy błędzie bazy: komunikat bez szczegółów błędu", async () => {
    h.fail = new Error("Failed query: select ... params: Anna,+48000600701");
    const { status, body } = await list();
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to fetch clients" });
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });
});
