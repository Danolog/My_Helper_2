/**
 * GET /api/appointments — kontrakt pól listy wizyt (minimalizacja danych).
 *
 * Lista wizyt (kalendarz, pulpit) wysyła do przeglądarki wyłącznie jawne
 * kolumny. Atrapa bazy zwraca dokładnie te klucze, które trasa wybrała w
 * select (jak Postgres), a wiersze źródłowe mają wypełnione wszystkie pola
 * wrażliwe — gdyby trasa wróciła do całych wierszy (`appointments`,
 * `clients`, `employees`), telefon, e-mail, prowizja i reszta trafiłyby
 * do odpowiedzi i testy by to wykazały.
 *
 * Role: właściciel, recepcja, pracownik — ten sam zestaw pól. Do tego 401,
 * 404, 400 i 500.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SALON_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "44444444-4444-4444-8444-444444444444";
const APPOINTMENT_ID = "55555555-5555-4555-8555-555555555555";

type Ctx = { salonId: string; role: "owner" | "receptionist" | "employee"; employeeId: string | null; userId: string };
type Selection = Record<string, Record<string, unknown>>;
type FullRow = Record<string, Record<string, unknown> | null>;

const h = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getSalonContext: vi.fn(),
  select: vi.fn(),
  where: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  rows: [] as Record<string, Record<string, unknown> | null>[],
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
    out[key] =
      source == null
        ? null
        : Object.fromEntries(Object.keys(columns).map((column) => [column, source[column] ?? null]));
  }
  return out;
}

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({
    raw: (fn: (tx: unknown) => unknown) =>
      fn({
        select: (selection: Selection) => {
          h.select(selection);
          const chain: Record<string, unknown> = {};
          for (const m of ["from", "leftJoin", "innerJoin", "limit", "orderBy"]) {
            chain[m] = () => chain;
          }
          chain.where = (condition: unknown) => {
            h.where(condition);
            return chain;
          };
          chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            h.fail ? reject(h.fail) : resolve(h.rows.map((r) => project(selection, r as FullRow)));
          return chain;
        },
      }),
  }),
}));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { GET } from "@/app/api/appointments/route";

/** Warunek WHERE z ostatniego zapytania jako SQL z parametrami (prawdziwy drizzle). */
function lastWhere(): { sql: string; params: unknown[] } {
  const condition = h.where.mock.calls.at(-1)?.[0] as SQL | undefined;
  if (!condition) throw new Error("zapytanie bez WHERE");
  return new PgDialect().sqlToQuery(condition);
}

/** Wartości porównywane z kolumną employee_id w warunku WHERE. */
function employeeIdFilters(): unknown[] {
  const { sql, params } = lastWhere();
  return [...sql.matchAll(/"appointments"\."employee_id" = \$(\d+)/g)].map((m) => params[Number(m[1]) - 1]);
}

// --- Dozwolone pola (kontrakt) ---------------------------------------------

const APPOINTMENT_KEYS = [
  "clientId",
  "createdAt",
  "depositAmount",
  "depositPaid",
  "discountAmount",
  "employeeId",
  "endTime",
  "guestName",
  "id",
  "notes",
  "salonId",
  "serviceId",
  "startTime",
  "status",
  "updatedAt",
];
const CLIENT_KEYS = ["allergies", "firstName", "id", "lastName", "preferences"];
const EMPLOYEE_KEYS = ["color", "firstName", "id", "isActive", "lastName"];
const SERVICE_KEYS = ["baseDuration", "basePrice", "id", "name", "suggestedNextVisitDays"];

// --- Wiersze źródłowe z kompletem pól wrażliwych ---------------------------

const FULL_APPOINTMENT = {
  id: APPOINTMENT_ID,
  salonId: SALON_ID,
  clientId: CLIENT_ID,
  employeeId: EMPLOYEE_ID,
  serviceId: SERVICE_ID,
  variantId: "66666666-6666-4666-8666-666666666666",
  bookedByUserId: "user-portal-1",
  startTime: new Date("2026-12-07T09:00:00.000Z"),
  endTime: new Date("2026-12-07T10:00:00.000Z"),
  status: "scheduled",
  notes: "[E2E] notatka wizyty",
  depositAmount: "30.00",
  depositPaid: false,
  reminderSentAt: new Date("2026-12-06T09:00:00.000Z"),
  reminder1hSentAt: new Date("2026-12-07T08:00:00.000Z"),
  reminderPushSentAt: new Date("2026-12-06T09:00:00.000Z"),
  reminderPush1hSentAt: new Date("2026-12-07T08:00:00.000Z"),
  promoCodeId: "77777777-7777-4777-8777-777777777777",
  discountAmount: "10.00",
  guestName: null,
  guestPhone: "+48000600702",
  guestEmail: "gosc@example.com",
  paidAmount: "90.00",
  paymentMethod: "cash",
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};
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
  healthDataConsentBy: "user-owner",
  blockedAt: new Date("2026-11-02T00:00:00.000Z"),
  blockedBy: "auto",
  blockNote: "trzy nieobecności",
  favoriteEmployeeId: EMPLOYEE_ID,
  birthday: "1990-05-05",
  requireDeposit: true,
  depositType: "fixed",
  depositValue: "50.00",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};
