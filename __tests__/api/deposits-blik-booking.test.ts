/**
 * POST /api/deposits/blik-booking — rezerwacja z zadatkiem płatnym BLIK-iem
 * na telefon salonu.
 *
 * Trasa: limit IP → schemat → termin nie w przeszłości → gość/sesja →
 * przynależność refów → kwota z serwera → salon z długością usługi (długość
 * wizyty = usługa + wariant) → numer BLIK salonu → data zgody BLIK → blokada doradcza, limit
 * salonu i limit gościa (personel tego salonu je pomija) → kolizja i blokady
 * → zapis wizyty `scheduled/false` (bez wiersza `deposit_payments`)
 * w transakcji forSalon.
 *
 * Wiersze-fikstury przechodzą przez WHERE trasy (prawdziwy drizzle,
 * `sqlMatches`), więc test pilnuje też znaczenia predykatów: salon, pracownik,
 * przedział półotwarty. Po KAŻDYM teście argumenty wywołań atrapy loggera
 * (z treścią obiektów `Error`: message, stack, cause) nie zawierają cyfr
 * testowego numeru BLIK salonu ani telefonu gościa w zapisach użytych w testach.
 */
import { PgDialect, QueryBuilder } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// vi.mock niżej jest wynoszony nad importy — trasa ładuje się już z atrapami.
import { POST } from "@/app/api/deposits/blik-booking/route";
import { appointments, depositPayments } from "@/lib/schema";
import { SMS_PROVIDER_UNAVAILABLE_ERROR, SMS_SEND_FAILED_ERROR, SMS_TEST_PHONE_ERROR } from "@/lib/sms";
import { TEST_PHONE } from "@/lib/test-phone";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE, SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import type { SalonAccess } from "@/lib/subscription-predicates";
import { deadlock, wrapped } from "./deadlock-fixture";
import { createChainMock, createMockRequest, parseResponse } from "./helpers";
import { sqlMatches } from "./sql-predicate";
import type { SQL } from "drizzle-orm";

const SALON = "11111111-1111-4111-8111-111111111111";
const OTHER_SALON = "99999999-9999-4999-8999-999999999999";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const OTHER_EMPLOYEE = "22222222-2222-4222-8222-999999999999";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const SERVICE = "44444444-4444-4444-8444-444444444444";
const VARIANT = "55555555-5555-4555-8555-555555555555";
const APPOINTMENT = "a1b2c3d4-6666-4666-8666-666666666666";

// Wyłącznie numery testowe (src/lib/test-phone.ts).
const BLIK_PHONE = "+48000600703";
const SALON_PHONE = "+48000600704";
const GUEST_PHONE_E164 = "+48000600700";
const SALON_NAME = "Salon Testowy";

const SERVICE_UNAVAILABLE = "Wybrana usługa nie jest już dostępna. Odśwież stronę i wybierz ponownie.";
const VARIANT_UNAVAILABLE = "Wybrany wariant usługi nie jest już dostępny. Odśwież stronę i wybierz ponownie.";
const PAST_START_MESSAGE = "Wybrany termin już minął. Wybierz inny termin.";

const h = vi.hoisted(() => ({
  /**
   * Wyniki kolejnych select w transakcjach forSalon. Tablica jest filtrowana
   * przez WHERE; `{ unfiltered }` wraca bez filtra (liczniki limitu salonu
   * i gościa: `is not null`, `now()` i `regexp_replace` są poza gramatyką
   * `sqlMatches`).
   */
  queue: [] as (Record<string, unknown>[] | { unfiltered: Record<string, unknown>[] })[],
  /** Argument każdego tx.select(...) — jawna lista kolumn. */
  selectArgs: [] as unknown[],
  /** Każdy tx.select: kolumny, tabela z from(), WHERE i argument limit(). */
  selects: [] as { cols: unknown; table: () => unknown; where: () => unknown; limit: () => unknown }[],
  /** Argument każdego tx.execute(...) (obiekt SQL). */
  executeArgs: [] as unknown[],
  /** Kolejność wywołań w transakcji: "execute:<sql>" albo "select:<n>". */
  events: [] as string[],
  selectCalls: 0,
  /** Numer wywołania select, które rzuca (0 = żadne). */
  failAt: 0,
  insert: vi.fn(),
  insertValues: vi.fn(),
  insertReturning: vi.fn(),
  insertResult: [] as Record<string, unknown>[],
  insertError: null as unknown,
  forSalon: vi.fn(),
  raw: vi.fn(),
  dbTouched: vi.fn(),
  session: vi.fn(),
  salonCtx: vi.fn(),
  refs: vi.fn(),
  calc: vi.fn(),
  rate: vi.fn(),
  sms: vi.fn(),
  /** Sprawdzenie blokady rezerwacji online: undefined/null = brak blokady. */
  block: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function filteringChain(cols: unknown, entry: Record<string, unknown>[] | { unfiltered: Record<string, unknown>[] }) {
  const c = createChainMock([]);
  let where: unknown;
  let table: unknown;
  let limit: unknown;
  c.where = vi.fn((w: unknown) => {
    where = w;
    return c;
  });
  c.from = vi.fn((t: unknown) => {
    table = t;
    return c;
  });
  c.limit = vi.fn((n: unknown) => {
    limit = n;
    return c;
  });
  h.selects.push({ cols, table: () => table, where: () => where, limit: () => limit });
  c.then = (resolve: (v: unknown[]) => unknown) => {
    if (!Array.isArray(entry)) return resolve(entry.unfiltered);
    return resolve(
      where === undefined ? entry : entry.filter((r) => sqlMatches(where as Parameters<typeof sqlMatches>[0], r))
    );
  };
  return c;
}

function insertChain() {
  const c: Record<string, unknown> = {};
  c.values = vi.fn((v: unknown) => {
    h.insertValues(v);
    return c;
  });
  c.returning = vi.fn((cols: unknown) => {
    h.insertReturning(cols);
    return c;
  });
  c.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    h.insertError ? reject(h.insertError) : resolve(h.insertResult);
  return c;
}

// Tryb tylko do odczytu (D2): prawdziwa bramka requireWritableSalon (setup.ts
// podmienia ją na „pełny dostęp”) na atrapie stanu dostępu salonu. Domyślnie
// opłacona subskrypcja — pozostałe scenariusze bez zmian.
const access = vi.hoisted(() => ({
  get: vi.fn(async (_salonId: string): Promise<unknown> => ({
    state: "active",
    mode: "full",
    planSlug: "basic",
    until: null,
  })),
}));
vi.mock("@/lib/subscription", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscription")>()),
  getSalonAccess: (salonId: string) => access.get(salonId),
}));
vi.mock("@/lib/salon-write-access", async () => vi.importActual("@/lib/salon-write-access"));

// Dopasowanie karty z blokadą sprawdza online-booking-block.test.ts; tu tylko
// miejsce wywołania w trasie (domyślnie: brak blokady).
vi.mock("@/lib/online-booking-block", () => ({
  onlineBookingBlockResponse: (...a: unknown[]) => h.block(...a),
}));
vi.mock("@/lib/server/repository", () => {
  const tx = {
    select: (cols?: unknown) => {
      h.selectArgs.push(cols);
      h.selectCalls++;
      h.events.push(`select:${h.selectCalls}`);
      if (h.failAt === h.selectCalls) throw new Error("db down");
      return filteringChain(cols, h.queue.shift() ?? []);
    },
    execute: (query: unknown) => {
      h.executeArgs.push(query);
      h.events.push(`execute:${new PgDialect().sqlToQuery(query as SQL).sql}`);
      return Promise.resolve([]);
    },
    insert: (table: unknown) => {
      h.insert(table);
      return insertChain();
    },
  };
  return {
    forSalon: (salonId: string) => {
      h.forSalon(salonId);
      return {
        raw: (fn: (t: typeof tx) => unknown) => {
          h.raw(salonId);
          return Promise.resolve().then(() => fn(tx));
        },
      };
    },
  };
});

// Trasa nie importuje surowego db — każde dotknięcie atrapy jest błędem testu.
vi.mock("@/lib/db", () => {
  const touched = (..._a: unknown[]) => {
    h.dbTouched();
    throw new Error("surowe db w trasie blik-booking");
  };
  return { db: { select: touched, insert: touched, update: touched, delete: touched, transaction: touched } };
});
vi.mock("@/lib/session", () => ({ getOptionalSession: (...a: unknown[]) => h.session(...a) }));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: (...a: unknown[]) => h.salonCtx(...a) }));
vi.mock("@/lib/salon-refs", () => ({ assertSalonRefs: (...a: unknown[]) => h.refs(...a) }));
vi.mock("@/lib/deposit-calculation", () => ({ calculateExpectedDeposit: (...a: unknown[]) => h.calc(...a) }));
vi.mock("@/lib/rate-limit", () => ({
  strictRateLimit: { check: (...a: unknown[]) => h.rate(...a) },
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
// Zdarzenie pomiaru `first_online_booking` (spec kreatora 7.3): osobny moduł
// z własnymi testami; tu tylko, kiedy trasa go woła.
const mockRecordFirstOnlineBooking = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/server/onboarding-signup", () => ({
  recordFirstOnlineBooking: (...a: unknown[]) => mockRecordFirstOnlineBooking(...a),
}));
// Link „Twoja wizyta” (sposób B): atrapa wydania; null = prawdziwa funkcja
// (flaga z env; wyłączona = zero zapytań i odpowiedź bez pola).
const visitLinkSpy = vi.hoisted(() => ({ issue: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock("@/lib/visit-link", async (orig) => {
  const real = await orig<typeof import("@/lib/visit-link")>();
  return {
    ...real,
    issueBookingVisitLinkInTx: (...a: Parameters<typeof real.issueBookingVisitLinkInTx>) =>
      visitLinkSpy.issue ? visitLinkSpy.issue(...a) : real.issueBookingVisitLinkInTx(...a),
  };
});
// Argumenty atrapy SMS nie są logami — strażnik prywatności ich nie sprawdza.
// Atrapa częściowa: stałe błędów SMS prawdziwe, bo trasa porównuje z nimi wynik.
vi.mock("@/lib/sms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms")>()),
  sendBlikDepositBookingSms: (...a: unknown[]) => h.sms(...a),
}));

