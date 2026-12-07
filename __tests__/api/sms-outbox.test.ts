/**
 * Lista „SMS do wysłania” (GET /api/sms-outbox) i „Wysłane”
 * (POST /api/appointments/[id]/reminder-sms-handled).
 *
 * Przez prawdziwą bramkę (requireSalonStaff), prawdziwe forSalon, getSmsMode
 * i zapytania z @/lib/sms-outbox — mockowane tylko krawędzie: sesja, pula
 * kontekstu (salon-staff-harness) i transakcja bazy. Transakcja zapisuje
 * warunki WHERE, które renderujemy PgDialect, żeby sprawdzić znaczenie
 * zapytania (salon z sesji, zakres „jutro”, pracownik), a nie tylko status.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { GET } from "@/app/api/sms-outbox/route";
import { POST } from "@/app/api/appointments/[id]/reminder-sms-handled/route";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  /** Każde zapytanie w transakcji: rodzaj, WHERE, SET (dla UPDATE) i warunek złączenia. */
  const queries: { op: "select" | "update"; where?: unknown; set?: unknown; join?: unknown }[] = [];
  const rows: unknown[][] = [];
  /** Salony z set_config w kolejnych transakcjach. */
  const rlsSalons: string[] = [];
  const state = { tx: 0, failOnTx: 0 };

  function chain(op: "select" | "update") {
    const rec: { op: "select" | "update"; where?: unknown; set?: unknown; join?: unknown } = { op };
    queries.push(rec);
    const c: Record<string, unknown> = {};
    for (const method of ["from", "innerJoin", "orderBy", "limit", "returning"]) c[method] = () => c;
    c.leftJoin = (_table: unknown, on: unknown) => {
      rec.join = on;
      return c;
    };
    c.where = (w: unknown) => {
      rec.where = w;
      return c;
    };
    c.set = (s: unknown) => {
      rec.set = s;
      return c;
    };
    c.then = (resolve: (r: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows.shift() ?? []).then(resolve, reject);
    return c;
  }

  const tx = {
    select: () => chain("select"),
    update: () => chain("update"),
    execute: async (q: { queryChunks?: unknown[] }) => {
      for (const c of q.queryChunks ?? []) {
        if (typeof c === "string" && /^[0-9a-f-]{36}$/.test(c)) rlsSalons.push(c);
      }
    },
  };
  const db = {
    transaction: (fn: (t: typeof tx) => unknown) => {
      state.tx += 1;
      if (state.tx === state.failOnTx) return Promise.reject(new Error("connection refused"));
      return fn(tx);
    },
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, queries, rows, rlsSalons, state, db, logger };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const { m } = h;
const dialect = new PgDialect();

const PHONE_SETTINGS = [{ settingsJson: { smsMode: "phone" } }];
const OFF_SETTINGS = [{ settingsJson: { smsMode: "off" } }];
const PROVIDER_SETTINGS = [{ settingsJson: { smsMode: "provider" } }];
const APPT_ID = "11111111-1111-4111-8111-111111111111";

/** 2 grudnia 2026, 15:00 w Warszawie (CET, UTC+1). */
const NOW = new Date("2026-12-02T14:00:00.000Z");

function render(where: unknown): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(where as SQL);
}

/** WHERE n-tego zapytania danego rodzaju. */
function whereOf(op: "select" | "update", index = 0) {
  const q = h.queries.filter((x) => x.op === op)[index];
  if (!q?.where) throw new Error(`brak zapytania ${op} #${index}`);
  return render(q.where);
}

