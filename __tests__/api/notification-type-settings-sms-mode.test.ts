/**
 * Tryb SMS do klientów w trasie /api/salons/[id]/notification-type-settings.
 *
 * `smsMode` to osobny klucz `salons.settingsJson`, zapisywany własnym
 * jsonb_set tylko wtedy, gdy jest w body. Zapis typów powiadomień (stary
 * klient, body bez `smsMode`) nie kasuje trybu, a zapis samego trybu nie
 * przywraca domyślnych typów. Odczyt i zapis wyłącznie dla właściciela.
 *
 * Przez prawdziwe forSalon i prawdziwy drizzle — argument `set(...)` UPDATE
 * jest przechwytywany i renderowany dialektem Postgresa. Mockowane: sesja
 * (requireAuth), pula bazy (salon-staff-harness) i logger.
 */
import { is, SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET, PUT } from "@/app/api/salons/[id]/notification-type-settings/route";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  /** Argumenty każdego tx.update(...).set(x), w kolejności. */
  const setArgs: Record<string, unknown>[] = [];

  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) =>
      m.db.transaction((tx) =>
        fn({
          ...tx,
          update: () => {
            const chain = tx.update();
            chain.set = (v: Record<string, unknown>) => {
              setArgs.push(v);
              return chain;
            };
            return chain;
          },
        })
      ),
  };

  const requireAuth = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, setArgs, db, requireAuth, logger };
});

vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: h.requireAuth,
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const { m } = h;
const dialect = new PgDialect();

const OWNER_ID = "owner-a";
const URL_BASE = `http://localhost/api/salons/${SALON_A}/notification-type-settings`;

const STORED_TYPES = { smsReminders: false, pushReminders: false };

function ctx(id = SALON_A) {
  return { params: Promise.resolve({ id }) };
}

function callGet() {
  return GET(new Request(URL_BASE), ctx());
}