/** Zegar testu: termin `validBody` (10:00–11:00 tego dnia) jest w przyszłości. */
const NOW = new Date("2026-12-01T09:00:00.000Z");
const MINUTE_MS = 60_000;

const at = (hm: string) => new Date(`2026-12-01T${hm}:00.000Z`);
const iso = (hm: string) => at(hm).toISOString();
/** Chwila przesunięta względem NOW o podaną liczbę ms, jako ISO z `Z`. */
const isoFromNow = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

const GUEST = { guestName: "Jan Testowy", guestPhone: TEST_PHONE };
const validBody = {
  salonId: SALON,
  employeeId: EMPLOYEE,
  serviceId: SERVICE,
  startTime: iso("10:00"),
  endTime: iso("11:00"),
  depositAmount: 50,
  ...GUEST,
};

/**
 * Wiersz salonu (WHERE po `id`) z poddrzewem `deposits.blikPhone`, datą zgody
 * `deposits.blikConsentAt` i długością usługi z joinu (60 min = `validBody`
 * 10:00–11:00, bez wariantu).
 */
const BLIK_CONSENT_AT = "2026-11-21T00:00:00.000Z";
const salonRow = (blikPhone: unknown = BLIK_PHONE, phone: string | null = SALON_PHONE) => ({
  id: SALON,
  name: SALON_NAME,
  phone,
  blikPhone,
  blikConsentAt: BLIK_CONSENT_AT as unknown,
  serviceDuration: 60 as number | null,
  variantRowId: null as string | null,
  variantDurationModifier: null as number | null,
});
/** Wizyta w nazwach kolumn bazy (WHERE kolizji). */
const appt = (start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  salon_id: SALON,
  employee_id: EMPLOYEE,
  status: "scheduled",
  start_time: at(start),
  end_time: at(end),
  ...extra,
});
/** Blokada czasu: `salon_id` to salon pracownika z joinu employees. */
const block = (start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id: "bbbbbbbb-0000-4000-8000-000000000001",
  employee_id: EMPLOYEE,
  salon_id: SALON,
  start_time: at(start),
  end_time: at(end),
  ...extra,
});

function post(body: unknown = validBody) {
  return POST(createMockRequest("http://localhost:3000/api/deposits/blik-booking", { method: "POST", body }));
}

type Ok = {
  success: true;
  data: {
    appointmentId: string;
    startTime: string;
    endTime: string;
    depositAmount: number;
    blik: { phone: string; recipient: string; title: string };
    status: string;
    depositPaid: boolean;
  };
};
type Err = { success: false; error: string; code?: string; details?: Record<string, string> };

/**
 * Szczegóły do SMS (WHERE po `appointments.id` i `appointments.salon_id`):
 * wiersz wizyty z kolumnami z joinów klienta, usługi i pracownika.
 */
const detailsRow = (extra: Record<string, unknown> = {}) => ({
  id: APPOINTMENT,
  salon_id: SALON,
  clientFirstName: null,
  clientPhone: null,
  serviceName: "Strzyzenie",
  employeeFirstName: "Anna",
  employeeLastName: "Testowa",
  ...extra,
});

/**
 * Kolejka zapytań ścieżki szczęśliwej: salon, licznik limitu salonu (pusty),
 * licznik limitu gościa (pusty), kolizje, blokady, szczegóły do SMS.
 */
function primeHappyPath(details: Record<string, unknown>[] = [detailsRow()]) {
  h.queue.push([salonRow()], [], [], [], [], details);
}

/** Kolejka personelu tego salonu (bez liczników): salon, kolizje, blokady, szczegóły do SMS. */
function primeStaffPath(details: Record<string, unknown>[] = [detailsRow()]) {
  h.queue.push([salonRow()], [], [], details);
}

const insertedTables = () => h.insert.mock.calls.map((c) => c[0]);

beforeEach(() => {
  // Stały zegar: bez niego terminy z 2026-12-01 stałyby się przeszłością.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  h.queue.length = 0;
  h.selectArgs.length = 0;
  h.selects.length = 0;
  h.executeArgs.length = 0;
  h.events.length = 0;
  h.selectCalls = 0;
  h.failAt = 0;
  h.insertError = null;
  h.insertResult = [
    {
      id: APPOINTMENT,
      salonId: SALON,
      startTime: at("10:00"),
      endTime: at("11:00"),
      status: "scheduled",
      depositPaid: false,
    },
  ];
  h.session.mockResolvedValue(null);
  h.salonCtx.mockResolvedValue(null);
  h.refs.mockResolvedValue(null);
  h.calc.mockResolvedValue({ ok: true, required: true, amount: 50, serviceName: "Strzyzenie" });
  h.rate.mockReturnValue({ success: true, remaining: 4, reset: 60_000 });
  h.sms.mockResolvedValue({ success: true, notificationId: "notif-1" });
});

const PRIVATE_DIGITS = ["000600703", "000600700", "000 600 700", "000600701", "000600705"];

/**
 * Argumenty logów jako tekst. Sam `JSON.stringify(new Error(...))` daje `{}`,
 * a prawdziwy logger zachowuje treść błędu — replacer ją przenosi.
 */
function serializeLogCalls(calls: unknown[][]): string {
  return JSON.stringify(calls, (_k, v: unknown) =>
    v instanceof Error ? { name: v.name, message: v.message, stack: v.stack, cause: v.cause } : v
  );
}

