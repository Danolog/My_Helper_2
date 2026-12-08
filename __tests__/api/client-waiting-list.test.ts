/**
 * Portal klienta: /api/client/waiting-list i /api/client/waiting-list/[id].
 *
 * P1 (audyt bezpieczeństwa, ocena w #29): dopasowanie konta z sesji do rekordu `clients` po
 * e-mailu dziala tylko dla zweryfikowanego e-maila. Konto z niezweryfikowanym
 * e-mailem rownym e-mailowi klienta B nie moze widziec ani zmieniac wpisow B
 * na liscie oczekujacych (we wszystkich salonach).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { createMockRequest, parseResponse } from "./helpers";

const SALON_UUID = "11111111-1111-4111-8111-111111111111";
const CLIENT_B_UUID = "33333333-3333-4333-8333-333333333333";
const ENTRY_UUID = "55555555-5555-4555-8555-555555555555";
const EMAIL_B = "osoba.b@example.com";

// Kolejka wynikow kolejnych db.select(...) (mock ignoruje where/join).
const selectResults: unknown[][] = [];
const mockSelect = vi.fn();
const mockInsert = vi.fn();
const mockDelete = vi.fn();
const mockUpdate = vi.fn();
const mockReturning = vi.fn();
/** Wiersz zwracany przez insert/update/delete (domyślnie tylko id); testy zestawu pól podają pełny. */
let writeRows: (fallback: unknown[]) => unknown[] = (fallback) => fallback;

/**
 * Wiersze w kształcie wybranych kolumn: `returning({...})` zwraca tylko klucze
 * listy, `returning()` — cały wiersz (jak Drizzle).
 */
function project(rows: unknown[], selection: unknown): unknown[] {
  if (!selection || typeof selection !== "object") return rows;
  const keys = Object.keys(selection);
  return rows.map((row) => Object.fromEntries(keys.map((k) => [k, (row as Record<string, unknown>)[k]])));
}

function chain(result: (returningSelection: unknown) => unknown[]) {
  const c: Record<string, unknown> = {};
  let returningSelection: unknown;
  for (const m of [
    "select", "from", "where", "limit", "leftJoin", "innerJoin", "orderBy",
    "values", "set",
  ]) {
    c[m] = vi.fn(() => c);
  }
  c.returning = vi.fn((selection?: unknown) => {
    mockReturning(selection);
    returningSelection = selection;
    return c;
  });
  c.then = (resolve: (v: unknown[]) => unknown) => resolve(result(returningSelection));
  return c;
}

vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => {
      mockSelect(...args);
      return chain(() => selectResults.shift() ?? []);
    },
    insert: (...args: unknown[]) => {
      mockInsert(...args);
      return chain((sel) => project(writeRows([{ id: "new-row" }]), sel));
    },
    delete: (...args: unknown[]) => {
      mockDelete(...args);
      return chain((sel) => project(writeRows([{ id: ENTRY_UUID }]), sel));
    },
    update: (...args: unknown[]) => {
      mockUpdate(...args);
      return chain((sel) => project(writeRows([{ id: ENTRY_UUID }]), sel));
    },
  },
}));

vi.mock("@/lib/schema", () => {
  const table = (name: string) =>
    new Proxy({}, { get: (_t, col) => `${name}.${String(col)}` });
  return {
    waitingList: table("waitingList"),
    clients: table("clients"),
    services: table("services"),
    employees: table("employees"),
    salons: table("salons"),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
  desc: vi.fn((...args: unknown[]) => ({ type: "desc", args })),
  inArray: vi.fn((...args: unknown[]) => ({ type: "inArray", args })),
}));

const mockRequireAuth = vi.fn();
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/waiting-list", () => ({
  acceptEarlierSlot: vi.fn(),
  declineEarlierSlot: vi.fn(),
}));

// Tryb tylko do odczytu (koniec okresu próbnego): bramka ma własne testy
// (salon-write-access); tu tylko to, że trasy ją wołają z odbiorcą "public"
// i zatrzymują zapis. Domyślnie: salon zapisywalny.
const mockRequireWritableSalon = vi.fn();
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: (...args: unknown[]) => mockRequireWritableSalon(...args),
}));

