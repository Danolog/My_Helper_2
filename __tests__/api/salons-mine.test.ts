/**
 * GET /api/salons/mine — salon zalogowanej osoby (właścicielka albo personel).
 *
 * PR-8b (Ethan E-3): w odpowiedzi dochodzi `createdAt` (data założenia salonu
 * dla kafelka „Przeprowadzka” na ekranie „Dziś”). Warunek lekkiego procesu:
 * test sprawdza obecność pola i to, że odpowiedź dla recepcji i pracownika
 * poza nowym polem się nie zmienia. Trasa nie rozróżnia ról, więc wszystkie
 * trzy role dostają ten sam kształt.
 *
 * Atrapa bazy odwzorowuje projekcję `select({...})`: zwraca tylko kolumny,
 * o które trasa prosi, z wiersza, który ma też pola niepubliczne (ownerId,
 * settingsJson, updatedAt) — ich brak w odpowiedzi to dowód projekcji.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseResponse } from "./helpers";

const SALON_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CREATED_AT = new Date("2026-12-01T09:30:00.000Z");

const state = vi.hoisted(() => ({
  authError: null as Response | null,
  ctx: null as { salonId: string; role: string; userId: string } | null,
  rows: [] as Record<string, unknown>[],
  dbError: null as unknown,
  selectCalls: 0,
  whereArgs: [] as unknown[],
  forSalonIds: [] as string[],
}));

vi.mock("drizzle-orm", () => ({
  eq: (...args: unknown[]) => ({ type: "eq", args }),
  // `settingsJson->>'<klucz>'`: atrapa projekcji czyta pole wiersza o nazwie klucza (nip, sellerLegalName).
  sql: (strings: TemplateStringsArray) => `salons.${strings.join("").split("'")[1]}`,
}));

vi.mock("@/lib/schema", () => ({
  salons: new Proxy({}, { get: (_t, col) => (typeof col === "symbol" ? undefined : `salons.${String(col)}`) }),
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => state.authError ?? { user: { id: "user-1" }, session: { id: "s-1" } },
  isAuthError: (r: unknown) => r instanceof Response,
}));

vi.mock("@/lib/salon-context", () => ({ getSalonContext: async () => state.ctx }));

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

// Atrapa klienta transakcji: odwzorowuje projekcję `select({...})` jak dawna atrapa bazy.
const tx = vi.hoisted(() => ({
  select: (cols: Record<string, string>) => {
    state.selectCalls += 1;
    return {
      from: () => ({
        where: (condition: unknown) => {
          state.whereArgs.push(condition);
          return {
            limit: async () => {
              if (state.dbError) throw state.dbError;
              return state.rows.map((row) =>
                Object.fromEntries(Object.entries(cols).map(([key, column]) => [key, row[column.split(".")[1]!]])),
              );
            },
          };
        },
      }),
    };
  },
}));

// Odczyt bramą salonu: forSalon(id z sesji).raw(tx => tx.select(...)). Atrapa zapisuje id bramy.
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    state.forSalonIds.push(salonId);
    return { raw: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx), salonId };
  },
}));

// Surowe db nie jest już używane: atrapa rzuca, gdyby trasa wróciła do odczytu bez bramy.
vi.mock("@/lib/db", () => ({
  get db() {
    throw new Error("salons/mine: odczyt bez forSalon");
  },
}));

const { GET } = await import("@/app/api/salons/mine/route");

/** Wiersz tabeli `salons` z polami, których trasa nie może oddać. */
const SALON_ROW = {
  id: SALON_ID,
  name: "Pracownia",
  phone: "+48600700800",
  email: "salon@example.com",
  address: "ul. Krótka 1",
  city: "Szczecin",
  district: "Pogodno",
  industryType: "beauty",
  slug: "pracownia",
  createdAt: CREATED_AT,
  ownerId: "user-owner",
  settingsJson: { secret: true, nip: "1234563218", sellerLegalName: "Anna Kowalska Pracownia" },
  nip: "1234563218",
  sellerLegalName: "Anna Kowalska Pracownia",
  updatedAt: new Date("2026-12-04T10:00:00.000Z"),
};