// Prywatność: po każdym teście żaden log nie zawiera numeru BLIK ani telefonu gościa.
afterEach(() => {
  const logged = serializeLogCalls(Object.values(h.logger).flatMap((fn) => fn.mock.calls));
  for (const digits of PRIVATE_DIGITS) {
    expect(logged, `log zawiera ${digits}`).not.toContain(digits);
  }
  expect(h.dbTouched).not.toHaveBeenCalled();
  // Nigdy, w żadnej ścieżce, wiersz płatności zadatku.
  expect(insertedTables()).not.toContain(depositPayments);
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Kontrola strażnika logów ───────────────────────────────────────────────

describe("strażnik prywatności logów", () => {
  it("log z obiektem Error, którego message zawiera numer, zostałby wykryty", () => {
    const calls = [["[BlikBooking] failed", { error: new Error(`params: ${BLIK_PHONE}`) }]];
    // Bez replacera treść błędu ginie — strażnik byłby ślepy.
    expect(JSON.stringify(calls)).not.toContain("000600703");
    const logged = serializeLogCalls(calls);
    expect(PRIVATE_DIGITS.filter((d) => logged.includes(d))).toEqual(["000600703"]);
  });

  it("numer w cause błędu też zostałby wykryty", () => {
    const calls = [["x", Object.assign(new Error("db"), { cause: new Error(`params: ${GUEST_PHONE_E164}`) })]];
    expect(serializeLogCalls(calls)).toContain("000600700");
  });
});

// ─── 201 ────────────────────────────────────────────────────────────────────

describe("201 — wizyta scheduled/false z danymi BLIK", () => {
  it("gość: kwota serwerowa, numer i nazwa salonu, tytuł przelewu; zapis tylko wizyty", async () => {
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post());

    expect(status).toBe(201);
    expect(body).toEqual({
      success: true,
      data: {
        appointmentId: APPOINTMENT,
        startTime: iso("10:00"),
        endTime: iso("11:00"),
        depositAmount: 50,
        blik: { phone: BLIK_PHONE, recipient: SALON_NAME, title: "Zadatek MH-A1B2C3" },
        status: "scheduled",
        depositPaid: false,
      },
    });

    expect(insertedTables()).toEqual([appointments]);
    expect(h.insertValues).toHaveBeenCalledTimes(1);
    expect(h.insertValues.mock.calls[0]![0]).toMatchObject({
      salonId: SALON,
      employeeId: EMPLOYEE,
      serviceId: SERVICE,
      variantId: null,
      clientId: null,
      bookedByUserId: null,
      status: "scheduled",
      depositPaid: false,
      depositAmount: "50",
      guestName: "Jan Testowy",
      guestPhone: GUEST_PHONE_E164,
      startTime: at("10:00"),
      endTime: at("11:00"),
    });
    // Rezerwacja online: zdarzenie pomiaru z salonem zapisanej wizyty.
    expect(mockRecordFirstOnlineBooking).toHaveBeenCalledTimes(1);
    expect(mockRecordFirstOnlineBooking).toHaveBeenCalledWith(SALON);
  });

  it("log info po sukcesie: tylko salonId, appointmentId i kwota", async () => {
    primeHappyPath();
    await post();
    const success = h.logger.info.mock.calls.find((c) => String(c[0]).includes("created"));
    expect(success?.[1]).toEqual({ salonId: SALON, appointmentId: APPOINTMENT, amount: 50 });
  });

  it("zalogowany klient portalu: bookedByUserId z sesji, bez pól gościa → 201", async () => {
    h.session.mockResolvedValue({ user: { id: "user-1", email: "klient@example.invalid" } });
    primeHappyPath();
    const { status } = await parseResponse<Ok>(
      await post({ ...validBody, guestName: undefined, guestPhone: undefined })
    );
    expect(status).toBe(201);
    expect(h.insertValues.mock.calls[0]![0]).toMatchObject({ bookedByUserId: "user-1", guestPhone: null });
    expect(h.calc.mock.calls[0]![0]).toMatchObject({ sessionUser: { id: "user-1" } });
  });

  it("kwota w odpowiedzi i zapisie jest serwerowa, nie z body (50.004 → 50)", async () => {
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post({ ...validBody, depositAmount: "50.004" }));
    expect(status).toBe(201);
    expect(body.data.depositAmount).toBe(50);
    expect(h.insertValues.mock.calls[0]![0]).toMatchObject({ depositAmount: "50" });
  });

  it("forSalon wyłącznie z salonId z body; każde zapytanie z jawną listą kolumn", async () => {
    primeHappyPath();
    await post();
    expect(h.forSalon.mock.calls.map((c) => c[0])).toEqual([SALON, SALON]);
    // Trzy transakcje: odczyt salonu, potem liczniki + kolizja + blokady + zapis
    // razem, potem szczegóły do SMS.
    expect(h.raw.mock.calls.map((c) => c[0])).toEqual([SALON, SALON, SALON]);
    expect(h.selectArgs).toHaveLength(6);
    for (const cols of h.selectArgs) {
      expect(cols).toBeTypeOf("object");
      expect(Object.keys(cols as object).length).toBeGreaterThan(0);
    }
    expect(Object.keys(h.insertReturning.mock.calls[0]![0] as object).sort()).toEqual(
      // salonId: salon zapisanej wizyty do zdarzenia pomiaru `first_online_booking`.
      ["depositPaid", "endTime", "id", "salonId", "startTime", "status"]
    );
  });

  it("assertSalonRefs dostaje salonId z body i wszystkie refy (z wariantem)", async () => {
    h.queue.push([{ ...salonRow(), variantRowId: VARIANT }], [], [], [], [], [detailsRow()]);
    await post({ ...validBody, variantId: VARIANT });
    expect(h.refs).toHaveBeenCalledWith(SALON, {
      clientId: null,
      employeeId: EMPLOYEE,
      serviceId: SERVICE,
      variantId: VARIANT,
      // Wykonawca wizyty musi przyjmować klientów (recepcja → ten sam 400).
      employeeMustTakeBookings: true,
    });
  });

  it("clientId od osoby spoza personelu jest pomijany; personel tego salonu go podpina", async () => {
    primeHappyPath();
    await post({ ...validBody, clientId: CLIENT });
    expect(h.insertValues.mock.calls[0]![0]).toMatchObject({ clientId: null });

    vi.clearAllMocks();
    h.session.mockResolvedValue({ user: { id: "owner-1" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    h.refs.mockResolvedValue(null);
    h.calc.mockResolvedValue({ ok: true, required: true, amount: 50, serviceName: "Strzyzenie" });
    h.rate.mockReturnValue({ success: true, remaining: 4, reset: 60_000 });
    primeStaffPath();
    expect((await post({ ...validBody, clientId: CLIENT })).status).toBe(201);
    expect(h.insertValues.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT });
    // Personel tego salonu — nie rezerwacja online, bez zdarzenia pomiaru.
    expect(mockRecordFirstOnlineBooking).not.toHaveBeenCalled();
  });

  it("wizyta tego pracownika zapisana pod innym salonem nie trafia w warunek kolizji → 201", async () => {
    h.queue.push([salonRow()], [], [], [appt("10:30", "11:30", { salon_id: OTHER_SALON })], []);
    expect((await post()).status).toBe(201);
  });

  it("styk z istniejącą wizytą (11–12 po 10–11) i anulowana w tym terminie → 201", async () => {
    h.queue.push(
      [salonRow()],
      [],
      [],
      [appt("11:00", "12:00"), appt("10:00", "11:00", { status: "cancelled" })],
      []
    );
    expect((await post()).status).toBe(201);
  });

  it("blokada INNEGO pracownika albo pracownika innego salonu → 201", async () => {
    h.queue.push(
      [salonRow()],
      [],
      [],
      [],
      [block("10:00", "11:00", { employee_id: OTHER_EMPLOYEE }), block("10:00", "11:00", { salon_id: OTHER_SALON })]
    );
    expect((await post()).status).toBe(201);
  });
});

// ─── SMS do klienta ─────────────────────────────────────────────────────────

/** Inny numer testowy: gdyby SMS czytał numer drugi raz, dostałby właśnie ten. */
const OTHER_BLIK_PHONE = "+48000600705";
const STAFF_CLIENT_PHONE = "+48000600701";

const smsArgs = () => h.sms.mock.calls[0]![0] as Record<string, unknown>;

describe("SMS z numerem BLIK, kwotą i tytułem — tylko po 201", () => {
  it("gość: dokładnie jeden SMS na telefon gościa; numer i tytuł identyczne z data.blik", async () => {
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post());

    expect(status).toBe(201);
    expect(h.sms).toHaveBeenCalledTimes(1);
    expect(smsArgs().blikPhone).toBe(body.data.blik.phone);
    expect(smsArgs().title).toBe(body.data.blik.title);
    expect(smsArgs()).toEqual({
      clientPhone: GUEST_PHONE_E164,
      clientName: "Jan Testowy",
      serviceName: "Strzyzenie",
      employeeName: "Anna Testowa",
      appointmentDate: at("10:00"),
      salonName: SALON_NAME,
      salonId: SALON,
      blikPhone: BLIK_PHONE,
      amount: 50,
      title: "Zadatek MH-A1B2C3",
    });
  });

  it("numer do SMS to zmienna z odczytu trasy — inny numer w bazie przy drugim odczycie nie trafia do SMS", async () => {
    // Szczegóły niosą inny numer, a kolejne zapytanie zwróciłoby salon z innym
    // numerem: trasa, która czyta numer drugi raz, wysłałaby OTHER_BLIK_PHONE.
    primeHappyPath([detailsRow({ blikPhone: OTHER_BLIK_PHONE })]);
    h.queue.push([salonRow(OTHER_BLIK_PHONE)]);
    const { status, body } = await parseResponse<Ok>(await post());

    expect(status).toBe(201);
    expect(body.data.blik.phone).toBe(BLIK_PHONE);
    expect(smsArgs().blikPhone).toBe(BLIK_PHONE);
    expect(JSON.stringify(h.sms.mock.calls)).not.toContain(OTHER_BLIK_PHONE);
  });

  it("SMS dopiero po zapisie wizyty", async () => {
    primeHappyPath();
    await post();
    expect(h.sms.mock.invocationCallOrder[0]!).toBeGreaterThan(h.insertValues.mock.invocationCallOrder[0]!);
  });

  it("personel z klientem z kartoteki: SMS na telefon z kartoteki, z clientId i imieniem klienta", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-1" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    primeStaffPath([detailsRow({ clientFirstName: "Maria", clientPhone: STAFF_CLIENT_PHONE })]);
    const { status, body } = await parseResponse<Ok>(
      await post({ ...validBody, clientId: CLIENT, guestName: undefined, guestPhone: undefined })
    );

    expect(status).toBe(201);
    expect(h.sms).toHaveBeenCalledTimes(1);
    expect(smsArgs()).toMatchObject({
      clientPhone: STAFF_CLIENT_PHONE,
      clientName: "Maria",
      clientId: CLIENT,
      blikPhone: body.data.blik.phone,
      title: body.data.blik.title,
    });
  });

  it("brak telefonu (klient portalu bez pól gościa, bez kartoteki) → 201 bez SMS", async () => {
    h.session.mockResolvedValue({ user: { id: "user-1" } });
    primeHappyPath();
    const res = await post({ ...validBody, guestName: undefined, guestPhone: undefined });
    expect(res.status).toBe(201);
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("odczyt szczegółów przez forSalon(salonId) z jawną listą kolumn i warunkiem na id wizyty i salon", async () => {
    primeHappyPath();
    await post();
    expect(h.forSalon.mock.calls.at(-1)![0]).toBe(SALON);
    expect(Object.keys(h.selectArgs[5] as object).sort()).toEqual(
      ["clientFirstName", "clientPhone", "employeeFirstName", "employeeLastName", "serviceName"]
    );
  });

  it("szczegóły dla wizyty innego salonu nie przechodzą WHERE → 201 bez SMS", async () => {
    primeHappyPath([detailsRow({ salon_id: OTHER_SALON })]);
    expect((await post()).status).toBe(201);
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("SMS rzuca błąd z numerami → ta sama odpowiedź 201; log: id wizyty i tożsamość błędu", async () => {
    primeHappyPath();
    const ok = await parseResponse<Ok>(await post());

    vi.clearAllMocks();
    h.queue.length = 0;
    h.session.mockResolvedValue(null);
    h.refs.mockResolvedValue(null);
    h.calc.mockResolvedValue({ ok: true, required: true, amount: 50, serviceName: "Strzyzenie" });
    h.rate.mockReturnValue({ success: true, remaining: 4, reset: 60_000 });
    h.sms.mockRejectedValue(new Error(`SMSAPI: ${GUEST_PHONE_E164} ${BLIK_PHONE}`));
    primeHappyPath();
    const failed = await parseResponse<Ok>(await post());

    expect(failed).toEqual(ok);
    const call = h.logger.warn.mock.calls.find((c) => String(c[0]).includes("SMS failed"));
    expect(call?.[1]).toEqual({ appointmentId: APPOINTMENT, errorName: "Error" });
  });

  it("błąd odczytu szczegółów → 201 bez SMS, log bez treści błędu", async () => {
    primeHappyPath();
    h.failAt = 6;
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body.data.blik.phone).toBe(BLIK_PHONE);
    expect(h.sms).not.toHaveBeenCalled();
    const call = h.logger.warn.mock.calls.find((c) => String(c[0]).includes("SMS failed"));
    expect(call?.[1]).toEqual({ appointmentId: APPOINTMENT, errorName: "Error" });
  });

  it.each<[string, () => void, Record<string, unknown>?]>([
    ["409 brak numeru BLIK", () => h.queue.push([salonRow(null)])],
    ["409 termin zajęty", () => h.queue.push([salonRow()], [], [], [appt("10:30", "11:30")], [], [detailsRow()])],
    ["409 wyścig EXCLUDE", () => {
      primeHappyPath();
      h.insertError = wrapped({ code: "23P01", constraint_name: "appointments_no_overlap" });
    }],
    ["400 zła kwota", () => {
      h.calc.mockResolvedValue({ ok: true, required: true, amount: 60, serviceName: "S" });
      primeHappyPath();
    }],
    ["400 walidacja", () => primeHappyPath(), { employeeId: undefined }],
    ["429 limit", () => {
      h.rate.mockReturnValue({ success: false, remaining: 0, reset: 30_000 });
      primeHappyPath();
    }],
    ["503 wyliczenie kwoty", () => {
      h.calc.mockRejectedValue(new Error("db down"));
      primeHappyPath();
    }],
    ["500 insert bez wiersza", () => {
      primeHappyPath();
      h.insertResult = [];
    }],
  ])("%s → bez SMS", async (_n, arrange, patch = {}) => {
    arrange();
    const res = await post({ ...validBody, ...patch });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.sms).not.toHaveBeenCalled();
  });
});

// ─── 401 / 403 nie dotyczą ──────────────────────────────────────────────────

describe("401/403 nie dotyczą — trasa publiczna", () => {
  it("gość bez sesji przechodzi (bez requireAuth i bez kontekstu salonu)", async () => {
    primeHappyPath();
    expect((await post()).status).toBe(201);
    expect(h.salonCtx).not.toHaveBeenCalled();
  });
});

// ─── 400 ────────────────────────────────────────────────────────────────────

describe("400 — walidacja, kwota, brak wymogu zadatku, obce refy", () => {
  it.each([
    ["brak employeeId", { employeeId: undefined }, "employeeId"],
    ["brak serviceId", { serviceId: undefined }, "serviceId"],
    ["zły salonId", { salonId: "abc" }, "salonId"],
    ["koniec przed początkiem", { startTime: iso("11:00"), endTime: iso("10:00") }, "endTime"],
    ["kwota 0", { depositAmount: 0 }, "depositAmount"],
    ["zły telefon gościa", { guestPhone: "+48 000 600 70" }, "guestPhone"],
  ])("%s → 400 VALIDATION_FAILED, bez zapytań", async (_n, patch, field) => {
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, ...patch }));
    expect(status).toBe(400);
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(Object.keys(body.details ?? {})).toContain(field);
    expect(h.forSalon).not.toHaveBeenCalled();
    expect(h.calc).not.toHaveBeenCalled();
  });

  it("błąd schematu: do logu same nazwy pól", async () => {
    await post({ ...validBody, guestPhone: "+48 000 600 70", employeeId: "x" });
    const call = h.logger.warn.mock.calls.find((c) => String(c[0]).includes("Validation failed"));
    expect(call?.[1]).toEqual({ fields: expect.arrayContaining(["employeeId", "guestPhone"]) });
  });

  it("niepoprawny JSON → 400", async () => {
    const res = await POST(
      new Request("http://localhost:3000/api/deposits/blik-booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: `{"guestPhone":"${TEST_PHONE}"`,
      })
    );
    expect(res.status).toBe(400);
  });

  it.each([
    ["bez imienia", { guestName: undefined }, "Imię i nazwisko jest wymagane (min. 2 znaki)"],
    ["bez telefonu", { guestPhone: undefined }, "Podaj prawidłowy numer telefonu (9 cyfr)"],
  ])("gość %s → 400", async (_n, patch, msg) => {
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, ...patch }));
    expect(status).toBe(400);
    expect(body.error).toBe(msg);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("kwota z body różna od serwerowej → 400, bez odczytu salonu i zapisu", async () => {
    h.calc.mockResolvedValue({ ok: true, required: true, amount: 60, serviceName: "Strzyzenie" });
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(400);
    expect(body.error).toBe("Nieprawidłowa kwota zadatku. Odśwież stronę i spróbuj ponownie.");
    expect(h.forSalon).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["usługa bez wymogu zadatku", { ok: true, required: false, amount: 0, serviceName: "S" }],
    ["wymóg z kwotą 0", { ok: true, required: true, amount: 0, serviceName: "S" }],
  ])("%s → 400 DEPOSIT_NOT_APPLICABLE", async (_n, calc) => {
    h.calc.mockResolvedValue(calc);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(400);
    expect(body.code).toBe("DEPOSIT_NOT_APPLICABLE");
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("obcy employeeId/serviceId (assertSalonRefs) → 400, bez wyliczenia i zapisu", async () => {
    h.refs.mockResolvedValue(
      Response.json({ success: false, error: "Nieprawidlowe dane dla tego salonu" }, { status: 400 })
    );
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, employeeId: OTHER_EMPLOYEE }));
    expect(status).toBe(400);
    expect(body.error).toBe("Nieprawidlowe dane dla tego salonu");
    expect(h.calc).not.toHaveBeenCalled();
    expect(h.forSalon).not.toHaveBeenCalled();
  });
});