beforeEach(() => {
  m.reset();
  h.queries.length = 0;
  h.rows.length = 0;
  h.rlsSalons.length = 0;
  h.state.tx = 0;
  h.state.failOnTx = 0;
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function getJson() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

async function postJson(id = APPT_ID) {
  const res = await POST(new Request(`http://localhost/api/appointments/${id}/reminder-sms-handled`, { method: "POST" }), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: await res.json() };
}

function outboxRow(overrides: Record<string, unknown> = {}) {
  return {
    id: APPT_ID,
    startTime: new Date("2026-12-03T09:00:00.000Z"),
    clientFirstName: "Anna",
    clientPhone: "+48000600701",
    guestName: null,
    guestPhone: null,
    ...overrides,
  };
}

describe("GET /api/sms-outbox", () => {
  it("trasa nie przyjmuje żądania — salonu nie da się podać z zewnątrz", () => {
    expect(GET.length).toBe(0);
  });

  it("200 właściciel: wizyty jutro z numerem, tylko imię, telefon i godzina", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [
      outboxRow(),
      outboxRow({ id: "a2", clientFirstName: null, clientPhone: null, guestName: "Ola", guestPhone: "+48000600702" }),
    ]);

    const { status, body } = await getJson();

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        day: "2026-12-03",
        appointments: [
          { id: APPT_ID, startTime: "2026-12-03T09:00:00.000Z", clientName: "Anna", phone: "+48000600701" },
          { id: "a2", startTime: "2026-12-03T09:00:00.000Z", clientName: "Ola", phone: "+48000600702" },
        ],
      },
    });
  });

  it("zapytanie: salon z sesji, jutro w Warszawie [00:00, 24:00), aktywne, nieobsłużone, z numerem", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, []);

    await getJson();

    const { sql, params } = whereOf("select", 1);
    expect(params).toContain(SALON_A);
    expect(params).not.toContain(SALON_B);
    // 3 grudnia 00:00 CET = 2 grudnia 23:00 UTC; koniec: 4 grudnia 00:00 CET.
    expect(params).toContain("2026-12-02T23:00:00.000Z");
    expect(params).toContain("2026-12-03T23:00:00.000Z");
    expect(sql).toMatch(/"appointments"\."start_time" >= \$\d+/);
    expect(sql).toMatch(/"appointments"\."start_time" < \$\d+/);
    expect(sql).toMatch(/"appointments"\."status" in \(\$\d+, \$\d+\)/);
    expect(params).toEqual(expect.arrayContaining(["scheduled", "confirmed"]));
    expect(sql).toContain('"appointments"."reminder_sent_at" is null');
    expect(sql).toContain("coalesce(nullif(trim(");
    // Właściciel: bez zawężenia do pracownika.
    expect(sql).not.toContain('"appointments"."employee_id"');
    expect(new Set(h.rlsSalons)).toEqual(new Set([SALON_A]));
  });

  it("złączenie z klientem: ten sam klient i ten sam salon co wizyta (defense in depth obok RLS)", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, []);

    await getJson();

    const join = h.queries.filter((q) => q.op === "select")[1]?.join;
    expect(join, "leftJoin z warunkiem").toBeDefined();
    const { sql } = render(join);
    expect(sql).toContain('"appointments"."client_id" = "clients"."id"');
    expect(sql).toContain('"clients"."salon_id" = "appointments"."salon_id"');
  });

  it("200 pracownik: zapytanie zawężone do własnego rekordu pracownika", async () => {
    m.asStaffOf(SALON_A, "employee");
    h.rows.push(PHONE_SETTINGS, [outboxRow()]);

    const { status } = await getJson();

    expect(status).toBe(200);
    const { sql, params } = whereOf("select", 1);
    expect(sql).toMatch(/"appointments"\."employee_id" = \$\d+/);
    expect(params).toContain("emp-a");
  });

  it("200 recepcja: każda wizyta salonu (bez zawężenia)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    h.rows.push(PHONE_SETTINGS, []);

    expect((await getJson()).status).toBe(200);
    expect(whereOf("select", 1).sql).not.toContain('"appointments"."employee_id"');
  });

  it("200 rola ograniczona bez rekordu pracownika: pusta lista bez zapytania o wizyty (fail-closed)", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [{ id: null, salonId: SALON_A, role: "employee" }]);
    h.rows.push(PHONE_SETTINGS);

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body.data.appointments).toEqual([]);
    expect(h.state.tx).toBe(1);
  });

  it("200: wiersz z samymi spacjami w numerze odpada, telefon klienta pusty → telefon gościa", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [
      outboxRow({ id: "a1", clientPhone: "   ", guestPhone: null }),
      outboxRow({ id: "a2", clientPhone: "", guestPhone: "+48000600702", clientFirstName: "Ewa" }),
    ]);

    const { body } = await getJson();
    expect(body.data.appointments).toEqual([
      expect.objectContaining({ id: "a2", phone: "+48000600702", clientName: "Ewa" }),
    ]);
  });

  describe("strefa czasowa: „jutro” liczone w Europe/Warsaw", () => {
    it.each([
      // [opis, teraz (UTC), dzień, początek (UTC), koniec (UTC)]
      ["23:30 w Warszawie zimą (22:30 UTC) → dzień następny", "2026-12-02T22:30:00.000Z", "2026-12-03", "2026-12-02T23:00:00.000Z", "2026-12-03T23:00:00.000Z"],
      ["00:30 w Warszawie (23:30 UTC dnia poprzedniego) → jutro od warszawskiego dziś", "2026-12-02T23:30:00.000Z", "2026-12-04", "2026-12-03T23:00:00.000Z", "2026-12-04T23:00:00.000Z"],
      ["23:30 latem (21:30 UTC)", "2026-07-07T21:30:00.000Z", "2026-07-08", "2026-07-07T22:00:00.000Z", "2026-07-08T22:00:00.000Z"],
      ["jutro to dzień zmiany czasu na letni (doba 23 h)", "2026-03-28T12:00:00.000Z", "2026-03-29", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
      ["jutro to dzień zmiany czasu na zimowy (doba 25 h)", "2026-10-24T12:00:00.000Z", "2026-10-25", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"],
    ])("%s", async (_label, now, day, from, to) => {
      vi.setSystemTime(new Date(now));
      m.asOwnerOf(SALON_A);
      h.rows.push(PHONE_SETTINGS, []);

      const { body } = await getJson();

      expect(body.data.day).toBe(day);
      const { params } = whereOf("select", 1);
      expect(params).toContain(from);
      expect(params).toContain(to);
    });
  });

  it("403: tryb SMS „off” — bez zapytania o wizyty", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(OFF_SETTINGS);

    const { status, body } = await getJson();
    expect(status).toBe(403);
    expect(body.code).toBe("SMS_MODE_OFF");
    expect(h.state.tx).toBe(1);
  });

  it("403: tryb „provider” z dostępną wysyłką — przypomnienia wysyła serwer, listy brak", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", SALON_A);
    m.asOwnerOf(SALON_A);
    h.rows.push(PROVIDER_SETTINGS);

    const { status, body } = await getJson();
    expect(status).toBe(403);
    expect(body.code).toBe("SMS_MODE_PROVIDER");
    expect(h.state.tx).toBe(1);
  });

  it("200: zapisany „provider”, salon spoza listy → lista jak w trybie phone", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", "");
    m.asOwnerOf(SALON_A);
    h.rows.push(PROVIDER_SETTINGS, []);

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body.data.appointments).toEqual([]);
  });

  it("403: błąd odczytu trybu → off (fail-closed)", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failOnTx = 1;

    expect((await getJson()).status).toBe(403);
  });

  it("401 bez sesji — bez odczytu bazy", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await getJson()).status).toBe(401);
    expect(h.state.tx).toBe(0);
  });

  it("403: konto podpięte pod kilka aktywnych rekordów pracownika", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [
      { id: "emp-a", salonId: SALON_A, role: "employee" },
      { id: "emp-b", salonId: SALON_B, role: "employee" },
    ]);
    expect((await getJson()).status).toBe(403);
    expect(h.state.tx).toBe(0);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await getJson()).status).toBe(404);
    expect(h.state.tx).toBe(0);
  });

  it("izolacja: właściciel salonu B pyta wyłącznie o salon B", async () => {
    m.asOwnerOf(SALON_B, "owner-b");
    h.rows.push(PHONE_SETTINGS, []);

    await getJson();

    const { params } = whereOf("select", 1);
    expect(params).toContain(SALON_B);
    expect(params).not.toContain(SALON_A);
    expect(new Set(h.rlsSalons)).toEqual(new Set([SALON_B]));
  });

  it("500: błąd bazy przy liście — bez szczegółów błędu", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS);
    h.state.failOnTx = 2;

    const { status, body } = await getJson();
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("connection refused");
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe("POST /api/appointments/[id]/reminder-sms-handled", () => {
  it("200: warunkowy UPDATE reminder_sent_at = teraz, w salonie z sesji", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [{ reminderSentAt: NOW }]);

    const { status, body } = await postJson();

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { id: APPT_ID, reminderSentAt: NOW.toISOString() } });
    const update = h.queries.find((q) => q.op === "update")!;
    expect(update.set).toEqual({ reminderSentAt: NOW });
    // Ślad „kto oznaczył”: konto personelu z sesji, bez danych klienta.
    expect(h.logger.info).toHaveBeenCalledWith("[SmsOutbox API] Reminder marked as handled", {
      salonId: SALON_A,
      appointmentId: APPT_ID,
      userId: "owner-a",
    });
    const { sql, params } = whereOf("update");
    expect(params).toEqual(expect.arrayContaining([APPT_ID, SALON_A, "scheduled", "confirmed"]));
    expect(params).not.toContain(SALON_B);
    expect(sql).toContain('"appointments"."reminder_sent_at" is null');
    expect(sql).toMatch(/"appointments"\."status" in \(/);
    expect(sql).not.toContain('"appointments"."employee_id"');
    // Zapis udany — bez dodatkowego odczytu.
    expect(h.queries.filter((q) => q.op === "select")).toHaveLength(1);
    expect(new Set(h.rlsSalons)).toEqual(new Set([SALON_A]));
  });

  it("200 pracownik przy własnej wizycie: UPDATE zawężony do jego rekordu", async () => {
    m.asStaffOf(SALON_A, "employee");
    h.rows.push(PHONE_SETTINGS, [{ reminderSentAt: NOW }]);

    expect((await postJson()).status).toBe(200);
    const { sql, params } = whereOf("update");
    expect(sql).toMatch(/"appointments"\."employee_id" = \$\d+/);
    expect(params).toContain("emp-a");
  });

  it("404 pracownik przy cudzej wizycie: UPDATE i odczyt nic nie trafiają — jak nieistniejąca", async () => {
    m.asStaffOf(SALON_A, "employee");
    h.rows.push(PHONE_SETTINGS, [], []);
    const foreign = await postJson();

    m.reset();
    h.queries.length = 0;
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [], []);
    const missing = await postJson();

    expect(foreign.status).toBe(404);
    expect(foreign).toEqual(missing);
  });

  it("404 rola ograniczona bez rekordu pracownika: warunek bez trafień (false)", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [{ id: null, salonId: SALON_A, role: "employee" }]);
    h.rows.push(PHONE_SETTINGS, [], []);

    expect((await postJson()).status).toBe(404);
    expect(whereOf("update").sql).toContain("false");
  });

  it("404: wizyta innego salonu — warunek tylko z salonem z sesji", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [], []);

    const { status, body } = await postJson();
    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(whereOf("select", 1).params).toContain(SALON_A);
    expect(whereOf("select", 1).params).not.toContain(SALON_B);
  });

  it("409: przypomnienie już obsłużone (np. drugie urządzenie)", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [], [{ status: "scheduled", reminderSentAt: new Date("2026-12-02T10:00:00Z") }]);

    const { status, body } = await postJson();
    expect(status).toBe(409);
    expect(body.code).toBe("REMINDER_ALREADY_HANDLED");
  });

  it.each([["cancelled"], ["completed"], ["no_show"]])("409: wizyta w statusie %s", async (statusValue) => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS, [], [{ status: statusValue, reminderSentAt: null }]);

    const { status, body } = await postJson();
    expect(status).toBe(409);
    expect(body.code).toBe("APPOINTMENT_NOT_ACTIVE");
  });

  it("400: zły identyfikator wizyty — bez odczytu bazy", async () => {
    m.asOwnerOf(SALON_A);
    const { status } = await postJson("nie-uuid");
    expect(status).toBe(400);
    expect(h.state.tx).toBe(0);
  });

  it("401 bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await postJson()).status).toBe(401);
    expect(h.state.tx).toBe(0);
  });

  it("403: tryb SMS „off” — bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(OFF_SETTINGS);

    const { status, body } = await postJson();
    expect(status).toBe(403);
    expect(body.code).toBe("SMS_MODE_OFF");
    expect(h.queries.some((q) => q.op === "update")).toBe(false);
  });

  it("403: tryb „provider” z dostępną wysyłką — bez zapisu (przypomnienie wysyła serwer)", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", SALON_A);
    m.asOwnerOf(SALON_A);
    h.rows.push(PROVIDER_SETTINGS);

    const { status, body } = await postJson();
    expect(status).toBe(403);
    expect(body.code).toBe("SMS_MODE_PROVIDER");
    expect(h.queries.some((q) => q.op === "update")).toBe(false);
  });

  it("403: konto z kilkoma rekordami pracownika", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [
      { id: "emp-a", salonId: SALON_A, role: "employee" },
      { id: "emp-b", salonId: SALON_B, role: "employee" },
    ]);
    expect((await postJson()).status).toBe(403);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await postJson()).status).toBe(404);
  });

  it("500: błąd bazy przy zapisie — bez szczegółów błędu", async () => {
    m.asOwnerOf(SALON_A);
    h.rows.push(PHONE_SETTINGS);
    h.state.failOnTx = 2;

    const { status, body } = await postJson();
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("connection refused");
    expect(h.logger.error).toHaveBeenCalled();
  });
});