// Sprawdzenie blokady ma własne testy (online-booking-block, pg); tu tylko
// to, że trasa je woła i zwraca jego odpowiedź. Domyślnie: bez blokady.
vi.mock("@/lib/online-booking-block", () => ({
  onlineBookingBlockResponse: vi.fn(),
}));

import { GET, POST } from "@/app/api/client/waiting-list/route";
import { DEMO_SALON_BOOKING_MESSAGE, DEMO_SALON_CODE, DEMO_SALON_ID } from "@/lib/demo-salon";
import { onlineBookingBlockResponse } from "@/lib/online-booking-block";
import { acceptEarlierSlot } from "@/lib/waiting-list";
import {
  POST as respondToEntry,
  DELETE as deleteEntry,
} from "@/app/api/client/waiting-list/[id]/route";

function sessionUser(emailVerified: boolean | undefined, email: string | null = EMAIL_B) {
  const user = { id: "user-x", name: "Konto X", email, emailVerified };
  mockRequireAuth.mockResolvedValue({ session: { user }, user });
}

/** Wiersz z zapytania listy (wpis B w salonie) — tak jak zwraca go baza. */
const entryRowOfB = {
  entry: {
    id: ENTRY_UUID,
    salonId: SALON_UUID,
    clientId: CLIENT_B_UUID,
    serviceId: "svc-1",
    preferredEmployeeId: "emp-1",
    preferredDate: new Date("2026-08-01T00:00:00Z"),
    notifiedAt: null,
    accepted: null,
    offeredStartTime: null,
    offeredEndTime: null,
    offeredEmployeeId: null,
    existingAppointmentId: null,
    acceptToken: "sekretny-token",
    createdAt: new Date("2026-07-01T00:00:00Z"),
  },
  client: {
    id: CLIENT_B_UUID,
    firstName: "Barbara",
    lastName: "Bielska",
    phone: "600700800",
    email: EMAIL_B,
    notes: "alergia na lateks",
  },
  service: { name: "Strzyzenie" },
  employee: { firstName: "Ewa", lastName: "Nowak" },
  salon: { name: "Salon Testowy" },
};

beforeEach(() => {
  vi.clearAllMocks();
  selectResults.length = 0;
  writeRows = (fallback) => fallback;
  vi.mocked(onlineBookingBlockResponse).mockResolvedValue(null);
  mockRequireWritableSalon.mockReset();
  mockRequireWritableSalon.mockResolvedValue(null);
});

const READ_ONLY_MESSAGE = "Salon nie przyjmuje teraz rezerwacji online. Zadzwoń do salonu.";
const readOnlyResponse = () =>
  NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: READ_ONLY_MESSAGE }, { status: 403 });

const BLOCKED_MESSAGE = "Rezerwacja online jest niedostępna. Zadzwoń do salonu: +48 91 000 00 00";
const blockedResponse = () =>
  NextResponse.json(
    { success: false, code: "ONLINE_BOOKING_UNAVAILABLE", error: BLOCKED_MESSAGE },
    { status: 403 }
  );

