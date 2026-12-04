/**
 * GET /api/appointments/[id] — kontrakt pól szczegółów wizyty (minimalizacja danych).
 *
 * Szczegóły wizyty wysyłają do przeglądarki wyłącznie jawne kolumny: te, które
 * czyta panel (strona szczegółów, okno edycji, okno zakończenia, faktura, karta
 * i komunikat SMS z telefonu salonu). Kontakt z klientem i gościem (telefon,
 * e-mail) zostaje — szczegóły to jego miejsce. Atrapa bazy zwraca dokładnie te
 * klucze, które trasa wybrała w select (jak Postgres), a wiersze źródłowe mają
 * wypełnione wszystkie pola wrażliwe: powrót do całych wierszy (`appointments`,
 * `clients`, `employees`) wypuściłby prowizję, konto pracownika, blokadę
 * i zgodę klienta, a testy by to wykazały.
 *
 * Role: właściciel, recepcja, pracownik (własna wizyta) — ten sam zestaw pól.
 * Do tego 400, 401, 404 (brak salonu, brak wizyty, cudza wizyta pracownika —
 * 404 zamiast 403, trasa nie zdradza istnienia wizyty) i 500.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SALON_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "44444444-4444-4444-8444-444444444444";
const APPOINTMENT_ID = "55555555-5555-4555-8555-555555555555";
const VARIANT_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_EMPLOYEE_ID = "99999999-9999-4999-8999-999999999999";

type Ctx = { salonId: string; role: "owner" | "receptionist" | "employee"; employeeId: string | null; userId: string };
type Selection = Record<string, Record<string, unknown>>;
type FullRow = Record<string, Record<string, unknown> | null>;

const h = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getSalonContext: vi.fn(),
  select: vi.fn(),
  rows: [] as Record<string, Record<string, unknown> | null>[],
  fail: null as Error | null,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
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
vi.mock("@/lib/deposit-status-events", () => ({ recordDepositStatusEvent: vi.fn() }));
vi.mock("@/lib/refund", () => ({ refundAppointmentDeposits: vi.fn() }));
vi.mock("@/lib/salon-cancellation", () => ({
  AppointmentMarkedNoShowError: class AppointmentMarkedNoShowError extends Error {},
  cancelAppointmentInTx: vi.fn(),
  expireCheckoutSessions: vi.fn(),
}));
vi.mock("@/lib/waiting-list", () => ({ notifyWaitingList: vi.fn() }));
vi.mock("@/lib/appointment-cancellation-notification", () => ({ notifyClientAboutCancellation: vi.fn() }));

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
          for (const m of ["from", "leftJoin", "innerJoin", "where", "limit", "orderBy"]) {
            chain[m] = () => chain;
          }
          chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            h.fail ? reject(h.fail) : resolve(h.rows.map((r) => project(selection, r as FullRow)));
          return chain;
        },
      }),
  }),
}));

import { GET } from "@/app/api/appointments/[id]/route";

// --- Dozwolone pola (kontrakt) ---------------------------------------------

const APPOINTMENT_KEYS = [
  "clientId",
  "createdAt",
  "depositAmount",
  "depositPaid",
  "discountAmount",
  "employeeId",
  "endTime",
  "guestEmail",
  "guestName",
  "guestPhone",
  "id",
  "notes",
  "salonId",
  "serviceId",
  "startTime",
  "status",
  "updatedAt",
  "variantId",
];
const CLIENT_KEYS = ["allergies", "email", "firstName", "id", "lastName", "phone"];
const EMPLOYEE_KEYS = ["color", "firstName", "id", "lastName"];
const SERVICE_KEYS = ["baseDuration", "basePrice", "id", "name", "suggestedNextVisitDays"];

// --- Wiersze źródłowe z kompletem pól wrażliwych ---------------------------

const FULL_APPOINTMENT = {
  id: APPOINTMENT_ID,
  salonId: SALON_ID,
  clientId: CLIENT_ID,
  employeeId: EMPLOYEE_ID,
  serviceId: SERVICE_ID,
  variantId: VARIANT_ID,
  bookedByUserId: "user-portal-1",
  startTime: new Date("2026-12-07T09:00:00.000Z"),
  endTime: new Date("2026-12-07T10:00:00.000Z"),
  status: "scheduled",
  notes: "notatka wizyty",
  depositAmount: "30.00",
  depositPaid: false,
  reminderSentAt: new Date("2026-12-06T09:00:00.000Z"),
  reminder1hSentAt: new Date("2026-12-07T08:00:00.000Z"),
  reminderPushSentAt: new Date("2026-12-06T09:00:00.000Z"),
  reminderPush1hSentAt: new Date("2026-12-07T08:00:00.000Z"),
  promoCodeId: "77777777-7777-4777-8777-777777777777",
  discountAmount: "10.00",
  guestName: null,
  guestPhone: null,
  guestEmail: null,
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
  notes: "notatka-o-kliencie",
  preferences: "kawa-bez-cukru",
  allergies: "lateks",
  healthDataConsentAt: new Date("2026-11-01T00:00:00.000Z"),
  healthDataConsentBy: "user-consent-giver",
  blockedAt: new Date("2026-11-02T00:00:00.000Z"),
  blockedBy: "auto",
  blockNote: "trzy-nieobecnosci",
  favoriteEmployeeId: EMPLOYEE_ID,
  birthday: "1990-05-05",
  requireDeposit: true,
  depositType: "fixed",
  depositValue: "55.55",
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
  categoryId: "88888888-8888-4888-8888-888888888888",
  name: "Strzyżenie",
  description: "opis-uslugi",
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
  appointment: {
    ...FULL_APPOINTMENT,
    clientId: null,
    guestName: "Ola Gość",
    guestPhone: "+48000600702",
    guestEmail: "gosc@example.com",
  },
  client: null,
  employee: FULL_EMPLOYEE,
  service: FULL_SERVICE,
};

/** Wartości pól spoza kontraktu: żadna nie może wyjść w odpowiedzi. */
const SECRET_VALUES = [
  "user-portal-1",
  "77777777-7777-4777-8777-777777777777",
  "90.00",
  "notatka-o-kliencie",
  "kawa-bez-cukru",
  "user-consent-giver",
  "trzy-nieobecnosci",
  "1990-05-05",
  "55.55",
  "user-employee-1",
  "+48000600703",
  "marta@example.com",
  "https://example.com/marta.jpg",
  "45.00",
  "opis-uslugi",
];