const FULL_EMPLOYEE = {
  id: EMPLOYEE_ID,
  salonId: SALON_ID,
  userId: "user-employee-1",
  firstName: "Marta",
  lastName: "Nowak",
  phone: "+48000600703",
  email: "marta@example.com",
  photoUrl: "https://example.com/marta.jpg",
  role: "employee",
  isActive: true,
  color: "#ff0000",
  commissionRate: "45.00",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};
const FULL_SERVICE = {
  id: SERVICE_ID,
  salonId: SALON_ID,
  categoryId: null,
  name: "Strzyżenie",
  description: "opis",
  basePrice: "100.00",
  baseDuration: 60,
  suggestedNextVisitDays: 30,
  depositRequired: true,
  depositPercentage: 30,
  isActive: true,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};
const FULL_ROW: FullRow = {
  appointment: FULL_APPOINTMENT,
  client: FULL_CLIENT,
  employee: FULL_EMPLOYEE,
  service: FULL_SERVICE,
};
/** Rezerwacja gościa: bez kartoteki klienta, z imieniem, telefonem i e-mailem na wizycie. */
const GUEST_ROW: FullRow = {
  appointment: { ...FULL_APPOINTMENT, clientId: null, guestName: "Ola Gość" },
  client: null,
  employee: FULL_EMPLOYEE,
  service: FULL_SERVICE,
};

const OWNER: Ctx = { salonId: SALON_ID, role: "owner", employeeId: null, userId: "user-owner" };
const RECEPTION: Ctx = { salonId: SALON_ID, role: "receptionist", employeeId: null, userId: "user-reception" };
const EMPLOYEE: Ctx = { salonId: SALON_ID, role: "employee", employeeId: EMPLOYEE_ID, userId: "user-employee-1" };

const URL_RANGE =
  "http://localhost:3000/api/appointments?startDate=2026-12-07T00:00:00.000Z&endDate=2026-12-07T23:59:59.999Z";

async function list(url = URL_RANGE) {
  const res = await GET(new Request(url));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function sortedKeys(value: unknown): string[] {
  return Object.keys(value as Record<string, unknown>).sort();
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
  ["pracownik", EMPLOYEE],
])("GET /api/appointments — pola listy (%s)", (_label, ctx) => {
  beforeEach(() => {
    h.getSalonContext.mockResolvedValue(ctx);
  });

  it("wizyta, klient, pracownik i usługa mają dokładnie dozwolone pola", async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.count).toBe(1);
    const [item] = body.data as Record<string, unknown>[];

    expect(sortedKeys(item).filter((k) => !["client", "employee", "service"].includes(k))).toEqual(APPOINTMENT_KEYS);
    expect(sortedKeys(item!.client)).toEqual(CLIENT_KEYS);
    expect(sortedKeys(item!.employee)).toEqual(EMPLOYEE_KEYS);
    expect(sortedKeys(item!.service)).toEqual(SERVICE_KEYS);
  });

  it("bez kontaktów gościa i klienta, konta rezerwującego, przypomnień i prowizji", async () => {
    const { body } = await list();
    const [item] = body.data as Record<string, Record<string, unknown>>[];

    for (const key of [
      "guestPhone",
      "guestEmail",
      "bookedByUserId",
      "reminderSentAt",
      "reminder1hSentAt",
      "reminderPushSentAt",
      "reminderPush1hSentAt",
      "paidAmount",
      "paymentMethod",
    ]) {
      expect(item).not.toHaveProperty(key);
    }
    for (const key of [
      "phone",
      "email",
      "notes",
      "birthday",
      "blockedAt",
      "blockedBy",
      "blockNote",
      "healthDataConsentAt",
      "healthDataConsentBy",
      "depositType",
      "depositValue",
      "favoriteEmployeeId",
    ]) {
      expect(item!.client).not.toHaveProperty(key);
    }
    for (const key of ["phone", "email", "userId", "commissionRate"]) {
      expect(item!.employee).not.toHaveProperty(key);
    }
    // Ciąg całej odpowiedzi: żadna wartość wrażliwa nie wychodzi pod inną nazwą.
    const raw = JSON.stringify(body);
    for (const secret of ["+48000600701", "+48000600702", "+48000600703", "anna@example.com", "gosc@example.com", "45.00"]) {
      expect(raw).not.toContain(secret);
    }
  });

  it("pola używane przez ekrany mają wartości z wiersza", async () => {
    const { body } = await list();
    const [item] = body.data as Record<string, Record<string, unknown> & Record<string, unknown>>[];
    expect(item).toMatchObject({
      id: APPOINTMENT_ID,
      employeeId: EMPLOYEE_ID,
      status: "scheduled",
      notes: "[E2E] notatka wizyty",
      depositAmount: "30.00",
      depositPaid: false,
      discountAmount: "10.00",
    });
    expect(item!.client).toEqual({
      id: CLIENT_ID,
      firstName: "Anna",
      lastName: "Test",
      allergies: "lateks",
      preferences: "kawa bez cukru",
    });
    expect(item!.employee).toEqual({
      id: EMPLOYEE_ID,
      firstName: "Marta",
      lastName: "Nowak",
      color: "#ff0000",
      isActive: true,
    });
    expect(item!.service).toMatchObject({ name: "Strzyżenie", basePrice: "100.00", baseDuration: 60, suggestedNextVisitDays: 30 });
  });

  it("rezerwacja gościa: klient null, imię gościa bez telefonu i e-maila", async () => {
    h.rows = [GUEST_ROW];
    const { body } = await list();
    const [item] = body.data as Record<string, unknown>[];
    expect(item!.client).toBeNull();
    expect(item!.guestName).toBe("Ola Gość");
    expect(item).not.toHaveProperty("guestPhone");
    expect(item).not.toHaveProperty("guestEmail");
    expect(JSON.stringify(item)).not.toContain("+48000600702");
  });
});

