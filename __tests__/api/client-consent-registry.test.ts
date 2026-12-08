/**
 * GET/POST /api/clients/[id]/consent-registry i POST …/withdraw — rejestr zgód
 * w karcie klienta (flaga CONSENT_REGISTRY).
 *
 * Uprząż: prawdziwa bramka salonu (salon z sesji) i prawdziwe forSalon; mock
 * sesji, bazy i bramki trybu tylko do odczytu.
 * Sprawdza: 200/400/401/403/404/500, flagę, rozdzielenie salonów (kontekst RLS
 * tylko salonu sesji, cudza karta = 404), źródło `personel` i konto z sesji,
 * wersję treści z serwera, wycofanie w trybie tylko do odczytu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/clients/[id]/consent-registry/route";
import { POST as WITHDRAW } from "@/app/api/clients/[id]/consent-registry/withdraw/route";
import { consentContactHash } from "@/lib/consents/contact";
import { SALON_A } from "./salon-staff-harness";

const m = await vi.hoisted(async () => (await import("./salon-staff-harness")).createSalonStaffMocks());
const writable = vi.hoisted(() => ({ check: vi.fn(async (_salonId: string): Promise<Response | null> => null) }));

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: (id: string) => writable.check(id) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CLIENT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const card = { id: CLIENT_ID, salonId: SALON_A, firstName: "Anna", lastName: "Nowak", phone: "+48600100200", email: "anna@example.invalid" };
const ENTRY = {
  id: "e1",
  purpose: "okienka",
  channel: "sms",
  source: "rezerwacja",
  contentVersion: "okienka.zgoda.v1",
  grantedAt: new Date("2026-12-01T10:00:00.000Z"),
  confirmedAt: null,
  confirmedVia: null,
  withdrawnAt: null,
  withdrawnSource: null,
};

const params = (id = CLIENT_ID) => ({ params: Promise.resolve({ id }) });
const get = (id = CLIENT_ID) => GET(new Request(`http://localhost/api/clients/${id}/consent-registry`) as never, params(id));
function post(body: unknown, id = CLIENT_ID) {
  return POST(
    new Request(`http://localhost/api/clients/${id}/consent-registry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }) as never,
    params(id)
  );
}
function withdraw(body: unknown, id = CLIENT_ID) {
  return WITHDRAW(
    new Request(`http://localhost/api/clients/${id}/consent-registry/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }) as never,
    params(id)
  );
}

beforeEach(() => {
  m.reset();
  writable.check.mockReset();
  writable.check.mockResolvedValue(null);
  vi.stubEnv("CONSENT_REGISTRY", "on");
});
afterEach(() => vi.unstubAllEnvs());

describe("flaga CONSENT_REGISTRY", () => {
  it.each(["", "off", "true", "ON"])("wartość %j → 404 na każdej trasie, bez sesji i bazy", async (value) => {
    vi.stubEnv("CONSENT_REGISTRY", value);
    m.asOwnerOf(SALON_A);
    expect((await get()).status).toBe(404);
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(404);
    expect((await withdraw({ purpose: "okienka" })).status).toBe(404);
    expect(m.getSession).not.toHaveBeenCalled();
    expect(m.insertedValues).toEqual([]);
    expect(m.writes).toEqual([]);
  });
});

describe("GET /api/clients/[id]/consent-registry", () => {
  it("właściciel → 200: lista bez tokenu i bez kont, daty ISO, nazwa salonu; kontekst RLS tylko salonu sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card], [card], [ENTRY], [{ name: "Salon Ania" }]);

    const res = await get();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.salonName).toBe("Salon Ania");
    // Wiersz bez skrótu kontaktu (sprzed 0027) → wysyłka tym kanałem nie wyjdzie.
    expect(body.data).toEqual([{ ...ENTRY, grantedAt: "2026-12-01T10:00:00.000Z", contactMatchesCard: false }]);
    expect(JSON.stringify(body)).not.toMatch(/token|recordedBy|withdrawnBy/i);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("recepcja → 200", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.txRows.push([card], [card], [], [{ name: "S" }]);
    expect((await get()).status).toBe(200);
  });

  it("bez sesji → 401", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
  });

  it("pracownik → 403", async () => {
    m.asStaffOf(SALON_A, "employee");
    expect((await get()).status).toBe(403);
  });

  it("zły identyfikator karty → 400", async () => {
    m.asOwnerOf(SALON_A);
    expect((await get("abc")).status).toBe(400);
  });

  it("karta spoza salonu sesji → 404 (findOne w salonie A nic nie znajduje)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await get()).status).toBe(404);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("błąd bazy → 500 bez szczegółów", async () => {
    m.asOwnerOf(SALON_A);
    const original = m.db.transaction;
    m.db.transaction = (() => {
      throw new Error("connection lost");
    }) as never;
    try {
      const res = await get();
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toContain("connection lost");
    } finally {
      m.db.transaction = original;
    }
  });
});

describe("POST /api/clients/[id]/consent-registry — zapis na prośbę klienta", () => {
  it("okienka bez kanałów → kanały z karty (sms, email), źródło personel, konto z sesji, wersja okienka.personel.v1", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([card], [{ id: "n1" }, { id: "n2" }], [ENTRY]);

    const res = await post({ purpose: "okienka", confirmed: true });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.created).toBe(2);
    const rows = m.insertedValues[0] as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.channel)).toEqual(["sms", "email"]);
    for (const row of rows) {
      expect(row).toMatchObject({
        salonId: SALON_A,
        clientId: CLIENT_ID,
        purpose: "okienka",
        source: "personel",
        recordedBy: "owner-a",
        contentVersion: "okienka.personel.v1",
      });
      expect(row.unsubscribeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // Czas z bazy (now()), nie z aplikacji; na prośbę klienta potwierdzona od razu, bez tokenu potwierdzenia.
      expect(row.grantedAt).not.toBeInstanceOf(Date);
      expect(row.confirmedAt).not.toBeNull();
      expect(row.confirmedAt).not.toBeInstanceOf(Date);
      expect(row.confirmToken).toBeNull();
    }
    // 0027: skrót kontaktu karty z chwili zapisu, osobno dla kanału; jawnego kontaktu w wierszu nie ma.
    expect(rows.map((r) => r.contactHash)).toEqual([
      consentContactHash("sms", card.phone),
      consentContactHash("email", card.email),
    ]);
    expect(JSON.stringify(rows)).not.toContain(card.phone);
    expect(JSON.stringify(rows)).not.toContain(card.email);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it.each([
    ["właściciel", () => m.asOwnerOf(SALON_A)],
    ["recepcja", () => m.asStaffOf(SALON_A, "receptionist", "rec-1")],
  ])("zdjęcie z karty (%s) → 400, bez zapisu: zgodę klient daje przy konkretnym zdjęciu", async (_label, as) => {
    as();
    m.txRows.push([card], [{ id: "n1" }], []);

    const res = await post({ purpose: "publikacja_zdjecia", confirmed: true });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Zgodę na zdjęcie klient daje przy konkretnym zdjęciu" });
    expect(m.insertedValues).toEqual([]);
  });

  it.each([
    ["bez potwierdzenia", { purpose: "okienka" }],
    ["potwierdzenie nie-true", { purpose: "okienka", confirmed: "true" }],
    ["nieznany cel", { purpose: "newsletter", confirmed: true }],
    ["nieznany kanał", { purpose: "okienka", channels: ["whatsapp"], confirmed: true }],
    ["pole spoza schematu (konto z body)", { purpose: "okienka", confirmed: true, recordedBy: "x" }],
    ["data z body", { purpose: "okienka", confirmed: true, grantedAt: "2020-01-01" }],
    ["kanały przy celu bez kanału", { purpose: "publikacja_zdjecia", channels: ["sms"], confirmed: true }],
  ])("%s → 400, bez zapisu", async (_label, body) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card]);
    expect((await post(body)).status).toBe(400);
    expect(m.insertedValues).toEqual([]);
  });

  it("kanał sms bez numeru na karcie → 400", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...card, phone: null }]);
    const res = await post({ purpose: "okienka", channels: ["sms"], confirmed: true });
    expect(res.status).toBe(400);
    expect(m.insertedValues).toEqual([]);
  });

  it.each([
    ["sms", { phone: "brak numeru" }, "Numer telefonu na karcie klienta ma nieprawidłowy format"],
    ["email", { email: "anna(at)example" }, "Adres e-mail na karcie klienta ma nieprawidłowy format"],
  ] as const)("kanał %s z kontaktem nie do rozpoznania → 400 z komunikatem, bez zapisu", async (channel, patch, message) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...card, ...patch }]);
    const res = await post({ purpose: "okienka", channels: [channel], confirmed: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: message });
    expect(m.insertedValues).toEqual([]);
  });

  it("bez kanałów w żądaniu: numer nie do rozpoznania pomija SMS, zapis tylko e-mail", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([{ ...card, phone: "brak" }], [{ id: "n1" }], [ENTRY]);
    const res = await post({ purpose: "okienka", confirmed: true });
    expect(res.status).toBe(200);
    const rows = m.insertedValues[0] as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.channel)).toEqual(["email"]);
  });

  it("karta bez kontaktu → 400", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...card, phone: null, email: " " }]);
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(400);
  });

  it("niepoprawny JSON → 400", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card]);
    expect((await post("{x")).status).toBe(400);
  });

  it("bez sesji → 401; pracownik → 403; cudza karta → 404", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(401);
    m.reset();
    m.asStaffOf(SALON_A, "employee");
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(403);
    m.reset();
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(404);
    expect(m.insertedValues).toEqual([]);
  });

  it("salon tylko do odczytu → 403 z bramki, bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card]);
    writable.check.mockResolvedValue(Response.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }));
    expect((await post({ purpose: "okienka", confirmed: true })).status).toBe(403);
    expect(writable.check).toHaveBeenCalledWith(SALON_A);
    expect(m.insertedValues).toEqual([]);
  });
});

describe("POST /api/clients/[id]/consent-registry/withdraw", () => {
  it("wycofuje aktywne zgody celu: źródło personel, konto z sesji, czas z bazy", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([card], [{ id: "e1" }], [card], [{ ...ENTRY, withdrawnAt: new Date("2026-12-02T10:00:00.000Z"), withdrawnSource: "personel" }]);

    const res = await withdraw({ purpose: "okienka" });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.withdrawn).toBe(1);
    expect(body.data[0].withdrawnAt).toBe("2026-12-02T10:00:00.000Z");
    expect(m.writes).toHaveLength(1);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("działa w trybie tylko do odczytu (bramka nie jest wołana)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card], [], []);
    writable.check.mockResolvedValue(Response.json({}, { status: 403 }));
    expect((await withdraw({ purpose: "publikacja_zdjecia" })).status).toBe(200);
    expect(writable.check).not.toHaveBeenCalled();
  });

  it("już wycofana → 200, withdrawn 0 (idempotentne)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card], [], []);
    const body = await (await withdraw({ purpose: "okienka" })).json();
    expect(body.withdrawn).toBe(0);
  });

  it.each([
    ["brak celu", {}],
    ["nieznany cel", { purpose: "x" }],
    ["pole spoza schematu", { purpose: "okienka", withdrawnBy: "x" }],
  ])("%s → 400, bez zapisu", async (_label, body) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([card]);
    expect((await withdraw(body)).status).toBe(400);
    expect(m.writes).toEqual([]);
  });

  it("bez sesji → 401; pracownik → 403; cudza karta → 404", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await withdraw({ purpose: "okienka" })).status).toBe(401);
    m.reset();
    m.asStaffOf(SALON_A, "employee");
    expect((await withdraw({ purpose: "okienka" })).status).toBe(403);
    m.reset();
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await withdraw({ purpose: "okienka" })).status).toBe(404);
    expect(m.writes).toEqual([]);
  });
});