// ─── 404 ────────────────────────────────────────────────────────────────────

describe("404 — usługa, wariant, salon", () => {
  it.each([
    ["service_not_found", SERVICE_UNAVAILABLE],
    ["variant_not_found", VARIANT_UNAVAILABLE],
  ])("%s → 404", async (error, msg) => {
    h.calc.mockResolvedValue({ ok: false, error });
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(404);
    expect(body.error).toBe(msg);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("salon niewidoczny w kontekście forSalon → 404, bez zapisu", async () => {
    h.queue.push([]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(404);
    expect(body.error).toBe("Nie znaleziono salonu.");
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("wariant w body, a odczyt salonu go nie widzi → 404 z tekstem wariantu, bez zapisu", async () => {
    h.queue.push([salonRow()]);
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, variantId: VARIANT }));
    expect(status).toBe(404);
    expect(body).toEqual({ success: false, error: VARIANT_UNAVAILABLE });
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("usługa niewidoczna w odczycie salonu → 404 z tekstem usługi, bez zapisu", async () => {
    h.queue.push([{ ...salonRow(), serviceDuration: null }]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(404);
    expect(body).toEqual({ success: false, error: SERVICE_UNAVAILABLE });
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });
});

// ─── Termin w przeszłości ───────────────────────────────────────────────────

const PAST_START_BODY = {
  success: false,
  error: PAST_START_MESSAGE,
  code: "VALIDATION_FAILED",
  details: { startTime: PAST_START_MESSAGE },
};

/** Body z początkiem przesuniętym względem NOW i wizytą 60 min. */
const bodyStartingAt = (offsetMs: number) => ({
  ...validBody,
  startTime: isoFromNow(offsetMs),
  endTime: isoFromNow(offsetMs + 60 * MINUTE_MS),
});

describe("termin w przeszłości — tolerancja 5 min względem zegara serwera", () => {
  it.each([
    ["dokładnie 5 min temu", -5 * MINUTE_MS],
    ["za minutę", MINUTE_MS],
  ])("początek %s → 201", async (_n, offset) => {
    primeHappyPath();
    expect((await post(bodyStartingAt(offset))).status).toBe(201);
  });

  it("początek 5 min i 1 ms temu → 400 VALIDATION_FAILED przed sesją i bazą", async () => {
    primeHappyPath();
    const { status, body } = await parseResponse<Err>(await post(bodyStartingAt(-5 * MINUTE_MS - 1)));
    expect(status).toBe(400);
    expect(body).toEqual(PAST_START_BODY);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.forSalon).not.toHaveBeenCalled();
    expect(h.calc).not.toHaveBeenCalled();
    expect(h.refs).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
    const call = h.logger.warn.mock.calls.find((c) => String(c[0]).includes("Validation failed"));
    expect(call?.[1]).toEqual({ fields: ["startTime"] });
  });

  it("przeszłość i zła kwota → 400 z tekstem przeszłości, nie kwoty", async () => {
    h.calc.mockResolvedValue({ ok: true, required: true, amount: 60, serviceName: "Strzyzenie" });
    const { status, body } = await parseResponse<Err>(await post(bodyStartingAt(-60 * MINUTE_MS)));
    expect(status).toBe(400);
    expect(body).toEqual(PAST_START_BODY);
  });
});

// ─── Długość wizyty z usługi i wariantu ─────────────────────────────────────

const DURATION_MISMATCH_BODY = {
  success: false,
  error: "Czas wizyty nie zgadza się z wybraną usługą. Odśwież stronę i spróbuj ponownie.",
  code: "BOOKING_DURATION_MISMATCH",
};

describe("długość wizyty = baseDuration usługi + durationModifier wariantu z bazy", () => {
  it.each([
    ["59 min", "10:59"],
    ["61 min", "11:01"],
  ])("usługa 60 min, wizyta %s → 400 BOOKING_DURATION_MISMATCH przed kalendarzem", async (_n, end) => {
    primeHappyPath();
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, endTime: iso(end) }));
    expect(status).toBe(400);
    expect(body).toEqual(DURATION_MISMATCH_BODY);
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
    expect(h.selectCalls).toBe(1); // kalendarz nieodpytywany
  });

  it("log niezgodności: salonId, serviceId, długość żądana i oczekiwana", async () => {
    primeHappyPath();
    await post({ ...validBody, endTime: iso("10:59") });
    const call = h.logger.warn.mock.calls.find((c) => String(c[0]).includes("duration mismatch"));
    expect(call?.[1]).toEqual({ salonId: SALON, serviceId: SERVICE, requestedMinutes: 59, expectedMinutes: 60 });
  });

  it("usługa 60 min, wizyta 60 min → 201", async () => {
    primeHappyPath();
    expect((await post()).status).toBe(201);
  });

  it.each<[string, number | null, string, number]>([
    ["modyfikator 15, wizyta 75 min", 15, "11:15", 201],
    ["modyfikator 15, wizyta 60 min", 15, "11:00", 400],
    ["modyfikator null, wizyta 60 min", null, "11:00", 201],
  ])("wariant: %s → %i", async (_n, modifier, end, expectedStatus) => {
    h.queue.push(
      [{ ...salonRow(), variantRowId: VARIANT, variantDurationModifier: modifier }],
      [],
      [],
      [],
      [],
      [detailsRow()]
    );
    const res = await post({ ...validBody, variantId: VARIANT, endTime: iso(end) });
    expect(res.status).toBe(expectedStatus);
    if (expectedStatus === 400) {
      expect(await res.json()).toEqual(DURATION_MISMATCH_BODY);
      expect(h.insert).not.toHaveBeenCalled();
    }
  });

  it("zła długość i brak numeru BLIK → 400 długości, nie 409", async () => {
    h.queue.push([salonRow(null)]);
    const { status, body } = await parseResponse<Err>(await post({ ...validBody, endTime: iso("10:59") }));
    expect(status).toBe(400);
    expect(body).toEqual(DURATION_MISMATCH_BODY);
  });

  it("odczyt salonu: numer, data zgody, dane odbiorcy i długość usługi w jednym zapytaniu", async () => {
    primeHappyPath();
    await post();
    expect(Object.keys(h.selectArgs[0] as object).sort()).toEqual([
      "blikConsentAt",
      "blikPhone",
      "name",
      "phone",
      "serviceDuration",
      "variantDurationModifier",
      "variantRowId",
    ]);
  });
});

// ─── Log wyniku SMS ─────────────────────────────────────────────────────────

const OK_BODY = {
  success: true,
  data: {
    appointmentId: APPOINTMENT,
    startTime: iso("10:00"),
    endTime: iso("11:00"),
    depositAmount: 50,
    blik: { phone: BLIK_PHONE, recipient: SALON_NAME, title: "Zadatek MH-A1B2C3" },
    status: "scheduled",
    depositPaid: false,
  },
};

const logCallsMatching = (fn: typeof h.logger.warn, text: string) =>
  fn.mock.calls.filter((c) => String(c[0]).includes(text));

describe("log wyniku SMS — id wizyty i powód z zamkniętej listy", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["numer testowy", { success: false, skipped: "test_phone", error: SMS_TEST_PHONE_ERROR }, "test_phone"],
    ["brak dostawcy", { success: false, error: SMS_PROVIDER_UNAVAILABLE_ERROR }, "provider_unavailable"],
    ["błąd wysyłki", { success: false, error: SMS_SEND_FAILED_ERROR }, "send_failed"],
    [
      "zły numer",
      { success: false, error: "Invalid phone number: +48 *** *** 700. Expected 9 digits or +48 followed by 9 digits." },
      "rejected",
    ],
  ])("%s → 201 bez zmian; warn z appointmentId i powodem", async (_n, result, reason) => {
    h.sms.mockResolvedValue(result);
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post());

    expect(status).toBe(201);
    expect(body).toEqual(OK_BODY);
    const calls = logCallsMatching(h.logger.warn, "Booking SMS not sent");
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toEqual({ appointmentId: APPOINTMENT, reason });
    const logged = serializeLogCalls(Object.values(h.logger).flatMap((fn) => fn.mock.calls));
    expect(logged).not.toContain("Invalid phone");
    expect(logged).not.toContain("***");
  });

  it.each<[string, unknown]>([
    ["SMS wysłany", { success: true, notificationId: "notif-1" }],
    ["atrapa bez wyniku (undefined, jak w teście pg)", undefined],
  ])("%s → 201 bez wpisu o błędzie, niewysłaniu ani pominięciu", async (_n, result) => {
    h.sms.mockResolvedValue(result);
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body).toEqual(OK_BODY);
    expect(logCallsMatching(h.logger.warn, "Booking SMS failed")).toHaveLength(0);
    expect(logCallsMatching(h.logger.warn, "Booking SMS not sent")).toHaveLength(0);
    expect(logCallsMatching(h.logger.info, "Booking SMS skipped")).toHaveLength(0);
  });

  it("klient portalu bez telefonu → info „skipped” z powodem no_phone", async () => {
    h.session.mockResolvedValue({ user: { id: "user-1" } });
    primeHappyPath();
    expect((await post({ ...validBody, guestName: undefined, guestPhone: undefined })).status).toBe(201);
    const calls = logCallsMatching(h.logger.info, "Booking SMS skipped");
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toEqual({ appointmentId: APPOINTMENT, reason: "no_phone" });
  });

  it("szczegóły wizyty niewidoczne (inny salon) → info „skipped” z powodem no_details", async () => {
    primeHappyPath([detailsRow({ salon_id: OTHER_SALON })]);
    expect((await post()).status).toBe(201);
    const calls = logCallsMatching(h.logger.info, "Booking SMS skipped");
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toEqual({ appointmentId: APPOINTMENT, reason: "no_details" });
  });
});