describe("GET /api/appointments — filtr wizyt pracownika", () => {
  const OTHER_EMPLOYEE_ID = "88888888-8888-4888-8888-888888888888";

  it("pracownik: WHERE zawiera salon z sesji i employee_id z sesji", async () => {
    h.getSalonContext.mockResolvedValue(EMPLOYEE);
    const { status } = await list();
    expect(status).toBe(200);
    expect(employeeIdFilters()).toEqual([EMPLOYEE_ID]);
    const { sql, params } = lastWhere();
    expect(sql).toContain('"appointments"."salon_id" = $1');
    expect(params[0]).toBe(SALON_ID);
  });

  it("pracownik z ?employeeId= innego pracownika: filtr z sesji zostaje (AND), więc cudze wizyty nie wychodzą", async () => {
    h.getSalonContext.mockResolvedValue(EMPLOYEE);
    await list(`${URL_RANGE}&employeeId=${OTHER_EMPLOYEE_ID}`);
    const { sql } = lastWhere();
    expect(sql).not.toMatch(/ or /i);
    expect(employeeIdFilters()).toEqual([EMPLOYEE_ID, OTHER_EMPLOYEE_ID]);
  });

  it.each([
    ["właściciel", OWNER],
    ["recepcja", RECEPTION],
  ])("%s: bez filtra pracownika (cały kalendarz salonu)", async (_label, ctx) => {
    h.getSalonContext.mockResolvedValue(ctx);
    await list();
    expect(employeeIdFilters()).toEqual([]);
  });

  it("właściciel z ?employeeId=: filtr wybranego pracownika", async () => {
    await list(`${URL_RANGE}&employeeId=${OTHER_EMPLOYEE_ID}`);
    expect(employeeIdFilters()).toEqual([OTHER_EMPLOYEE_ID]);
  });
});

describe("GET /api/appointments — odmowy i błędy", () => {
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

  it("404 bez salonu w sesji: bez zapytania", async () => {
    h.getSalonContext.mockResolvedValue(null);
    const { status, body } = await list();
    expect(status).toBe(404);
    expect(body).toEqual({ success: false, error: "Salon not found" });
    expect(h.select).not.toHaveBeenCalled();
  });

  it("400 przy złej dacie: bez zapytania", async () => {
    const { status } = await list("http://localhost:3000/api/appointments?startDate=zla-data");
    expect(status).toBe(400);
    expect(h.select).not.toHaveBeenCalled();
  });

  it("pracownik bez rekordu pracownika: pusta lista bez zapytania", async () => {
    h.getSalonContext.mockResolvedValue({ ...EMPLOYEE, employeeId: null });
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: [], count: 0 });
    expect(h.select).not.toHaveBeenCalled();
  });

  it("500 przy błędzie bazy: komunikat bez szczegółów błędu", async () => {
    h.fail = new Error("connection reset: secret-host");
    const { status, body } = await list();
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to fetch appointments" });
  });

  it("500: log tylko z nazwą i kodem błędu, bez treści zapytania i parametrów", async () => {
    h.fail = Object.assign(new Error("Failed query: select ...\nparams: Anna,+48000600701"), { cause: { code: "57014" } });
    const { status } = await list();
    expect(status).toBe(500);
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    const [message, meta] = h.logger.error.mock.calls[0]!;
    expect(message).toBe("[Appointments API] Database error");
    expect(meta).toEqual({ errorName: "Error", errorCode: "57014" });
    const logged = JSON.stringify(h.logger.error.mock.calls);
    expect(logged).not.toContain("Failed query");
    expect(logged).not.toContain("+48000600701");
  });
});
