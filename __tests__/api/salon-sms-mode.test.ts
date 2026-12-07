/**
 * GET /api/salon/sms-mode — tryb SMS salonu z sesji dla przycisków
 * „Otwórz SMS” / „Kopiuj treść” przy wizycie.
 *
 * Przez prawdziwą bramkę (requireSalonStaff), prawdziwe forSalon i prawdziwe
 * getSmsMode — mockowane tylko krawędzie z salon-staff-harness (sesja, pule
 * bazy). Sprawdzamy: salon wyłącznie z sesji, minimum danych przy „off”,
 * zawężenie pracownika do własnych wizyt, fail-closed przy błędzie odczytu
 * trybu i statusy 401/403/404/500.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/salon/sms-mode/route";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  /** Numer wywołania db.transaction (od 1), które ma się nie udać; 0 = żadne. */
  const state = { failOnCall: 0, calls: 0 };
  const db = {
    transaction: (fn: Parameters<typeof m.db.transaction>[0]) => {
      state.calls += 1;
      if (state.calls === state.failOnCall) return Promise.reject(new Error("connection refused"));
      return m.db.transaction(fn);
    },
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, state, db, logger };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const { m } = h;

const PHONE_SETTINGS = [{ settingsJson: { smsMode: "phone", notificationTypes: { smsReminders: true } } }];
const SALON_ROW = [{ name: "Salon Ewa", slug: "salon-ewa" }];

beforeEach(() => {
  m.reset();
  h.state.failOnCall = 0;
  h.state.calls = 0;
  vi.clearAllMocks();
});

async function getJson() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

describe("GET /api/salon/sms-mode", () => {
  it("trasa nie przyjmuje żądania — salonu nie da się podać z zewnątrz", () => {
    expect(GET.length).toBe(0);
  });

  it("200 off: tylko { smsMode: 'off' } — bez nazwy, sluga i zawężenia; bez drugiego odczytu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { smsMode: "off", notificationTypes: {} } }]);

    const { status, body } = await getJson();

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { smsMode: "off" } });
    expect(h.state.calls).toBe(1);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: salon bez zapisanego trybu (nowy salon) → \"phone\" z nazwą i slugiem (decyzja 30.11)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { notificationTypes: {} } }], SALON_ROW);

    const { status, body } = await getJson();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ smsMode: "phone", salonName: "Salon Ewa", salonSlug: "salon-ewa" });
  });

  it.each([["sms"], ["PHONE"], ["PROVIDER"], [null], [1]])(
    "200: nieznana wartość trybu %j → off",
    async (value) => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ settingsJson: { smsMode: value } }]);

      expect((await getJson()).body.data).toEqual({ smsMode: "off" });
    }
  );

  describe("tryb \"provider\" (wysyłka automatyczna przez MyHelper)", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("200 provider z dostępną wysyłką: tylko { smsMode: 'provider' } — bez danych do przycisków, bez drugiego odczytu", async () => {
      vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
      vi.stubEnv("SMS_PROVIDER_SALON_IDS", SALON_A);
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ settingsJson: { smsMode: "provider" } }]);

      const { status, body } = await getJson();

      expect(status).toBe(200);
      expect(body).toEqual({ success: true, data: { smsMode: "provider" } });
      expect(h.state.calls).toBe(1);
    });

    it.each([
      ["salon spoza listy operatora", { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: "" }],
      ["wysyłka przez dostawcę wyłączona", { SMS_PROVIDER_ENABLED: "", SMS_PROVIDER_SALON_IDS: SALON_A }],
      [
        "salon zablokowany przez operatora",
        { SMS_PROVIDER_ENABLED: "1", SMS_PROVIDER_SALON_IDS: SALON_A, SMS_BLOCKED_SALON_IDS: SALON_A },
      ],
    ])("200: zapisany provider, %s → działa jak phone (przyciski z telefonu)", async (_, env) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ settingsJson: { smsMode: "provider" } }], SALON_ROW);

      const { status, body } = await getJson();

      expect(status).toBe(200);
      expect(body.data).toMatchObject({ smsMode: "phone", salonName: "Salon Ewa", salonSlug: "salon-ewa" });
    });
  });

  it("200 phone dla właściciela: nazwa, slug salonu z sesji i brak zawężenia", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(PHONE_SETTINGS, SALON_ROW);

    const { status, body } = await getJson();

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { smsMode: "phone", salonName: "Salon Ewa", salonSlug: "salon-ewa", restrictToEmployeeId: null },
    });
    // Oba odczyty w kontekście salonu z sesji; reszta ustawień nie wychodzi.
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    expect(JSON.stringify(body)).not.toContain("notificationTypes");
  });

  it("200 phone dla właściciela z własnym rekordem pracownika: nadal bez zawężenia", async () => {
    m.signIn("owner-a");
    m.ctxRows.push([{ id: SALON_A }], [{ id: "emp-owner" }]);
    m.txRows.push(PHONE_SETTINGS, SALON_ROW);

    expect((await getJson()).body.data.restrictToEmployeeId).toBeNull();
  });

  it("200 phone dla recepcji: bez zawężenia (każda wizyta salonu)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.txRows.push(PHONE_SETTINGS, SALON_ROW);

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body.data.restrictToEmployeeId).toBeNull();
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200 phone dla pracownika: zawężenie do własnego rekordu pracownika", async () => {
    m.asStaffOf(SALON_A, "employee");
    m.txRows.push(PHONE_SETTINGS, SALON_ROW);

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body.data).toEqual({
      smsMode: "phone",
      salonName: "Salon Ewa",
      salonSlug: "salon-ewa",
      restrictToEmployeeId: "emp-a",
    });
  });

  it("200 phone dla roli ograniczonej bez rekordu pracownika: pusty tekst zawężenia (żadna wizyta), nie null", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [{ id: null, salonId: SALON_A, role: "employee" }]);
    m.txRows.push(PHONE_SETTINGS, SALON_ROW);

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body.data.restrictToEmployeeId).toBe("");
  });

  it("200: błąd odczytu trybu → off (fail-closed), bez odczytu salonu", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failOnCall = 1;

    const { status, body } = await getJson();
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { smsMode: "off" } });
    expect(h.state.calls).toBe(1);
  });

  it("401 bez sesji — bez odczytu bazy salonu", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(h.state.calls).toBe(0);
  });

  it("403: konto podpięte pod kilka aktywnych rekordów pracownika", async () => {
    m.signIn("staff-a");
    m.ctxRows.push([], [
      { id: "emp-a", salonId: SALON_A, role: "employee" },
      { id: "emp-b", salonId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", role: "employee" },
    ]);

    expect((await GET()).status).toBe(403);
    expect(h.state.calls).toBe(0);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);

    const { status, body } = await getJson();
    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(h.state.calls).toBe(0);
  });

  it("404: tryb phone, ale wiersza salonu nie ma", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(PHONE_SETTINGS, []);

    expect((await GET()).status).toBe(404);
  });

  it("500: błąd odczytu nazwy salonu — bez szczegółów błędu w odpowiedzi", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(PHONE_SETTINGS);
    h.state.failOnCall = 2;

    const { status, body } = await getJson();
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się pobrać trybu SMS" });
    expect(JSON.stringify(body)).not.toContain("connection refused");
    expect(h.logger.error).toHaveBeenCalled();
  });
});