// ─── 409 ────────────────────────────────────────────────────────────────────

describe("409 — termin, blokada, brak numeru BLIK, wyścig", () => {
  it("nakładająca się wizyta tego pracownika → 409, bez zapisu", async () => {
    h.queue.push([salonRow()], [], [], [appt("10:30", "11:30")], []);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body.error).toBe("Wybrany termin jest już zajęty. Wybierz inny termin.");
    expect(h.insert).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain(BLIK_PHONE);
  });

  it("blokada czasu tego pracownika → 409, bez zapisu", async () => {
    h.queue.push([salonRow()], [], [], [], [block("10:59", "18:00")]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body.error).toBe("Pracownik nie jest dostępny w wybranym terminie.");
    expect(h.insert).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain(BLIK_PHONE);
  });

  it.each([
    ["brak klucza", undefined],
    ["null", null],
    ["pusty napis", ""],
    ["same spacje", "   "],
    ["nie napis", 600700800],
  ])("numer BLIK: %s → 409 DEPOSIT_BLIK_NOT_CONFIGURED z telefonem salonu, bez zapisu", async (_n, blik) => {
    // Bez domyślnego argumentu fikstury: `undefined` ma znaczyć „brak klucza”.
    h.queue.push([{ ...salonRow(), blikPhone: blik }]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body).toEqual({
      success: false,
      code: "DEPOSIT_BLIK_NOT_CONFIGURED",
      error: `Ten salon nie przyjmuje teraz rezerwacji online z zadatkiem. Zadzwoń: ${SALON_PHONE}`,
    });
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.selectCalls).toBe(1); // kalendarz nieodpytywany
  });

  it.each([
    ["brak klucza", undefined],
    ["null", null],
    ["pusty napis", ""],
    ["same spacje", "   "],
    ["liczba", 1763683200000],
    ["napis, który nie jest datą", "nie-data"],
    ["obiekt", { at: BLIK_CONSENT_AT }],
  ])(
    "data zgody BLIK: %s przy ustawionym numerze → 409 DEPOSIT_BLIK_NOT_CONFIGURED z telefonem salonu, bez zapisu i SMS, numer poza odpowiedzią i logami",
    async (_n, consentAt) => {
      const row: Record<string, unknown> = { ...salonRow() };
      if (consentAt === undefined) delete row.blikConsentAt;
      else row.blikConsentAt = consentAt;
      h.queue.push([row]);
      const res = await post();
      const text = await res.text();
      expect(res.status).toBe(409);
      expect(JSON.parse(text)).toEqual({
        success: false,
        code: "DEPOSIT_BLIK_NOT_CONFIGURED",
        error: `Ten salon nie przyjmuje teraz rezerwacji online z zadatkiem. Zadzwoń: ${SALON_PHONE}`,
      });
      expect(text).not.toContain(BLIK_PHONE);
      expect(text).not.toContain("000600703");
      expect(h.insert).not.toHaveBeenCalled();
      expect(h.selectCalls).toBe(1); // kalendarz nieodpytywany
      expect(h.sms).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalledWith(
        "[BlikBooking API] Deposit booking refused — salon has no BLIK consent",
        { salonId: SALON, serviceId: SERVICE }
      );
      const logged = JSON.stringify(Object.values(h.logger).flatMap((fn) => fn.mock.calls));
      expect(logged).not.toContain(BLIK_PHONE);
      expect(logged).not.toContain("000600703");
    }
  );

  it("brak numeru BLIK i brak daty zgody → 409, w logu ostrzeżenie o braku numeru, nie o braku zgody", async () => {
    const row: Record<string, unknown> = { ...salonRow(null) };
    delete row.blikConsentAt;
    h.queue.push([row]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body.code).toBe("DEPOSIT_BLIK_NOT_CONFIGURED");
    expect(h.logger.warn).toHaveBeenCalledWith(
      "[BlikBooking API] Deposit booking refused — salon has no BLIK number",
      { salonId: SALON, serviceId: SERVICE }
    );
    expect(h.logger.warn).not.toHaveBeenCalledWith(
      "[BlikBooking API] Deposit booking refused — salon has no BLIK consent",
      expect.anything()
    );
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("brak numeru BLIK i telefonu salonu → zdanie bez numeru", async () => {
    h.queue.push([salonRow(null, null)]);
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body.error).toBe("Ten salon nie przyjmuje teraz rezerwacji online z zadatkiem.");
  });

  it("numeru BLIK nie ma w ciele 409 innego niż brak numeru (zajęty termin przy ustawionym numerze)", async () => {
    h.queue.push([salonRow()], [], [], [appt("10:00", "11:00")], []);
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.text()).not.toContain("000600703");
  });

  it.each([
    ["EXCLUDE 23P01", wrapped({ code: "23P01", constraint_name: "appointments_no_overlap" })],
    ["zakleszczenie 40P01 przy sprawdzaniu EXCLUDE", wrapped(deadlock())],
  ])("wyścig przy zapisie (%s) → 409", async (_n, err) => {
    primeHappyPath();
    h.insertError = err;
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(409);
    expect(body.error).toBe("Wybrany termin jest już zajęty. Wybierz inny termin.");
    expect(JSON.stringify(body)).not.toContain(BLIK_PHONE);
  });
});