const OWNER: Ctx = { salonId: SALON_ID, role: "owner", employeeId: null, userId: "user-owner" };
const RECEPTION: Ctx = { salonId: SALON_ID, role: "receptionist", employeeId: null, userId: "user-reception" };
const EMPLOYEE: Ctx = { salonId: SALON_ID, role: "employee", employeeId: EMPLOYEE_ID, userId: "user-employee-1" };

const NOT_FOUND = {
  success: false,
  code: "APPOINTMENT_NOT_FOUND",
  error: "Nie znaleziono wizyty. Odśwież kalendarz.",
};

async function get(id = APPOINTMENT_ID) {
  const res = await GET(new Request(`http://localhost:3000/api/appointments/${id}`), {
    params: Promise.resolve({ id }),
  });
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
  ["pracownik (własna wizyta)", EMPLOYEE],
])("GET /api/appointments/[id] — pola szczegółów (%s)", (_label, ctx) => {
  beforeEach(() => {
    h.getSalonContext.mockResolvedValue(ctx);
  });

  it("wizyta, klient, pracownik i usługa mają dokładnie dozwolone pola", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const item = body.data as Record<string, unknown>;

    expect(sortedKeys(item).filter((k) => !["client", "employee", "service"].includes(k))).toEqual(APPOINTMENT_KEYS);
    expect(sortedKeys(item.client)).toEqual(CLIENT_KEYS);
    expect(sortedKeys(item.employee)).toEqual(EMPLOYEE_KEYS);
    expect(sortedKeys(item.service)).toEqual(SERVICE_KEYS);
  });

  it("bez prowizji i konta pracownika, blokady, zgody, urodzin, notatek klienta i pól przypomnień", async () => {
    const { body } = await get();
    const item = body.data as Record<string, Record<string, unknown>>;

    for (const key of [
      "bookedByUserId",
      "reminderSentAt",
      "reminder1hSentAt",
      "reminderPushSentAt",
      "reminderPush1hSentAt",
      "promoCodeId",
      "paidAmount",
      "paymentMethod",
    ]) {
      expect(item).not.toHaveProperty(key);
    }
    for (const key of [
      "notes",
      "preferences",
      "birthday",
      "blockedAt",
      "blockedBy",
      "blockNote",
      "healthDataConsentAt",
      "healthDataConsentBy",
      "requireDeposit",
      "depositType",
      "depositValue",
      "favoriteEmployeeId",
    ]) {
      expect(item.client).not.toHaveProperty(key);
    }
    for (const key of ["userId", "phone", "email", "photoUrl", "role", "commissionRate"]) {
      expect(item.employee).not.toHaveProperty(key);
    }
    // Ciąg całej odpowiedzi: żadna wartość spoza kontraktu nie wychodzi pod inną nazwą.
    const raw = JSON.stringify(body);
    for (const secret of SECRET_VALUES) {
      expect(raw).not.toContain(secret);
    }
  });

  it("kontakt klienta i pola ekranów (edycja, zakończenie, SMS) mają wartości z wiersza", async () => {
    const { body } = await get();
    const item = body.data as Record<string, unknown>;
    expect(item).toMatchObject({
      id: APPOINTMENT_ID,
      employeeId: EMPLOYEE_ID,
      variantId: VARIANT_ID,
      status: "scheduled",
      notes: "notatka wizyty",
      depositAmount: "30.00",
      depositPaid: false,
      discountAmount: "10.00",
    });
    expect(item.client).toEqual({
      id: CLIENT_ID,
      firstName: "Anna",
      lastName: "Test",
      phone: "+48000600701",
      email: "anna@example.com",
      allergies: "lateks",
    });
    expect(item.employee).toEqual({ id: EMPLOYEE_ID, firstName: "Marta", lastName: "Nowak", color: "#ff0000" });
    expect(item.service).toEqual({
      id: SERVICE_ID,
      name: "Strzyżenie",
      basePrice: "100.00",
      baseDuration: 60,
      suggestedNextVisitDays: 30,
    });
  });

  it("rezerwacja gościa: klient null, imię, telefon i e-mail gościa zostają", async () => {
    h.rows = [GUEST_ROW];
    const { status, body } = await get();
    expect(status).toBe(200);
    const item = body.data as Record<string, unknown>;
    expect(item.client).toBeNull();
    expect(item).toMatchObject({ guestName: "Ola Gość", guestPhone: "+48000600702", guestEmail: "gosc@example.com" });
  });
});