/** Odpowiedź sprzed PR-8b (bez `createdAt`) — niezmieniona dla każdej roli. */
const SALON_BEFORE_PR8B = {
  id: SALON_ID,
  name: "Pracownia",
  phone: "+48600700800",
  email: "salon@example.com",
  address: "ul. Krótka 1",
  // Miasto i dzielnica (migracja 0037): ten sam kształt dla każdej roli, jak adres.
  city: "Szczecin",
  district: "Pogodno",
  industryType: "beauty",
  slug: "pracownia",
};

beforeEach(() => {
  state.authError = null;
  state.ctx = null;
  state.rows = [SALON_ROW];
  state.dbError = null;
  state.selectCalls = 0;
  state.whereArgs = [];
  state.forSalonIds = [];
});

describe("GET /api/salons/mine", () => {
  it("401 bez sesji: odpowiedź bramki, bez zapytania do bazy", async () => {
    state.authError = NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(state.selectCalls).toBe(0);
  });

  it("właścicielka: salon z datą założenia (createdAt, ISO)", async () => {
    state.ctx = { salonId: SALON_ID, role: "owner", userId: "user-owner" };
    const { status, body } = await parseResponse<{ success: boolean; salon: Record<string, unknown> }>(await GET());
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.salon.createdAt).toBe(CREATED_AT.toISOString());
  });

  it.each(["owner", "receptionist", "employee"] as const)(
    "%s: poza nowym polem createdAt odpowiedź bez zmian, bez pól niepublicznych",
    async (role) => {
      state.ctx = { salonId: SALON_ID, role, userId: `user-${role}` };
      const { status, body } = await parseResponse<{ success: boolean; salon: Record<string, unknown> }>(await GET());
      expect(status).toBe(200);
      // NIP i pełna nazwa firmy (dane sprzedawcy bonów) tylko dla właścicielki; personel bez zmian.
      const { createdAt, nip, sellerLegalName, ...rest } = body.salon;
      expect(createdAt).toBe(CREATED_AT.toISOString());
      expect(nip).toBe(role === "owner" ? "1234563218" : undefined);
      expect(sellerLegalName).toBe(role === "owner" ? "Anna Kowalska Pracownia" : undefined);
      expect(rest).toEqual(SALON_BEFORE_PR8B);
      const extra = role === "owner" ? ["createdAt", "nip", "sellerLegalName"] : ["createdAt"];
      expect(Object.keys(body.salon).sort()).toEqual([...Object.keys(SALON_BEFORE_PR8B), ...extra].sort());
      expect(body.salon).not.toHaveProperty("ownerId");
      expect(body.salon).not.toHaveProperty("settingsJson");
      expect(body.salon).not.toHaveProperty("updatedAt");
    },
  );

  it("zapytanie filtruje po salonie z kontekstu sesji, nie po innym", async () => {
    state.ctx = { salonId: SALON_ID, role: "owner", userId: "user-owner" };
    await GET();
    expect(state.whereArgs).toEqual([{ type: "eq", args: ["salons.id", SALON_ID] }]);
    // Brama salonu z tym samym id co filtr (kontekst RLS = salon z sesji).
    expect(state.forSalonIds).toEqual([SALON_ID]);
  });

  it("brak salonu dla konta: salon null, bez zapytania do bazy", async () => {
    state.ctx = null;
    const { status, body } = await parseResponse<{ success: boolean; salon: unknown }>(await GET());
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, salon: null });
    expect(state.selectCalls).toBe(0);
    expect(state.forSalonIds).toEqual([]);
  });

  it("kontekst jest, wiersza nie ma: salon null", async () => {
    state.ctx = { salonId: SALON_ID, role: "owner", userId: "user-owner" };
    state.rows = [];
    const { body } = await parseResponse<{ success: boolean; salon: unknown }>(await GET());
    expect(body).toEqual({ success: true, salon: null });
  });

  it("błąd bazy: 500 z komunikatem, bez szczegółów błędu", async () => {
    state.ctx = { salonId: SALON_ID, role: "owner", userId: "user-owner" };
    state.dbError = new Error("connection reset");
    const { status, body } = await parseResponse<{ success: boolean; error: string }>(await GET());
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się pobrać salonu" });
  });
});