function callPut(body: unknown) {
  return PUT(
    new Request(URL_BASE, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    ctx()
  );
}

/** Wiersz salonu odczytywany przed zapisem albo w GET. */
function storedSalonRow(settingsJson: unknown = { notificationTypes: STORED_TYPES, smsMode: "phone" }) {
  m.txRows.push([{ id: SALON_A, ownerId: OWNER_ID, settingsJson }]);
}

/** Każdy zapis settingsJson jako SQL z parametrami, w kolejności UPDATE-ów. */
function settingsWrites() {
  return h.setArgs.map((arg) => {
    expect(Object.keys(arg)).toEqual(["settingsJson"]);
    expect(is(arg.settingsJson, SQL), "settingsJson ma być wyrażeniem SQL (jsonb_set)").toBe(true);
    return dialect.sqlToQuery(arg.settingsJson as SQL);
  });
}

const jsonbSetOn = (key: string) =>
  `jsonb_set(coalesce("salons"."settings_json", '{}'::jsonb), '{${key}}', $1::jsonb)`;

beforeEach(() => {
  m.reset();
  h.setArgs.length = 0;
  vi.clearAllMocks();
  h.requireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET — smsMode w odpowiedzi", () => {
  it("200: zapisany tryb obok typów powiadomień", async () => {
    storedSalonRow();

    const res = await callGet();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.smsMode).toBe("phone");
    expect(data.smsReminders).toBe(false);
    expect(data.paymentConfirmations).toBe(true);
  });

  // Brak zapisanego trybu (nowy salon) → domyślny "phone" (decyzja 30.11).
  it.each([
    ["brak klucza", { notificationTypes: STORED_TYPES }],
    ["settingsJson null", null],
  ])("200: %s → \"phone\" (tryb domyślny)", async (_, settingsJson) => {
    storedSalonRow(settingsJson);

    const res = await callGet();
    expect(res.status).toBe(200);
    expect((await res.json()).data.smsMode).toBe("phone");
  });

  it.each([
    ["zapisane \"off\"", { smsMode: "off" }],
    ["nieznana wartość z przyszłej wersji", { smsMode: "sms" }],
    ["wartość nie-tekstowa", { smsMode: true }],
  ])("200: %s → \"off\"", async (_, settingsJson) => {
    storedSalonRow(settingsJson);

    const res = await callGet();
    expect(res.status).toBe(200);
    expect((await res.json()).data.smsMode).toBe("off");
  });

  it("200: zapisany \"provider\" i smsProviderAvailable wg listy operatora", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", SALON_A);
    storedSalonRow({ smsMode: "provider" });

    const { data } = await (await callGet()).json();
    expect(data).toMatchObject({ smsMode: "provider", smsProviderAvailable: true });
  });

  it.each([
    ["salon spoza listy", { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: "" }],
    ["wysyłka przez dostawcę wyłączona", { SMS_PROVIDER_ENABLED: "", SMS_PROVIDER_SALON_IDS: SALON_A }],
  ])("200: %s → smsProviderAvailable false", async (_, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    storedSalonRow();

    const { data } = await (await callGet()).json();
    expect(data.smsProviderAvailable).toBe(false);
  });

  it("401 bez sesji — bez zapytania do bazy", async () => {
    h.requireAuth.mockResolvedValue(new Response(null, { status: 401 }));

    expect((await callGet()).status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("403 dla nie-właściciela — bez trybu w odpowiedzi", async () => {
    h.requireAuth.mockResolvedValue({ user: { id: "someone-else" } });
    storedSalonRow();

    const res = await callGet();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("smsMode");
  });

  it("404 gdy salon nie istnieje", async () => {
    m.txRows.push([]);

    expect((await callGet()).status).toBe(404);
  });

  it("500 przy nieoczekiwanym błędzie (np. sesji)", async () => {
    h.requireAuth.mockRejectedValueOnce(new Error("session store down"));

    expect((await callGet()).status).toBe(500);
  });
});

describe("PUT — zapis trybu osobnym kluczem", () => {
  it("200: samo smsMode → jeden jsonb_set na smsMode, notificationTypes nietknięte", async () => {
    storedSalonRow();

    const res = await callPut({ smsMode: "phone" });
    expect(res.status).toBe(200);

    const writes = settingsWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toBe(jsonbSetOn("smsMode"));
    expect(writes[0]!.params).toEqual(['"phone"']);
    expect(writes[0]!.sql).not.toContain("notificationTypes");
    expect((await res.json()).data).toEqual({ smsMode: "phone" });

    // UPDATE zawężony do salonu z adresu.
    const update = m.writes.find((w) => w.op === "update");
    const where = dialect.sqlToQuery(update!.where as SQL);
    expect(where.sql).toBe('"salons"."id" = $1');
    expect(where.params).toEqual([SALON_A]);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: \"off\" też zapisuje się jako osobny klucz", async () => {
    storedSalonRow();

    expect((await callPut({ smsMode: "off" })).status).toBe(200);

    const writes = settingsWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toBe(jsonbSetOn("smsMode"));
    expect(writes[0]!.params).toEqual(['"off"']);
  });

  it("200: typy bez smsMode (stary klient) → tylko notificationTypes, tryb nietknięty", async () => {
    storedSalonRow();

    const res = await callPut({ smsReminders: true, paymentConfirmations: false });
    expect(res.status).toBe(200);

    const writes = settingsWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toBe(jsonbSetOn("notificationTypes"));
    expect(writes[0]!.sql).not.toContain("smsMode");
    expect(JSON.stringify(writes[0]!.params)).not.toContain("smsMode");
    expect((await res.json()).data).not.toHaveProperty("smsMode");
  });

  it("200: puste body zachowuje się jak przed zmianą (typy domyślne), tryb nietknięty", async () => {
    storedSalonRow();

    expect((await callPut({})).status).toBe(200);

    const writes = settingsWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toBe(jsonbSetOn("notificationTypes"));
  });

  it("200: typy i smsMode razem → dwa jsonb_set, każdy na swoim kluczu, w jednej transakcji", async () => {
    storedSalonRow();

    const res = await callPut({ smsReminders: false, smsMode: "phone" });
    expect(res.status).toBe(200);

    const writes = settingsWrites();
    expect(writes.map((w) => w.sql)).toEqual([jsonbSetOn("notificationTypes"), jsonbSetOn("smsMode")]);
    const types = JSON.parse(writes[0]!.params[0] as string);
    expect(types).not.toHaveProperty("smsMode");
    expect(types.smsReminders).toBe(false);
    expect(writes[1]!.params).toEqual(['"phone"']);
    // Odczyt właściciela i oba zapisy: ta sama brama salonu.
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    expect((await res.json()).data).toMatchObject({ smsReminders: false, smsMode: "phone" });
  });

  it.each([
    ["tryb wielkimi literami", "PROVIDER"],
    ["pusty napis", ""],
    ["liczba", 1],
    ["null", null],
    ["obiekt", { mode: "phone" }],
  ])("400: smsMode %s — bez zapisu", async (_, smsMode) => {
    storedSalonRow();

    const res = await callPut({ smsMode });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toHaveProperty("smsMode");
    expect(h.setArgs).toEqual([]);
  });

  describe("tryb \"provider\" tylko dla salonu z listy operatora", () => {
    it("200: salon z listy, wysyłka włączona → zapis \"provider\"", async () => {
      vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
      vi.stubEnv("SMS_PROVIDER_SALON_IDS", ` ${SALON_A.toUpperCase()} `);
      storedSalonRow();

      const res = await callPut({ smsMode: "provider" });
      expect(res.status).toBe(200);
      const writes = settingsWrites();
      expect(writes).toHaveLength(1);
      expect(writes[0]!.params).toEqual(['"provider"']);
    });

    it.each([
      ["salon spoza listy", { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: "00000000-0000-4000-8000-0000000000cc" }],
      ["pusta lista", { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: "" }],
      ["wysyłka przez dostawcę wyłączona", { SMS_PROVIDER_ENABLED: "", SMS_PROVIDER_SALON_IDS: SALON_A }],
      [
        "salon zablokowany przez operatora",
        { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: SALON_A, SMS_BLOCKED_SALON_IDS: SALON_A },
      ],
    ])("403: %s → SMS_PROVIDER_UNAVAILABLE z komunikatem, bez zapisu", async (_, env) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      storedSalonRow();

      const res = await callPut({ smsMode: "provider", pushReminders: true });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: "SMS_PROVIDER_UNAVAILABLE" });
      expect(body.error).toMatch(/pakiety SMS/);
      expect(h.setArgs).toEqual([]);
    });

    it("200: salon z zapisanym \"provider\" zdjęty z listy zapisuje pozostałe ustawienia z tym samym trybem", async () => {
      vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
      vi.stubEnv("SMS_PROVIDER_SALON_IDS", "");
      storedSalonRow({ smsMode: "provider" });

      const res = await callPut({ smsMode: "provider", pushReminders: false });
      expect(res.status).toBe(200);
      expect(settingsWrites()).toHaveLength(2);
    });

    it("200: salon spoza listy może zawsze wrócić do \"phone\" i \"off\"", async () => {
      vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
      vi.stubEnv("SMS_PROVIDER_SALON_IDS", "");
      storedSalonRow({ smsMode: "provider" });

      expect((await callPut({ smsMode: "off" })).status).toBe(200);
    });
  });

  it("401 bez sesji — bez zapisu", async () => {
    h.requireAuth.mockResolvedValue(new Response(null, { status: 401 }));

    expect((await callPut({ smsMode: "phone" })).status).toBe(401);
    expect(h.setArgs).toEqual([]);
  });

  it("403 dla nie-właściciela (np. recepcja) — bez zapisu", async () => {
    h.requireAuth.mockResolvedValue({ user: { id: "receptionist-a" } });
    storedSalonRow();

    expect((await callPut({ smsMode: "phone" })).status).toBe(403);
    expect(h.setArgs).toEqual([]);
  });

  it("404 gdy salon nie istnieje — bez zapisu", async () => {
    m.txRows.push([]);

    expect((await callPut({ smsMode: "phone" })).status).toBe(404);
    expect(h.setArgs).toEqual([]);
  });

  it("500 przy nieoczekiwanym błędzie — bez zapisu", async () => {
    h.requireAuth.mockRejectedValueOnce(new Error("session store down"));

    expect((await callPut({ smsMode: "phone" })).status).toBe(500);
    expect(h.setArgs).toEqual([]);
  });
});