describe("201 — zgoda BLIK bez wersji", () => {
  it("numer i poprawna data zgody bez blikConsentVersion → 201 z numerem BLIK i SMS", async () => {
    const row: Record<string, unknown> = { ...salonRow() };
    expect(row).not.toHaveProperty("blikConsentVersion");
    h.queue.push([row], [], [], [], [], [detailsRow()]);
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body.data.blik.phone).toBe(BLIK_PHONE);
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.sms).toHaveBeenCalledTimes(1);
  });
});

// ─── 429 / 500 / 503 ────────────────────────────────────────────────────────

describe("429, 500, 503", () => {
  it("limit IP wyczerpany → 429 z Retry-After, przed czymkolwiek", async () => {
    h.rate.mockReturnValue({ success: false, remaining: 0, reset: 30_000 });
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(h.session).not.toHaveBeenCalled();
    expect(h.forSalon).not.toHaveBeenCalled();
  });

  it("błąd zapisu (inny niż EXCLUDE) → 500; log bez treści błędu z parametrami zapytania", async () => {
    primeHappyPath();
    h.insertError = Object.assign(
      new Error(`Failed query: insert into appointments\nparams: Jan,${GUEST_PHONE_E164},${BLIK_PHONE}`),
      { cause: { code: "23502" } }
    );
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(500);
    expect(body.error).toBe("Nie udało się utworzyć rezerwacji");
    const call = h.logger.error.mock.calls.find((c) => String(c[0]).includes("failed"));
    expect(call?.[1]).toEqual({ salonId: SALON, errorName: "Error", errorCode: "23502" });
  });

  it("błąd odczytu kalendarza → 500, bez zapisu", async () => {
    h.queue.push([salonRow()], [], []);
    h.failAt = 4;
    expect((await post()).status).toBe(500);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("insert bez zwróconego wiersza → 500", async () => {
    primeHappyPath();
    h.insertResult = [];
    expect((await post()).status).toBe(500);
  });

  it("wyliczenie kwoty rzuca → 503 z Retry-After, bez zapisu", async () => {
    h.calc.mockRejectedValue(new Error(`params: ${GUEST_PHONE_E164}`));
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(h.forSalon).not.toHaveBeenCalled();
  });

  it("kwota nie jest liczbą skończoną → 503, bez zapisu", async () => {
    h.calc.mockResolvedValue({ ok: true, required: true, amount: Number.NaN, serviceName: "S" });
    expect((await post()).status).toBe(503);
    expect(h.insert).not.toHaveBeenCalled();
  });
});

// ─── Limit salonu: 20 rezerwacji z zadatkiem na 24 h ────────────────────────

const RATE_LIMIT_MESSAGE = "Zbyt wiele żądań. Spróbuj ponownie później.";
const SALON_LIMIT = 20;
const LOCK_TIMEOUT_SQL = "set local lock_timeout = '5s'";
const ADVISORY_LOCK_SQL = "select pg_advisory_xact_lock(730201, hashtext($1))";

/** Wynik licznika: `n` wierszy bez filtra WHERE (gramatyka `sqlMatches` nie zna `is not null`). */
const counterRows = (n: number) => ({
  unfiltered: Array.from({ length: n }, (_, i) => ({ id: `cccccccc-0000-4000-8000-${String(i).padStart(12, "0")}` })),
});

/**
 * Kolejka: salon, licznik salonu z `n` wierszami, licznik gościa z `guest`
 * wierszami, kolizje, blokady, szczegóły do SMS.
 */
function primeWithCounter(
  n: number,
  salonOverrides: Record<string, unknown> = {},
  details = [detailsRow()],
  guest = 0
) {
  h.queue.push([{ ...salonRow(), ...salonOverrides }], counterRows(n), counterRows(guest), [], [], details);
}

/**
 * Selecty liczników: `limit()` na tabeli wizyt z samą kolumną `id` (odczyt
 * szczegółów do SMS też ma `limit(1)`, ale inne kolumny). [0] licznik salonu,
 * [1] licznik gościa.
 */
const limitedSelects = () =>
  h.selects.filter(
    (s) => s.table() === appointments && s.limit() !== undefined && Object.keys(s.cols as object).join() === "id"
  );
/** Select licznika salonu: pierwszy select z `limit()` na tabeli wizyt. */
const counterSelect = () => limitedSelects()[0];
/** Select licznika gościa: drugi select z `limit()` na tabeli wizyt. */
const guestCounterSelect = () => limitedSelects()[1];

/** Pełne zapytanie licznika salonu wyrenderowane dialektem Postgresa. */
function renderCounter() {
  return renderLimited(counterSelect(), "brak selecta licznika salonu");
}

/** Pełne zapytanie licznika gościa wyrenderowane dialektem Postgresa. */
function renderGuestCounter() {
  return renderLimited(guestCounterSelect(), "brak selecta licznika gościa");
}

function renderLimited(s: (typeof h.selects)[number] | undefined, missing: string) {
  expect(s, missing).toBeDefined();
  return new QueryBuilder(new PgDialect())
    .select(s!.cols as { id: typeof appointments.id })
    .from(appointments)
    .where(s!.where() as SQL)
    .limit(s!.limit() as number)
    .toSQL();
}

/** Wywołania tx.execute jako `{ sql, params }` (bez `typings` dialektu). */
const renderedExecutes = () =>
  h.executeArgs.map((q) => {
    const { sql, params } = new PgDialect().sqlToQuery(q as SQL);
    return { sql, params };
  });

const normParam = (p: unknown) => (p instanceof Date ? p.toISOString() : p);

describe("limit salonu — 20 rezerwacji z zadatkiem na salon w 24 h", () => {
  it("19 rezerwacji w oknie → 201 i SMS", async () => {
    primeWithCounter(SALON_LIMIT - 1);
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body).toEqual(OK_BODY);
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.sms).toHaveBeenCalledTimes(1);
  });

  it("20 rezerwacji w oknie → 429 z treścią limitu IP, Retry-After 3600, bez zapisu i SMS", async () => {
    primeWithCounter(SALON_LIMIT);
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    const body = (await res.json()) as Err;
    expect(body).toEqual({ success: false, error: RATE_LIMIT_MESSAGE });
    expect(body.code).toBeUndefined();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
    // Licznik gościa, kolizja i blokady nieodpytywane: licznik salonu kończy transakcję.
    expect(h.selectCalls).toBe(2);
    expect(guestCounterSelect()).toBeUndefined();
  });

  it("log odmowy: warn z samym salonId i powodem", async () => {
    primeWithCounter(SALON_LIMIT);
    await post();
    const calls = logCallsMatching(h.logger.warn, "salon daily limit");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("[BlikBooking API] Deposit booking refused — salon daily limit");
    expect(calls[0]![1]).toEqual({ salonId: SALON, reason: "salon_daily_limit" });
    expect(calls[0]).toHaveLength(2);
  });

  it("kolejność w transakcji: lock_timeout → blokada doradcza salonu → licznik salonu → licznik gościa → kolizja", async () => {
    primeHappyPath();
    expect((await post()).status).toBe(201);
    // select:1 = odczyt salonu (osobna transakcja), select:2 = licznik salonu,
    // select:3 = licznik gościa, select:4 = kolizja.
    expect(h.events.slice(0, 6)).toEqual([
      "select:1",
      `execute:${LOCK_TIMEOUT_SQL}`,
      `execute:${ADVISORY_LOCK_SQL}`,
      "select:2",
      "select:3",
      "select:4",
    ]);
    expect(h.selects[1]).toBe(counterSelect());
    expect(h.selects[2]).toBe(guestCounterSelect());
    expect(h.selects[3]!.limit()).toBeUndefined();
    const [timeout, lock] = renderedExecutes();
    expect(timeout).toEqual({ sql: LOCK_TIMEOUT_SQL, params: [] });
    expect(lock).toEqual({ sql: ADVISORY_LOCK_SQL, params: [SALON] });
  });

  it("SQL licznika salonu: salon, deposit_amount niepuste, bez anulowanych i kartoteki, created_at z zegara bazy, start_time, limit 20", async () => {
    primeHappyPath();
    await post();
    const { sql, params } = renderCounter();
    expect(sql).toContain('"appointments"."salon_id" = $1');
    expect(params[0]).toBe(SALON);
    expect(sql).toContain('"appointments"."deposit_amount" is not null');
    expect(sql).toContain('"appointments"."status" <> $2');
    expect(params[1]).toBe("cancelled");
    expect(sql).toContain('"appointments"."client_id" is null');
    expect(sql).toContain(`"appointments"."created_at" >= now() - interval '24 hours'`);
    expect(sql).toMatch(/"appointments"\."start_time" >= \$3/);
    expect(normParam(params[2])).toBe(new Date(NOW.getTime() - 24 * 60 * MINUTE_MS - 10 * MINUTE_MS).toISOString());
    expect(sql).toMatch(/limit \$4$/);
    expect(params[3]).toBe(SALON_LIMIT);
    expect(params).toHaveLength(4);
  });

  it("licznik rzuca → 500, bez zapisu i SMS", async () => {
    primeHappyPath();
    h.failAt = 2;
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(500);
    expect(body.error).toBe("Nie udało się utworzyć rezerwacji");
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, Record<string, unknown>?]>([
    ["400 walidacja", () => primeHappyPath(), { employeeId: undefined }],
    ["400 zła kwota", () => {
      h.calc.mockResolvedValue({ ok: true, required: true, amount: 60, serviceName: "S" });
      primeHappyPath();
    }],
    ["400 długość wizyty", () => primeHappyPath(), { endTime: iso("10:59") }],
    ["404 salon niewidoczny", () => h.queue.push([])],
    ["404 usługa", () => h.calc.mockResolvedValue({ ok: false, error: "service_not_found" })],
    ["409 brak numeru BLIK", () => h.queue.push([salonRow(null)])],
  ])("%s → bez blokady i bez licznika", async (_n, arrange, patch = {}) => {
    arrange();
    const res = await post({ ...validBody, ...patch });
    expect([400, 404, 409]).toContain(res.status);
    expect(h.executeArgs).toHaveLength(0);
    expect(counterSelect()).toBeUndefined();
    expect(h.selectCalls).toBeLessThanOrEqual(1);
  });

  it("salon B: blokada i licznik niosą salon B, nie A", async () => {
    primeWithCounter(0, { id: OTHER_SALON }, [detailsRow({ salon_id: OTHER_SALON })]);
    expect((await post({ ...validBody, salonId: OTHER_SALON })).status).toBe(201);
    const [, lock] = renderedExecutes();
    expect(lock).toEqual({ sql: ADVISORY_LOCK_SQL, params: [OTHER_SALON] });
    const { params } = renderCounter();
    expect(params[0]).toBe(OTHER_SALON);
    expect(params).not.toContain(SALON);
    const guest = renderGuestCounter();
    expect(guest.params[0]).toBe(OTHER_SALON);
    expect(guest.params).not.toContain(SALON);
  });
});

// ─── Limit gościa: 3 niewpłacone rezerwacje na numer albo konto w salonie ───

const GUEST_LIMIT = 3;

describe("limit gościa — 3 niewpłacone rezerwacje z zadatkiem na gościa w salonie w 24 h", () => {
  it("gość z 2 rezerwacjami w oknie → 201 i SMS", async () => {
    primeWithCounter(0, {}, [detailsRow()], GUEST_LIMIT - 1);
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body).toEqual(OK_BODY);
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.sms).toHaveBeenCalledTimes(1);
  });

  it("gość z 3 rezerwacjami w oknie → 429 z treścią limitu IP, Retry-After 3600, bez zapisu i SMS", async () => {
    primeWithCounter(0, {}, [detailsRow()], GUEST_LIMIT);
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    expect(await res.json()).toEqual({ success: false, error: RATE_LIMIT_MESSAGE });
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
    // Odczyt salonu, licznik salonu, licznik gościa; kolizja i blokady nieodpytywane.
    expect(h.selectCalls).toBe(3);
  });

  it("log odmowy: warn z samym salonId i powodem", async () => {
    primeWithCounter(0, {}, [detailsRow()], GUEST_LIMIT);
    await post();
    const calls = logCallsMatching(h.logger.warn, "guest daily limit");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("[BlikBooking API] Deposit booking refused — guest daily limit");
    expect(calls[0]![1]).toEqual({ salonId: SALON, reason: "guest_daily_limit" });
    expect(calls[0]).toHaveLength(2);
    expect(logCallsMatching(h.logger.warn, "salon daily limit")).toHaveLength(0);
  });

  it("SQL licznika gościa bez sesji: niewpłacone, nieanulowane, 9 ostatnich cyfr telefonu z body, limit 3", async () => {
    primeHappyPath();
    await post();
    const { sql, params } = renderGuestCounter();
    expect(sql).toContain('"appointments"."salon_id" = $1');
    expect(params[0]).toBe(SALON);
    expect(sql).toContain('"appointments"."deposit_amount" is not null');
    expect(sql).toContain('"appointments"."status" <> $2');
    expect(params[1]).toBe("cancelled");
    expect(sql).toContain(`coalesce("appointments"."deposit_paid", false) = false`);
    expect(sql).toContain(`"appointments"."created_at" >= now() - interval '24 hours'`);
    expect(sql).toMatch(/"appointments"\."start_time" >= \$3/);
    expect(normParam(params[2])).toBe(new Date(NOW.getTime() - 24 * 60 * MINUTE_MS - 10 * MINUTE_MS).toISOString());
    expect(sql).toContain(
      `right(regexp_replace(coalesce("appointments"."guest_phone", ''), '[^0-9]', '', 'g'), 9) = right(regexp_replace($4, '[^0-9]', '', 'g'), 9)`
    );
    // Klucz to telefon gościa z body (po normalizacji schematu), nie numer zaszyty w SQL.
    expect(params[3]).toBe(GUEST_PHONE_E164);
    expect(sql).not.toContain("000600700");
    expect(params.filter((p) => String(p).includes("000600700"))).toEqual([GUEST_PHONE_E164]);
    expect(sql).not.toContain("booked_by_user_id");
    expect(sql).toMatch(/limit \$5$/);
    expect(params[4]).toBe(GUEST_LIMIT);
    expect(params).toHaveLength(5);
  });

  it("inny telefon gościa w body → inny klucz licznika", async () => {
    primeHappyPath();
    expect((await post({ ...validBody, guestPhone: "+48 000 600 702" })).status).toBe(201);
    const { params } = renderGuestCounter();
    expect(params[3]).toBe("+48000600702");
    expect(params).not.toContain(GUEST_PHONE_E164);
  });

  it("klient portalu (sesja, nie personel): klucz = id użytkownika sesji, SQL bez guest_phone", async () => {
    h.session.mockResolvedValue({ user: { id: "user-1" } });
    primeHappyPath();
    expect((await post({ ...validBody, guestName: undefined, guestPhone: undefined })).status).toBe(201);
    const { sql, params } = renderGuestCounter();
    expect(sql).toContain('"appointments"."booked_by_user_id" = $4');
    expect(params[3]).toBe("user-1");
    expect(sql).not.toContain("guest_phone");
    expect(sql).not.toContain("regexp_replace");
  });

  it("licznik gościa rzuca → 500, bez zapisu i SMS", async () => {
    primeHappyPath();
    h.failAt = 3;
    const { status, body } = await parseResponse<Err>(await post());
    expect(status).toBe(500);
    expect(body.error).toBe("Nie udało się utworzyć rezerwacji");
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });
});