describe("GET /api/appointments/[id] — przypadki brzegowe", () => {
  it("wizyta bez usługi (usługa usunięta): service null, reszta bez zmian", async () => {
    h.rows = [{ ...FULL_ROW, appointment: { ...FULL_APPOINTMENT, serviceId: null }, service: null }];
    const { status, body } = await get();
    expect(status).toBe(200);
    const item = body.data as Record<string, unknown>;
    expect(item.service).toBeNull();
    expect(sortedKeys(item.client)).toEqual(CLIENT_KEYS);
  });

  it("select wybiera tylko cztery grupy jawnych kolumn", async () => {
    await get();
    expect(h.select).toHaveBeenCalledTimes(1);
    const selection = h.select.mock.calls[0]![0] as Selection;
    expect(Object.keys(selection).sort()).toEqual(["appointment", "client", "employee", "service"]);
    expect(Object.keys(selection.employee!).sort()).toEqual(EMPLOYEE_KEYS);
  });
});

describe("GET /api/appointments/[id] — odmowy i błędy", () => {
  it("401 bez sesji: bez kontekstu salonu i bez zapytania", async () => {
    h.requireAuth.mockResolvedValue(
      NextResponse.json({ success: false, error: "Wymagane logowanie" }, { status: 401 })
    );
    const { status, body } = await get();
    expect(status).toBe(401);
    expect(body.success).toBe(false);
    expect(h.getSalonContext).not.toHaveBeenCalled();
    expect(h.select).not.toHaveBeenCalled();
  });

  it("400 przy złym identyfikatorze: bez zapytania", async () => {
    const { status, body } = await get("nie-uuid");
    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, code: "INVALID_APPOINTMENT_ID" });
    expect(h.select).not.toHaveBeenCalled();
  });

  it("404 bez salonu w sesji: bez zapytania", async () => {
    h.getSalonContext.mockResolvedValue(null);
    const { status, body } = await get();
    expect(status).toBe(404);
    expect(body).toMatchObject({ success: false, code: "SALON_NOT_FOUND" });
    expect(h.select).not.toHaveBeenCalled();
  });

  it("404 gdy wizyty nie ma w salonie", async () => {
    h.rows = [];
    const { status, body } = await get();
    expect(status).toBe(404);
    expect(body).toEqual(NOT_FOUND);
  });

  it("pracownik i cudza wizyta: 404 (nie 403), ta sama odpowiedź co brak wizyty, bez danych", async () => {
    h.getSalonContext.mockResolvedValue({ ...EMPLOYEE, employeeId: OTHER_EMPLOYEE_ID });
    const { status, body } = await get();
    expect(status).toBe(404);
    expect(body).toEqual(NOT_FOUND);
    expect(JSON.stringify(body)).not.toContain("+48000600701");
  });

  it("500 przy błędzie bazy: komunikat bez szczegółów, log tylko z nazwą i kodem", async () => {
    h.fail = Object.assign(new Error("Failed query: select ...\nparams: Anna,+48000600701"), { cause: { code: "57014" } });
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to fetch appointment" });
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.logger.error.mock.calls[0]![1]).toEqual({ errorName: "Error", errorCode: "57014" });
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain("+48000600701");
  });
});
