/**
 * Kontrakt POST /api/client/appointments/[id]/review — body z UI
 * (src/app/(client)/appointments/[id]/_hooks/use-appointment-detail.ts):
 *   { rating: 1..5, comment: string | null }   // comment: trim() || null
 *
 * Przed poprawką schemat miał `comment: z.string().optional()`, więc ocena
 * bez komentarza (UI wysyła null) kończyła się 400 (req-5a).
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

/**
 * Moduł opinii jest zamrożony (`hardOff` w `src/lib/features.ts`). Logikę
 * opinii testujemy z flagą podmienioną na włączoną; osobny blok niżej
 * sprawdza zamrożenie zapisu i odczytu (404 przed sesją i bazą).
 */
const frozenState = vi.hoisted(() => ({ unfreezeReviews: true }));
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      frozenState.unfreezeReviews && key === "reviews" ? false : actual.isModuleFrozen(key),
  };
});

const mockSelect = vi.fn();
const mockInsertValues = vi.fn();
const mockReturning = vi.fn();
let selectQueue: unknown[][] = [];
/** Wynik INSERT: wiersze albo błąd (np. 23505 z indeksu reviews_appointment_id_uq). */
let insertResult: () => unknown[] = () => [{ id: "review-1" }];

/**
 * Wiersze w kształcie wybranych kolumn: `select({...})` / `returning({...})`
 * zwraca tylko klucze listy, bez listy — cały wiersz (jak Drizzle).
 */
function project(rows: unknown[], selection: unknown): unknown[] {
  if (!selection || typeof selection !== "object") return rows;
  const keys = Object.keys(selection);
  return rows.map((row) => Object.fromEntries(keys.map((k) => [k, (row as Record<string, unknown>)[k]])));
}

function chain(result: (returningSelection: unknown) => unknown[]) {
  const c: Record<string, unknown> = {};
  let returningSelection: unknown;
  for (const m of ["select", "from", "where", "limit"]) c[m] = vi.fn(() => c);
  c.returning = vi.fn((selection?: unknown) => {
    mockReturning(selection);
    returningSelection = selection;
    return c;
  });
  c.values = vi.fn((v: unknown) => {
    mockInsertValues(v);
    return c;
  });
  c.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) => {
    try {
      return resolve(result(returningSelection));
    } catch (e) {
      return reject(e);
    }
  };
  return c;
}

vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => {
      mockSelect(...args);
      return chain(() => project(selectQueue.shift() ?? [], args[0]));
    },
    insert: () => chain((returningSelection) => project(insertResult(), returningSelection)),
  },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn().mockResolvedValue({
    session: { user: { id: "client-user" } },
    user: { id: "client-user" },
  }),
  isAuthError: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/schema", () => {
  const table = (name: string) => new Proxy({}, { get: (_t, col) => `${name}.${String(col)}` });
  return { appointments: table("appointments"), reviews: table("reviews") };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET, POST } from "@/app/api/client/appointments/[id]/review/route";
import { isAuthError, requireAuth } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, DEMO_SALON_ID, DEMO_SALON_REVIEW_MESSAGE } from "@/lib/demo-salon";

const APPOINTMENT_ID = crypto.randomUUID();
const completedAppointment = {
  id: APPOINTMENT_ID,
  salonId: crypto.randomUUID(),
  employeeId: crypto.randomUUID(),
  clientId: crypto.randomUUID(),
  status: "completed",
};