// ─── Personel salonu poza limitami ──────────────────────────────────────────

describe("personel salonu omija blokadę i oba liczniki", () => {
  it("personel tego salonu → 201 bez lock_timeout, blokady i liczników", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-1" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    primeStaffPath();
    const { status, body } = await parseResponse<Ok>(await post());
    expect(status).toBe(201);
    expect(body).toEqual(OK_BODY);
    expect(h.executeArgs).toHaveLength(0);
    expect(limitedSelects()).toHaveLength(0);
    // Jedyny select z limit() na wizytach to odczyt szczegółów do SMS (limit 1).
    expect(h.selects.filter((s) => s.table() === appointments && s.limit() !== undefined).map((s) => s.limit())).toEqual(
      [1]
    );
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.sms).toHaveBeenCalledTimes(1);
  });

  it("personel INNEGO salonu → blokada i oba liczniki działają, klucz = jego konto", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-2" } });
    h.salonCtx.mockResolvedValue({ salonId: OTHER_SALON, role: "owner" });
    primeWithCounter(0, {}, [detailsRow()], GUEST_LIMIT);
    const res = await post();
    expect(res.status).toBe(429);
    expect(renderedExecutes().map((e) => e.sql)).toEqual([LOCK_TIMEOUT_SQL, ADVISORY_LOCK_SQL]);
    expect(limitedSelects()).toHaveLength(2);
    expect(renderGuestCounter().params[3]).toBe("owner-2");
    expect(h.insert).not.toHaveBeenCalled();
  });
});

// ─── bookedByUserId: personel, klient portalu, gość (#193) ──────────────────