describe("GET /api/client/waiting-list — dopasowanie tylko po zweryfikowanym e-mailu", () => {
  it("niezweryfikowany e-mail rowny e-mailowi klienta B => pusta lista, bez zapytan o klientow", async () => {
    sessionUser(false);
    selectResults.push([{ id: CLIENT_B_UUID }], [entryRowOfB]);

    const { status, body } = await parseResponse<{ data: unknown[]; count: number }>(await GET());

    expect(status).toBe(200);
    expect(body.data).toEqual([]);
    expect(body.count).toBe(0);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("brak flagi emailVerified w sesji => traktowane jak niezweryfikowane", async () => {
    sessionUser(undefined);
    selectResults.push([{ id: CLIENT_B_UUID }], [entryRowOfB]);

    const { body } = await parseResponse<{ data: unknown[] }>(await GET());

    expect(body.data).toEqual([]);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("zweryfikowany e-mail => wpisy wlasciciela, tylko pola uzywane przez portal", async () => {
    sessionUser(true);
    selectResults.push([{ id: CLIENT_B_UUID }], [entryRowOfB]);

    const { status, body } = await parseResponse<{ data: Record<string, unknown>[] }>(await GET());

    expect(status).toBe(200);
    expect(body.data).toHaveLength(1);
    expect(Object.keys(body.data[0]!).sort()).toEqual(
      [
        "id",
        "salonName",
        "serviceName",
        "preferredEmployeeName",
        "notifiedAt",
        "accepted",
        "offeredStartTime",
        "offeredEndTime",
        "offeredEmployeeName",
        "existingAppointmentId",
        "createdAt",
      ].sort()
    );
    const serialized = JSON.stringify(body);
    for (const secret of ["Barbara", "600700800", "lateks", "sekretny-token", CLIENT_B_UUID]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("zapytanie listy nie pobiera calego wiersza klienta", async () => {
    sessionUser(true);
    selectResults.push([{ id: CLIENT_B_UUID }], []);

    await GET();

    const listSelection = mockSelect.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(listSelection).toBeDefined();
    expect(listSelection).not.toHaveProperty("client");
  });

  it("brak sesji => 401", async () => {
    mockRequireAuth.mockResolvedValue(
      NextResponse.json({ success: false, error: "Wymagane logowanie" }, { status: 401 })
    );

    const res = await GET();

    expect(res.status).toBe(401);
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/waiting-list — zapis tylko ze zweryfikowanym e-mailem", () => {
  const joinRequest = () =>
    createMockRequest("http://localhost:3000/api/client/waiting-list", {
      method: "POST",
      body: { salonId: SALON_UUID },
    });

  it("niezweryfikowany e-mail => 403, bez podpinania pod rekord B i bez tworzenia klienta", async () => {
    sessionUser(false);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID, email: EMAIL_B }]);

    const res = await POST(joinRequest());

    expect(res.status).toBe(403);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("zweryfikowany e-mail => 201", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID, email: EMAIL_B }]);

    const res = await POST(joinRequest());

    expect(res.status).toBe(201);
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(vi.mocked(onlineBookingBlockResponse)).toHaveBeenCalledWith({
      salonId: SALON_UUID,
      sessionUser: expect.objectContaining({ email: EMAIL_B, emailVerified: true }),
    });
  });

  it("karta klienta z blokadą rezerwacji online => 403 z kodem i komunikatem blokady, bez zapisu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID, email: EMAIL_B }]);
    vi.mocked(onlineBookingBlockResponse).mockResolvedValue(blockedResponse());

    const { status, body } = await parseResponse(await POST(joinRequest()));

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: "ONLINE_BOOKING_UNAVAILABLE", error: BLOCKED_MESSAGE });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("salon nie istnieje => 404 przed sprawdzeniem blokady", async () => {
    sessionUser(true);
    selectResults.push([]);

    const res = await POST(joinRequest());

    expect(res.status).toBe(404);
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("błąd sprawdzenia blokady => 500, bez zapisu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }]);
    vi.mocked(onlineBookingBlockResponse).mockRejectedValue(new Error("db down"));

    const res = await POST(joinRequest());

    expect(res.status).toBe(500);
    expect(mockInsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/waiting-list/[id] — akceptacja oferty przy blokadzie karty", () => {
  const params = { params: Promise.resolve({ id: ENTRY_UUID }) };
  const notifiedEntryWithToken = () => [
    { entry: { ...entryRowOfB.entry, notifiedAt: new Date() }, client: { email: EMAIL_B } },
  ];
  const accept = () =>
    respondToEntry(createMockRequest("http://localhost/x", { method: "POST", body: { accepted: true } }), params);

  it("acceptEarlierSlot odmawia z kodem blokady => 403 z tym samym kodem i komunikatem", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({
      success: false,
      code: "ONLINE_BOOKING_UNAVAILABLE",
      message: BLOCKED_MESSAGE,
    });

    const { status, body } = await parseResponse(await accept());

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: "ONLINE_BOOKING_UNAVAILABLE", error: BLOCKED_MESSAGE });
  });

  it("nowa wizyta: zablokowana karta wpisu albo inna z tym samym e-mailem lub numerem => 403 przed acceptEarlierSlot", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(onlineBookingBlockResponse).mockResolvedValue(blockedResponse());

    const { status, body } = await parseResponse(await accept());

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: "ONLINE_BOOKING_UNAVAILABLE", error: BLOCKED_MESSAGE });
    // Telefon i e-mail karty czyta helper w kontekście salonu po id karty —
    // trasa przekazuje tylko id karty wpisu, bez danych z surowego odczytu.
    expect(vi.mocked(onlineBookingBlockResponse)).toHaveBeenCalledWith({
      salonId: SALON_UUID,
      sessionUser: expect.objectContaining({ email: EMAIL_B, emailVerified: true }),
      clientId: CLIENT_B_UUID,
    });
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });

  it("nowa wizyta bez blokady => sprawdzenie po karcie, potem acceptEarlierSlot i 200", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({ success: true, message: "Utworzono", appointmentId: "appt-new" });

    const { status, body } = await parseResponse<{ success: boolean; data: { appointmentId: string } }>(
      await accept()
    );

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.appointmentId).toBe("appt-new");
    expect(vi.mocked(onlineBookingBlockResponse)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(acceptEarlierSlot)).toHaveBeenCalledWith(ENTRY_UUID, "sekretny-token");
  });

  it("przeniesienie istniejącej wizyty (existingAppointmentId) => bez sprawdzenia blokady w trasie, 200", async () => {
    sessionUser(true);
    selectResults.push([
      {
        entry: { ...entryRowOfB.entry, notifiedAt: new Date(), existingAppointmentId: "appt-old" },
        client: { email: EMAIL_B },
      },
    ]);
    // Gdyby trasa sprawdzała blokadę, ta odpowiedź zatrzymałaby przyjęcie.
    vi.mocked(onlineBookingBlockResponse).mockResolvedValue(blockedResponse());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({
      success: true,
      message: "Wizyta przeniesiona",
      appointmentId: "appt-old",
    });

    const { status, body } = await parseResponse<{ success: boolean; data: { appointmentId: string } }>(
      await accept()
    );

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.appointmentId).toBe("appt-old");
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
    expect(vi.mocked(acceptEarlierSlot)).toHaveBeenCalledWith(ENTRY_UUID, "sekretny-token");
  });

  it("wpis jeszcze nie powiadomiony => 400 przed sprawdzeniem blokady", async () => {
    sessionUser(true);
    selectResults.push([{ entry: { ...entryRowOfB.entry, notifiedAt: null }, client: { email: EMAIL_B } }]);
    vi.mocked(onlineBookingBlockResponse).mockResolvedValue(blockedResponse());

    const res = await accept();

    expect(res.status).toBe(400);
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("wpis już rozstrzygnięty => 409 przed sprawdzeniem blokady", async () => {
    sessionUser(true);
    selectResults.push([
      { entry: { ...entryRowOfB.entry, notifiedAt: new Date(), accepted: false }, client: { email: EMAIL_B } },
    ]);
    vi.mocked(onlineBookingBlockResponse).mockResolvedValue(blockedResponse());

    const res = await accept();

    expect(res.status).toBe(409);
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("błąd sprawdzenia blokady => 500, bez acceptEarlierSlot", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(onlineBookingBlockResponse).mockRejectedValue(new Error("db down"));

    const res = await accept();

    expect(res.status).toBe(500);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });

  it("odczyt wpisu nie bierze telefonu karty (surowy odczyt tylko e-mail do własności)", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({ success: true, message: "ok" });

    await accept();

    expect(mockSelect).toHaveBeenLastCalledWith({ entry: expect.anything(), client: { email: "clients.email" } });
  });

  it("odrzucenie oferty nie sprawdza blokady", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());

    await respondToEntry(
      createMockRequest("http://localhost/x", { method: "POST", body: { accepted: false } }),
      params
    );

    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("inna odmowa acceptEarlierSlot (bez kodu) => dotychczasowe 200 z success=false", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntryWithToken());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({ success: false, message: "Termin jest juz zajety" });

    const { status, body } = await parseResponse<{ success: boolean; message: string }>(await accept());

    expect(status).toBe(200);
    expect(body.success).toBe(false);
    expect(body.message).toBe("Termin jest juz zajety");
  });
});