async function post(body: unknown) {
  const req = createMockRequest(`http://localhost:3000/api/client/appointments/${APPOINTMENT_ID}/review`, {
    method: "POST",
    body,
  });
  return parseResponse(await POST(req, { params: Promise.resolve({ id: APPOINTMENT_ID }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  frozenState.unfreezeReviews = true;
  // 1) wizyta klienta (zakończona), 2) brak istniejącej opinii
  selectQueue = [[completedAppointment], []];
  insertResult = () => [{ id: "review-1" }];
});

describe("/api/client/appointments/[id]/review — moduł opinii zamrożony", () => {
  const DISABLED = {
    success: false,
    code: "MODULE_DISABLED",
    error: "Ta funkcja jest obecnie niedostępna.",
  };

  it("POST → 404 MODULE_DISABLED przed sesją i bazą, bez zapisu", async () => {
    frozenState.unfreezeReviews = false;

    const { status, body } = await post({ rating: 5, comment: null });

    expect(status).toBe(404);
    expect(body).toEqual(DISABLED);
    expect(requireAuth).not.toHaveBeenCalled();
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("GET → 404 MODULE_DISABLED przed sesją i bazą", async () => {
    frozenState.unfreezeReviews = false;

    const req = createMockRequest(
      `http://localhost:3000/api/client/appointments/${APPOINTMENT_ID}/review`
    );
    const { status, body } = await parseResponse(
      await GET(req, { params: Promise.resolve({ id: APPOINTMENT_ID }) })
    );

    expect(status).toBe(404);
    expect(body).toEqual(DISABLED);
    expect(requireAuth).not.toHaveBeenCalled();
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/appointments/[id]/review — autoryzacja (flaga włączona)", () => {
  it("401 bez sesji, bez odczytu i zapisu", async () => {
    vi.mocked(requireAuth).mockResolvedValueOnce(
      NextResponse.json({ success: false, error: "Brak autoryzacji" }, { status: 401 }) as never
    );
    vi.mocked(isAuthError).mockReturnValueOnce(true);

    const { status } = await post({ rating: 5, comment: null });

    expect(status).toBe(401);
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/appointments/[id]/review — kontrakt z UI", () => {
  it("200 dla oceny bez komentarza (UI wysyła comment: null)", async () => {
    const { status, body } = await post({ rating: 5, comment: null });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ rating: 5, comment: null }));
  });

  it("200 dla oceny z komentarzem", async () => {
    const { status } = await post({ rating: 4, comment: "Super fryzura" });
    expect(status).toBe(200);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ rating: 4, comment: "Super fryzura" }));
  });

  it.each([
    ["ocena 0", { rating: 0, comment: null }],
    ["ocena 6", { rating: 6, comment: null }],
    ["ocena ułamkowa", { rating: 4.5, comment: null }],
    ["komentarz za długi", { rating: 5, comment: "x".repeat(2001) }],
    ["komentarz liczbą", { rating: 5, comment: 42 }],
  ])("400 — %s, bez zapisu", async (_label, body) => {
    const { status } = await post(body);
    expect(status).toBe(400);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("404 dla cudzej lub nieistniejącej wizyty", async () => {
    selectQueue = [[]];
    const { status } = await post({ rating: 5, comment: null });
    expect(status).toBe(404);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/appointments/[id]/review — jedna opinia na wizytę", () => {
  const ALREADY_EXISTS = { success: false, error: "Opinia dla tej wizyty została już wystawiona" };

  it("409 z szybkiej ścieżki SELECT, bez INSERT", async () => {
    selectQueue = [[completedAppointment], [{ id: "existing-review" }]];
    const { status, body } = await post({ rating: 5, comment: null });
    expect(status).toBe(409);
    expect(body).toEqual(ALREADY_EXISTS);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("409 z tym samym komunikatem, gdy INSERT trafia w indeks unikalny (23505, wyścig)", async () => {
    insertResult = () => {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    };
    const { status, body } = await post({ rating: 5, comment: null });
    expect(status).toBe(409);
    expect(body).toEqual(ALREADY_EXISTS);
    expect(mockInsertValues).toHaveBeenCalledTimes(1);
  });

  it("409 także gdy 23505 jest w `cause` (opakowanie błędu przez sterownik/ORM)", async () => {
    insertResult = () => {
      throw new Error("Failed query", { cause: { code: "23505" } });
    };
    const { status, body } = await post({ rating: 5, comment: null });
    expect(status).toBe(409);
    expect(body).toEqual(ALREADY_EXISTS);
  });

  it("500 dla innego błędu INSERT (np. 23503), nie 409", async () => {
    insertResult = () => {
      throw Object.assign(new Error("foreign key violation"), { code: "23503" });
    };
    const { status, body } = await post({ rating: 5, comment: null });
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się dodać opinii" });
  });
});

describe("POST /api/client/appointments/[id]/review — salon demonstracyjny (409 DEMO_SALON)", () => {
  it("wizyta w salonie demo → 409 z komunikatem o opiniach, bez zapisu", async () => {
    selectQueue = [[{ ...completedAppointment, salonId: DEMO_SALON_ID }], []];

    const { status, body } = await post({ rating: 5, comment: "Prawdziwa opinia" });

    expect(status).toBe(409);
    expect(body).toEqual({ success: false, code: DEMO_SALON_CODE, error: DEMO_SALON_REVIEW_MESSAGE });
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("cudza wizyta w salonie demo → 404 (blokada demo nie zdradza istnienia wizyty)", async () => {
    selectQueue = [[]];

    const { status } = await post({ rating: 5, comment: null });

    expect(status).toBe(404);
  });

  it("kontrola: wizyta w zwykłym salonie → 200 jak dotąd", async () => {
    const { status } = await post({ rating: 5, comment: null });

    expect(status).toBe(200);
    expect(mockInsertValues).toHaveBeenCalledTimes(1);
  });
});

describe("/api/client/appointments/[id]/review — zestaw pól odpowiedzi (kryterium 19, U2)", () => {
  /** Pola renderowane przez sekcję opinii portalu (ReviewInfo). */
  const REVIEW_KEYS = ["comment", "createdAt", "id", "rating", "status"];
  /** Pełny wiersz reviews: id karty, salonu, pracownika i odpowiedź salonu poza portalem. */
  const fullReviewRow = {
    id: "review-1",
    salonId: completedAppointment.salonId,
    clientId: completedAppointment.clientId,
    employeeId: completedAppointment.employeeId,
    appointmentId: APPOINTMENT_ID,
    rating: 5,
    comment: "Super",
    ownerResponse: "Dziękujemy",
    ownerResponseAt: "2026-12-01T10:00:00.000Z",
    status: "pending",
    createdAt: "2026-12-01T09:00:00.000Z",
  };
  /** Pełny wiersz wizyty z notatką personelu. */
  const fullAppointmentRow = { ...completedAppointment, notes: "notatka personelu", bookedByUserId: "client-user" };

  it("POST: zapis zwraca tylko pola opinii z portalu, wizyta bez notatek personelu", async () => {
    selectQueue = [[fullAppointmentRow], []];
    insertResult = () => [fullReviewRow];

    const { status, body } = await post({ rating: 5, comment: "Super" });

    expect(status).toBe(200);
    expect(Object.keys(mockReturning.mock.calls[0]![0] as object).sort()).toEqual(REVIEW_KEYS);
    expect(Object.keys(body.data as object).sort()).toEqual(REVIEW_KEYS);
    expect(Object.keys(mockSelect.mock.calls[0]![0] as object).sort()).toEqual(
      ["clientId", "employeeId", "id", "salonId", "status"]
    );
    expect(Object.keys(mockSelect.mock.calls[1]![0] as object)).toEqual(["id"]);
    const serialized = JSON.stringify(body);
    for (const hidden of ["notatka personelu", "Dziękujemy", completedAppointment.clientId]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("GET: istniejąca opinia — tylko pola opinii z portalu, wizyta czytana tylko po id", async () => {
    selectQueue = [[fullAppointmentRow], [fullReviewRow]];

    const req = createMockRequest(`http://localhost:3000/api/client/appointments/${APPOINTMENT_ID}/review`);
    const { status, body } = await parseResponse<{ success: boolean; data: Record<string, unknown> }>(
      await GET(req, { params: Promise.resolve({ id: APPOINTMENT_ID }) })
    );

    expect(status).toBe(200);
    expect(Object.keys(mockSelect.mock.calls[0]![0] as object)).toEqual(["id"]);
    expect(Object.keys(mockSelect.mock.calls[1]![0] as object).sort()).toEqual(REVIEW_KEYS);
    expect(Object.keys(body.data).sort()).toEqual(REVIEW_KEYS);
    expect(body.data).toMatchObject({ id: "review-1", rating: 5, comment: "Super", status: "pending" });
    const serialized = JSON.stringify(body);
    for (const hidden of ["notatka personelu", "Dziękujemy", completedAppointment.clientId]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("GET: brak opinii — data null", async () => {
    selectQueue = [[fullAppointmentRow], []];

    const req = createMockRequest(`http://localhost:3000/api/client/appointments/${APPOINTMENT_ID}/review`);
    const { status, body } = await parseResponse(await GET(req, { params: Promise.resolve({ id: APPOINTMENT_ID }) }));

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: null });
  });

  it("GET: cudza lub nieistniejąca wizyta — 404, bez odczytu opinii", async () => {
    selectQueue = [[]];

    const req = createMockRequest(`http://localhost:3000/api/client/appointments/${APPOINTMENT_ID}/review`);
    const { status } = await parseResponse(await GET(req, { params: Promise.resolve({ id: APPOINTMENT_ID }) }));

    expect(status).toBe(404);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });
});