describe("bookedByUserId wizyty BLIK (#193)", () => {
  const inserted = () => h.insertValues.mock.calls[0]![0] as Record<string, unknown>;

  it("personel tego salonu → bookedByUserId null (wizyta nie trafia do portalu personelu)", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-1", email: "owner-193@example.invalid" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    primeStaffPath();
    expect((await post({ ...validBody, clientId: CLIENT })).status).toBe(201);
    expect(inserted()).toMatchObject({ bookedByUserId: null, clientId: CLIENT });
  });

  it("personel tego salonu bez telefonu gościa → 201, liczniki pominięte (klucz gościa nieliczony)", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-1" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    primeStaffPath();
    expect(
      (await post({ ...validBody, clientId: CLIENT, guestName: undefined, guestPhone: undefined })).status
    ).toBe(201);
    expect(limitedSelects()).toHaveLength(0);
    expect(inserted()).toMatchObject({ bookedByUserId: null, guestPhone: null });
  });

  it("personel INNEGO salonu → traktowany jak klient portalu: bookedByUserId z sesji", async () => {
    h.session.mockResolvedValue({ user: { id: "owner-2" } });
    h.salonCtx.mockResolvedValue({ salonId: OTHER_SALON, role: "owner" });
    primeHappyPath();
    expect((await post()).status).toBe(201);
    expect(inserted()).toMatchObject({ bookedByUserId: "owner-2" });
  });

  it("klient portalu → bookedByUserId z sesji", async () => {
    h.session.mockResolvedValue({ user: { id: "portal-193", email: "portal-193@example.invalid" } });
    primeHappyPath();
    expect((await post({ ...validBody, guestName: undefined, guestPhone: undefined })).status).toBe(201);
    expect(inserted()).toMatchObject({ bookedByUserId: "portal-193" });
  });

  it("gość → bookedByUserId null", async () => {
    primeHappyPath();
    expect((await post()).status).toBe(201);
    expect(inserted()).toMatchObject({ bookedByUserId: null });
    expect(h.salonCtx).not.toHaveBeenCalled();
  });
});

// ─── Blokada rezerwacji online ──────────────────────────────────────────────

describe("blokada rezerwacji online", () => {
  const blocked = () =>
    new Response(
      JSON.stringify({
        success: false,
        code: "ONLINE_BOOKING_UNAVAILABLE",
        error: "Rezerwacja online jest niedostępna. Skontaktuj się z salonem.",
      }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );

  it("gość z numerem z zablokowanej karty → 403 przed kwotą, ustawieniami salonu i zapisem", async () => {
    h.block.mockResolvedValueOnce(blocked());

    const res = await post();
    const { status, body } = await parseResponse<Err>(res);

    expect(status).toBe(403);
    expect(body.code).toBe("ONLINE_BOOKING_UNAVAILABLE");
    expect(h.block).toHaveBeenCalledWith({ salonId: SALON, sessionUser: null, phone: GUEST_PHONE_E164 });
    expect(h.calc).not.toHaveBeenCalled();
    expect(h.raw).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("zalogowany klient → sprawdzenie z użytkownikiem sesji", async () => {
    const user = { id: "portal-1", email: "klient@example.invalid", emailVerified: true };
    h.session.mockResolvedValue({ user });
    h.block.mockResolvedValueOnce(blocked());

    const res = await post({ ...validBody, guestName: undefined, guestPhone: undefined });

    expect(res.status).toBe(403);
    expect(h.block).toHaveBeenCalledWith({ salonId: SALON, sessionUser: user, phone: null });
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("personel tego salonu → bez sprawdzenia blokady", async () => {
    h.session.mockResolvedValue({ user: { id: "staff-1", email: "staff@example.invalid" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON });
    // Dalsza ścieżka nieistotna: wystarczy, że trasa minęła miejsce sprawdzenia.
    h.calc.mockResolvedValue({ ok: true, required: false, amount: 0, serviceName: "Strzyzenie" });

    await post({ ...validBody, clientId: CLIENT });

    expect(h.block).not.toHaveBeenCalled();
    expect(h.calc).toHaveBeenCalled();
  });

  it("błąd sprawdzenia → 500, bez zapisu", async () => {
    h.block.mockRejectedValueOnce(new Error("db down"));

    const res = await post();

    expect(res.status).toBe(500);
    expect(h.insert).not.toHaveBeenCalled();
  });
});

// ─── Link „Twoja wizyta” w odpowiedzi 201 ───────────────────────────────────

describe("201 — link „Twoja wizyta” (sposób B)", () => {
  const LINK = "https://myhelper.example/w/AbCdEfGhIjKlMnOpQr_-12";

  afterEach(() => {
    visitLinkSpy.issue = null;
    vi.unstubAllEnvs();
  });

  it("gość, flaga włączona → visitLink w odpowiedzi; wydanie w transakcji rezerwacji z id wizyty", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const issue = vi.fn(async (..._a: unknown[]) => ({ url: LINK, tokenId: "tok-1" }));
    visitLinkSpy.issue = issue;
    primeHappyPath();
    const { status, body } = await parseResponse<Ok & { visitLink?: string | null }>(await post());

    expect(status).toBe(201);
    expect(body.visitLink).toBe(LINK);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue.mock.calls[0]![1]).toEqual({ salonId: SALON, appointmentId: APPOINTMENT });
    expect(issue.mock.invocationCallOrder[0]!).toBeGreaterThan(h.insertValues.mock.invocationCallOrder[0]!);
  });

  it("gość, błąd wydania ({ url: null }) → 201 z visitLink: null, rezerwacja zostaje", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    visitLinkSpy.issue = vi.fn(async () => ({ url: null, tokenId: null }));
    primeHappyPath();
    const { status, body } = await parseResponse<Ok & { visitLink?: string | null }>(await post());

    expect(status).toBe(201);
    expect(body.data.appointmentId).toBe(APPOINTMENT);
    expect(body).toHaveProperty("visitLink", null);
  });

  it("personel salonu, flaga włączona → bez wydania i bez pola visitLink", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const issue = vi.fn(async () => ({ url: LINK, tokenId: "tok-1" }));
    visitLinkSpy.issue = issue;
    h.session.mockResolvedValue({ user: { id: "owner-1" } });
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
    primeStaffPath();
    const { status, body } = await parseResponse<Ok>(
      await post({ ...validBody, clientId: CLIENT, guestName: undefined, guestPhone: undefined })
    );

    expect(status).toBe(201);
    expect(issue).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty("visitLink");
  });

  it("flaga wyłączona (prawdziwa funkcja) → odpowiedź bez pola visitLink", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "");
    primeHappyPath();
    const { status, body } = await parseResponse<Ok>(await post());

    expect(status).toBe(201);
    expect(body).not.toHaveProperty("visitLink");
  });
});

// ─── Salon tylko do odczytu (D2) ────────────────────────────────────────────

describe("salon tylko do odczytu — rezerwacja z zadatkiem BLIK wstrzymana (D2)", () => {
  const FUTURE = new Date("2099-01-01T00:00:00Z");
  const full = (state: SalonAccess["state"]): SalonAccess => ({ state, mode: "full", planSlug: "basic", until: FUTURE, pilot: false });
  const readOnly = (state: SalonAccess["state"]): SalonAccess => ({ state, mode: "read_only", planSlug: null, until: null, pilot: false });

  it.each([
    ["opłacona subskrypcja", full("active")],
    ["trwający okres próbny", full("trialing")],
    ["zaległa płatność w okresie łaski", full("past_due")],
  ])("%s → 201, wizyta zapisana", async (_label, state) => {
    access.get.mockResolvedValueOnce(state);
    primeHappyPath();

    const res = await post();

    expect(res.status).toBe(201);
    expect(access.get).toHaveBeenCalledWith(SALON);
    expect(insertedTables()).toEqual([appointments]);
  });

  it.each([
    ["okres próbny po terminie", readOnly("expired")],
    ["zaległa płatność po okresie łaski", readOnly("past_due")],
    ["subskrypcja anulowana po okresie", readOnly("canceled")],
    ["brak subskrypcji", readOnly("none")],
  ])("%s, gość → 403 z neutralnym komunikatem, przed kwotą, salonem, zapisem i SMS", async (_label, state) => {
    access.get.mockResolvedValueOnce(state);

    const { status, body } = await parseResponse<Err>(await post());

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, code: SALON_READ_ONLY_CODE, error: ONLINE_BOOKING_UNAVAILABLE_MESSAGE });
    expect(body.error).not.toMatch(/subskrypc|próbn|płatno/i);
    expect(h.block).not.toHaveBeenCalled();
    expect(h.calc).not.toHaveBeenCalled();
    expect(h.raw).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.sms).not.toHaveBeenCalled();
  });

  it("zalogowana klientka portalu po końcu okresu próbnego → 403 z neutralnym komunikatem, bez zapisu", async () => {
    h.session.mockResolvedValue({ user: { id: "portal-1", email: "klient@example.invalid", emailVerified: true } });
    access.get.mockResolvedValueOnce(readOnly("expired"));

    const res = await post({ ...validBody, guestName: undefined, guestPhone: undefined });
    const { status, body } = await parseResponse<Err>(res);

    expect(status).toBe(403);
    expect(body.error).toBe(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("błąd odczytu subskrypcji → 403 (fail-closed), bez zapisu", async () => {
    access.get.mockRejectedValueOnce(new Error("connection refused"));

    const { status, body } = await parseResponse<Err>(await post());

    expect(status).toBe(403);
    expect(body.error).toBe(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
    expect(h.insert).not.toHaveBeenCalled();
  });
});