describe("POST/DELETE /api/client/waiting-list/[id] — wlasnosc tylko po zweryfikowanym e-mailu", () => {
  const params = { params: Promise.resolve({ id: ENTRY_UUID }) };
  const ownedEntry = () => [
    {
      entry: { ...entryRowOfB.entry, notifiedAt: new Date(), acceptToken: null },
      client: { email: EMAIL_B },
    },
  ];

  it("DELETE: niezweryfikowany e-mail rowny e-mailowi B => 403, nic nie usuniete", async () => {
    sessionUser(false);
    selectResults.push(ownedEntry());

    const res = await deleteEntry(createMockRequest("http://localhost/x", { method: "DELETE" }), params);

    expect(res.status).toBe(403);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("DELETE: zweryfikowany wlasciciel => 200", async () => {
    sessionUser(true);
    selectResults.push(ownedEntry());

    const res = await deleteEntry(createMockRequest("http://localhost/x", { method: "DELETE" }), params);

    expect(res.status).toBe(200);
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it("POST: niezweryfikowany e-mail rowny e-mailowi B => 403, brak decyzji", async () => {
    sessionUser(false);
    selectResults.push(ownedEntry());

    const res = await respondToEntry(
      createMockRequest("http://localhost/x", { method: "POST", body: { accepted: true } }),
      params
    );

    expect(res.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("POST: zweryfikowany wlasciciel => 200", async () => {
    sessionUser(true);
    selectResults.push(ownedEntry());

    const res = await respondToEntry(
      createMockRequest("http://localhost/x", { method: "POST", body: { accepted: false } }),
      params
    );
    const { status } = await parseResponse(res);

    expect(status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  // Strażnik zwraca null dla niezweryfikowanego konta. Gdyby zabrakło
  // warunku `!userEmail ||`, porównanie null !== null przepuściłoby konto
  // do wpisu klienta bez e-maila (clients.email = null) w obcym salonie.
  const foreignEntryWithoutEmail = (acceptToken: string | null) => [
    {
      entry: {
        ...entryRowOfB.entry,
        salonId: "99999999-9999-4999-8999-999999999999",
        notifiedAt: new Date(),
        acceptToken,
      },
      client: { email: null },
    },
  ];

  it.each([
    ["niezweryfikowane konto", false, EMAIL_B],
    ["konto bez e-maila", true, null],
  ])("DELETE: %s, wpis klienta bez e-maila w obcym salonie => 403, nic nie usuniete", async (_l, verified, email) => {
    sessionUser(verified, email);
    selectResults.push(foreignEntryWithoutEmail(null));

    const res = await deleteEntry(createMockRequest("http://localhost/x", { method: "DELETE" }), params);

    expect(res.status).toBe(403);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it.each([
    ["niezweryfikowane konto", false, EMAIL_B],
    ["konto bez e-maila", true, null],
  ])("POST: %s, wpis klienta bez e-maila w obcym salonie => 403, brak decyzji", async (_l, verified, email) => {
    sessionUser(verified, email);
    selectResults.push(foreignEntryWithoutEmail(null));

    const res = await respondToEntry(
      createMockRequest("http://localhost/x", { method: "POST", body: { accepted: true } }),
      params
    );

    expect(res.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("POST: niezweryfikowane konto, wpis z tokenem bez e-maila klienta => 403, bez akceptacji terminu", async () => {
    sessionUser(false);
    selectResults.push(foreignEntryWithoutEmail("token-obcego-wpisu"));

    const res = await respondToEntry(
      createMockRequest("http://localhost/x", { method: "POST", body: { accepted: true } }),
      params
    );

    expect(res.status).toBe(403);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });
});

describe("/api/client/waiting-list — salon demonstracyjny (409 DEMO_SALON)", () => {
  const DEMO_REFUSAL = { success: false, code: DEMO_SALON_CODE, error: DEMO_SALON_BOOKING_MESSAGE };
  const params = { params: Promise.resolve({ id: ENTRY_UUID }) };
  const notifiedDemoEntry = (existingAppointmentId: string | null = null) => [
    {
      entry: { ...entryRowOfB.entry, salonId: DEMO_SALON_ID, notifiedAt: new Date(), existingAppointmentId },
      client: { email: EMAIL_B },
    },
  ];
  const respond = (accepted: boolean) =>
    respondToEntry(createMockRequest("http://localhost/x", { method: "POST", body: { accepted } }), params);

  it("POST zapis na listę w salonie demo → 409, bez odczytu salonu, karty i bez zapisu", async () => {
    sessionUser(true);

    const { status, body } = await parseResponse(
      await POST(
        createMockRequest("http://localhost:3000/api/client/waiting-list", {
          method: "POST",
          body: { salonId: DEMO_SALON_ID },
        })
      )
    );

    expect(status).toBe(409);
    expect(body).toEqual(DEMO_REFUSAL);
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it.each([
    ["w klamrach", `{${DEMO_SALON_ID.toUpperCase()}}`],
    ["32 znaki bez myślników", DEMO_SALON_ID.replace(/-/g, "")],
  ])("POST zapis z id salonu demo %s → 409 przed odczytem salonu", async (_label, salonId) => {
    sessionUser(true);

    const res = await POST(
      createMockRequest("http://localhost:3000/api/client/waiting-list", { method: "POST", body: { salonId } })
    );

    expect(res.status).toBe(409);
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("POST zapis: baza zwraca wiersz salonu demo dla id z body → 409 po id z bazy, bez karty i wpisu", async () => {
    sessionUser(true);
    // Zapis id, którego strażnik na wejściu nie rozpozna, a baza dopasuje do salonu demo.
    selectResults.push([{ id: DEMO_SALON_ID }]);

    const { status, body } = await parseResponse(
      await POST(
        createMockRequest("http://localhost:3000/api/client/waiting-list", {
          method: "POST",
          body: { salonId: SALON_UUID },
        })
      )
    );

    expect(status).toBe(409);
    expect(body).toEqual(DEMO_REFUSAL);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("POST zapis bez zweryfikowanego e-maila w salonie demo → nadal 403 (przed blokadą demo)", async () => {
    sessionUser(false);

    const res = await POST(
      createMockRequest("http://localhost:3000/api/client/waiting-list", {
        method: "POST",
        body: { salonId: DEMO_SALON_ID },
      })
    );

    expect(res.status).toBe(403);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("POST zapis z niepoprawnym body w salonie demo → 400 z walidacji (przed blokadą demo)", async () => {
    sessionUser(true);

    const res = await POST(
      createMockRequest("http://localhost:3000/api/client/waiting-list", {
        method: "POST",
        body: { salonId: DEMO_SALON_ID, preferredDate: 20261201 },
      })
    );

    expect(res.status).toBe(400);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("przyjęcie terminu z listy salonu demo → 409, bez acceptEarlierSlot i bez zmiany wpisu", async () => {
    sessionUser(true);
    selectResults.push(notifiedDemoEntry());

    const { status, body } = await parseResponse(await respond(true));

    expect(status).toBe(409);
    expect(body).toEqual(DEMO_REFUSAL);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("przyjęcie przeniesienia istniejącej wizyty w salonie demo → też 409", async () => {
    sessionUser(true);
    selectResults.push(notifiedDemoEntry("appt-old"));

    const res = await respond(true);

    expect(res.status).toBe(409);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });

  it("odrzucenie oferty w salonie demo → bez blokady (nic nie powstaje)", async () => {
    sessionUser(true);
    selectResults.push(notifiedDemoEntry());

    const res = await respond(false);

    expect(res.status).not.toBe(409);
  });

  it("cudzy wpis w salonie demo → 403 przed blokadą demo", async () => {
    sessionUser(true, "inna@example.com");
    selectResults.push(notifiedDemoEntry());

    const res = await respond(true);

    expect(res.status).toBe(403);
  });

  it("kontrola: przyjęcie terminu w zwykłym salonie → 200 jak dotąd", async () => {
    sessionUser(true);
    selectResults.push([{ entry: { ...entryRowOfB.entry, notifiedAt: new Date() }, client: { email: EMAIL_B } }]);
    vi.mocked(acceptEarlierSlot).mockResolvedValue({ success: true, message: "Utworzono", appointmentId: "appt-new" });

    const res = await respond(true);

    expect(res.status).toBe(200);
    expect(vi.mocked(acceptEarlierSlot)).toHaveBeenCalledTimes(1);
  });
});

describe("/api/client/waiting-list — zestaw pól wpisu w odpowiedzi (kryterium 19, U1/U4)", () => {
  /** Pola wpisu zwracane klientce po zapisie, odrzuceniu i usunięciu. */
  const WAITING_ENTRY_KEYS = [
    "accepted",
    "createdAt",
    "existingAppointmentId",
    "id",
    "notifiedAt",
    "offeredEndTime",
    "offeredStartTime",
    "preferredDate",
    "preferredEmployeeId",
    "salonId",
    "serviceId",
  ];
  /** Pełny wiersz waiting_list z polami spoza portalu. */
  const fullEntryRow = {
    ...entryRowOfB.entry,
    offeredEmployeeId: "emp-offered",
    source: "client_portal",
    clientRequestConfirmedAt: new Date("2026-07-01T00:00:00Z"),
    createdByUserId: "staff-user",
  };
  const HIDDEN = ["sekretny-token", CLIENT_B_UUID, "staff-user", "emp-offered", "client_portal"];
  const params = { params: Promise.resolve({ id: ENTRY_UUID }) };
  const ownedLegacyEntry = () => [
    { entry: { ...entryRowOfB.entry, notifiedAt: new Date(), acceptToken: null }, client: { email: EMAIL_B } },
  ];

  function expectPortalEntry(body: { data: Record<string, unknown> }) {
    expect(Object.keys(body.data).sort()).toEqual(WAITING_ENTRY_KEYS);
    const serialized = JSON.stringify(body);
    for (const hidden of HIDDEN) expect(serialized).not.toContain(hidden);
  }

  it("POST zapis (istniejąca karta): karta czytana tylko po id, wpis zwraca pola portalu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID }]);
    writeRows = () => [fullEntryRow];

    const { status, body } = await parseResponse<{ data: Record<string, unknown> }>(
      await POST(
        createMockRequest("http://localhost:3000/api/client/waiting-list", {
          method: "POST",
          body: { salonId: SALON_UUID },
        })
      )
    );

    expect(status).toBe(201);
    // 1) salon, 2) karta klienta — obie tylko po id
    expect(mockSelect.mock.calls[0]![0]).toEqual({ id: "salons.id" });
    expect(mockSelect.mock.calls[1]![0]).toEqual({ id: "clients.id" });
    expect(Object.keys(mockReturning.mock.calls[0]![0] as object).sort()).toEqual(WAITING_ENTRY_KEYS);
    expectPortalEntry(body);
  });

  it("POST zapis z nową kartą: utworzona karta zwraca tylko id", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], []);
    writeRows = (fallback) => fallback;

    const res = await POST(
      createMockRequest("http://localhost:3000/api/client/waiting-list", {
        method: "POST",
        body: { salonId: SALON_UUID },
      })
    );

    expect(res.status).toBe(201);
    expect(mockInsert).toHaveBeenCalledTimes(2);
    expect(mockReturning.mock.calls[0]![0]).toEqual({ id: "clients.id" });
    expect(Object.keys(mockReturning.mock.calls[1]![0] as object).sort()).toEqual(WAITING_ENTRY_KEYS);
  });

  it("POST zapis z usługą i pracownikiem: sprawdzenie istnienia tylko po id", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID }], [{ id: "svc-1" }], [{ id: "emp-1" }]);

    const res = await POST(
      createMockRequest("http://localhost:3000/api/client/waiting-list", {
        method: "POST",
        body: { salonId: SALON_UUID, serviceId: "svc-1", preferredEmployeeId: "emp-1" },
      })
    );

    expect(res.status).toBe(201);
    expect(mockSelect.mock.calls[2]![0]).toEqual({ id: "services.id" });
    expect(mockSelect.mock.calls[3]![0]).toEqual({ id: "employees.id" });
  });

  it("POST [id] odrzucenie (wpis bez tokenu): zapis zwraca pola portalu", async () => {
    sessionUser(true);
    selectResults.push(ownedLegacyEntry());
    writeRows = () => [{ ...fullEntryRow, accepted: false }];

    const { status, body } = await parseResponse<{ data: Record<string, unknown> }>(
      await respondToEntry(createMockRequest("http://localhost/x", { method: "POST", body: { accepted: false } }), params)
    );

    expect(status).toBe(200);
    expect(Object.keys(mockReturning.mock.calls[0]![0] as object).sort()).toEqual(WAITING_ENTRY_KEYS);
    expectPortalEntry(body);
    expect(body.data.accepted).toBe(false);
  });

  it("DELETE [id]: usunięty wpis zwraca pola portalu", async () => {
    sessionUser(true);
    selectResults.push(ownedLegacyEntry());
    writeRows = () => [fullEntryRow];

    const { status, body } = await parseResponse<{ data: Record<string, unknown> }>(
      await deleteEntry(createMockRequest("http://localhost/x", { method: "DELETE" }), params)
    );

    expect(status).toBe(200);
    expect(Object.keys(mockReturning.mock.calls[0]![0] as object).sort()).toEqual(WAITING_ENTRY_KEYS);
    expectPortalEntry(body);
  });
});

describe("/api/client/waiting-list — salon w trybie tylko do odczytu", () => {
  const params = { params: Promise.resolve({ id: ENTRY_UUID }) };
  const join = () =>
    createMockRequest("http://localhost:3000/api/client/waiting-list", {
      method: "POST",
      body: { salonId: SALON_UUID },
    });
  const notifiedEntry = (extra: Record<string, unknown> = {}) => [
    {
      entry: { ...entryRowOfB.entry, notifiedAt: new Date(), ...extra },
      client: { email: EMAIL_B },
    },
  ];
  const respond = (accepted: boolean) =>
    respondToEntry(createMockRequest("http://localhost/x", { method: "POST", body: { accepted } }), params);

  it("POST zapis: salon tylko do odczytu => 403 SALON_READ_ONLY, bez karty klienta i wpisu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID }]);
    mockRequireWritableSalon.mockResolvedValue(readOnlyResponse());

    const { status, body } = await parseResponse(await POST(join()));

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: "SALON_READ_ONLY", error: READ_ONLY_MESSAGE });
    expect(mockRequireWritableSalon).toHaveBeenCalledWith(SALON_UUID, "public");
    expect(mockInsert).not.toHaveBeenCalled();
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
  });

  it("POST zapis: salon zapisywalny => 201 i zapis wpisu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }], [{ id: CLIENT_B_UUID }]);

    const res = await POST(join());

    expect(res.status).toBe(201);
    expect(mockRequireWritableSalon).toHaveBeenCalledWith(SALON_UUID, "public");
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });

  it("POST zapis: błąd bramki => 500, bez zapisu", async () => {
    sessionUser(true);
    selectResults.push([{ id: SALON_UUID }]);
    mockRequireWritableSalon.mockRejectedValue(new Error("db down"));

    const res = await POST(join());

    expect(res.status).toBe(500);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("POST [id] przyjęcie (wpis z tokenem): salon tylko do odczytu => 403, bez acceptEarlierSlot", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry());
    mockRequireWritableSalon.mockResolvedValue(readOnlyResponse());

    const { status, body } = await parseResponse(await respond(true));

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: "SALON_READ_ONLY", error: READ_ONLY_MESSAGE });
    expect(mockRequireWritableSalon).toHaveBeenCalledWith(SALON_UUID, "public");
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
    expect(vi.mocked(onlineBookingBlockResponse)).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("POST [id] przyjęcie (wpis bez tokenu): salon tylko do odczytu => 403, bez aktualizacji wpisu", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry({ acceptToken: null }));
    mockRequireWritableSalon.mockResolvedValue(readOnlyResponse());

    const res = await respond(true);

    expect(res.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("POST [id] przyjęcie przeniesienia istniejącej wizyty: salon tylko do odczytu => 403, bez acceptEarlierSlot", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry({ existingAppointmentId: "appt-old" }));
    mockRequireWritableSalon.mockResolvedValue(readOnlyResponse());

    const res = await respond(true);

    expect(res.status).toBe(403);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });

  it("POST [id] odrzucenie: salon tylko do odczytu nie przeszkadza, bramka nie jest wołana", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry({ acceptToken: null }));
    mockRequireWritableSalon.mockResolvedValue(readOnlyResponse());

    const res = await respond(false);

    expect(res.status).toBe(200);
    expect(mockRequireWritableSalon).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it("POST [id] przyjęcie: salon zapisywalny => bramka z odbiorcą public, potem acceptEarlierSlot i 200", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry());
    vi.mocked(acceptEarlierSlot).mockResolvedValue({ success: true, message: "Utworzono", appointmentId: "appt-new" });

    const res = await respond(true);

    expect(res.status).toBe(200);
    expect(mockRequireWritableSalon).toHaveBeenCalledWith(SALON_UUID, "public");
    expect(vi.mocked(acceptEarlierSlot)).toHaveBeenCalledWith(ENTRY_UUID, "sekretny-token");
  });

  it("POST [id] przyjęcie: błąd bramki => 500, bez acceptEarlierSlot", async () => {
    sessionUser(true);
    selectResults.push(notifiedEntry());
    mockRequireWritableSalon.mockRejectedValue(new Error("db down"));

    const res = await respond(true);

    expect(res.status).toBe(500);
    expect(vi.mocked(acceptEarlierSlot)).not.toHaveBeenCalled();
  });
});
