// @vitest-environment node
/**
 * Strona i odwołanie z linku „Twoja wizyta” (`src/lib/visit-link-view.ts`):
 * - każdy nieaktywny przypadek (flaga wyłączona, zły kształt, nieznany,
 *   unieważniony, wygasły, stan końcowy wizyty) daje ten sam wynik `invalid`,
 *   a przy fladze wyłączonej i złym kształcie nie ma zapytania do bazy;
 * - podgląd: tylko whitelista pól (bez usługi, pracownika, klientki, ceny),
 *   odczyt przez forSalon(salon z wiersza tokenu); GET niczego nie zapisuje;
 * - zadatek tylko za bramką zadatków; BLIK w trybie tylko do odczytu tylko przy
 *   wizycie sprzed końca pełnego dostępu;
 * - odwołanie: status, unieważnienie tokenów, powiadomienie salonu ze źródłem
 *   (SMS / rezerwacja online) bez nazwy usługi; wizyta rozpoczęta → `started`;
 *   drugi z dwóch równoległych (token już unieważniony) → `invalid`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  resolveVisitToken: vi.fn(),
  isDepositEnabled: vi.fn(() => false),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null as Date | null),
  sendPushNotification: vi.fn(async () => undefined),
  notifyWaitingList: vi.fn(async () => ({ notified: 0, smsCount: 0, pushCount: 0, errors: 0 })),
  rlsSalons: [] as string[],
  tx: null as unknown,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/server/system", () => ({ resolveVisitToken: m.resolveVisitToken }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => ({
    raw: (fn: (tx: unknown) => unknown) => {
      m.rlsSalons.push(salonId);
      return fn(m.tx);
    },
  }),
}));
vi.mock("@/lib/features", () => ({ isDepositEnabled: m.isDepositEnabled }));
vi.mock("@/lib/salon-write-access", () => ({
  isOnlineBookingOpen: m.isOnlineBookingOpen,
  salonFullAccessEndedAt: m.salonFullAccessEndedAt,
}));
vi.mock("@/lib/push", () => ({ sendPushNotification: m.sendPushNotification }));
vi.mock("@/lib/waiting-list", () => ({ notifyWaitingList: m.notifyWaitingList }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { appointmentAccessTokens, appointments } from "@/lib/schema";
import { hashVisitToken } from "@/lib/visit-link";
import { cancelVisitByToken, lookupVisitLink, visitCancelSourceText } from "@/lib/visit-link-view";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPT = "22222222-2222-4222-8222-222222222222";
const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";
const NOW = new Date("2026-12-10T10:00:00.000Z");
const HOUR = 60 * 60_000;
const START = new Date(NOW.getTime() + 24 * HOUR);
const END = new Date(START.getTime() + 90 * 60_000);

function chain(result: unknown, log: Array<[string, unknown[]]>) {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") return (res: (v: unknown) => void, rej: (e: unknown) => void) => Promise.resolve(result).then(res, rej);
        return (...args: unknown[]) => {
          log.push([prop, args]);
          return proxy;
        };
      },
    }
  );
  return proxy;
}

function fakeTx(results: unknown[]) {
  const log: Array<[string, unknown[]]> = [];
  const queue = [...results];
  const next = (kind: string) => (...args: unknown[]) => {
    log.push([kind, args]);
    return chain(queue.shift(), log);
  };
  const tx = {
    select: vi.fn(next("select")),
    insert: vi.fn(next("insert")),
    update: vi.fn(next("update")),
    delete: vi.fn(next("delete")),
  };
  m.tx = tx;
  return { tx, log };
}

const target = (patch: Record<string, unknown> = {}) => ({
  tokenId: "tok-1",
  appointmentId: APPT,
  salonId: SALON,
  source: "panel",
  expiresAt: new Date(NOW.getTime() + 80 * 24 * HOUR),
  revokedAt: null,
  ...patch,
});

const visitRow = (patch: Record<string, unknown> = {}) => ({
  appointmentId: APPT,
  status: "scheduled",
  startTime: START,
  endTime: END,
  depositAmount: null,
  depositPaid: false,
  createdAt: new Date(NOW.getTime() - 24 * HOUR),
  salonName: "Salon Ewa",
  salonAddress: "ul. Długa 1, Szczecin",
  salonPhone: "+48 600 100 200",
  salonSlug: "salon-ewa",
  blikPhone: "+48 600 999 888",
  blikConsentAt: "2026-11-01T10:00:00.000Z",
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.rlsSalons.length = 0;
  vi.stubEnv("VISIT_LINK_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl");
  m.isDepositEnabled.mockReturnValue(false);
  m.isOnlineBookingOpen.mockResolvedValue(true);
  m.salonFullAccessEndedAt.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

describe("lookupVisitLink — nieaktywne linki", () => {
  it("flaga wyłączona → invalid bez zapytania do bazy", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "false");
    fakeTx([]);
    expect(await lookupVisitLink(TOKEN, NOW)).toEqual({ kind: "invalid" });
    expect(m.resolveVisitToken).not.toHaveBeenCalled();
  });

  it.each([["krótki"], [TOKEN + "x"], [APPT], [""], [null]])("zły kształt %j → invalid bez zapytania", async (bad) => {
    expect(await lookupVisitLink(bad, NOW)).toEqual({ kind: "invalid" });
    expect(m.resolveVisitToken).not.toHaveBeenCalled();
  });

  it("szukanie po skrócie SHA-256, nie po tokenie", async () => {
    m.resolveVisitToken.mockResolvedValue(null);
    await lookupVisitLink(TOKEN, NOW);
    expect(m.resolveVisitToken).toHaveBeenCalledWith(hashVisitToken(TOKEN));
  });

  it.each([
    ["nieznany", null, null],
    ["unieważniony", target({ revokedAt: NOW }), null],
    ["wygasły (90 dni)", target({ expiresAt: new Date(NOW.getTime() - 1) }), visitRow()],
    ["po wizycie + 24 h", target(), visitRow({ startTime: new Date(NOW.getTime() - 30 * HOUR), endTime: new Date(NOW.getTime() - 25 * HOUR) })],
    ["wizyta odwołana", target(), visitRow({ status: "cancelled" })],
    ["wizyta zakończona", target(), visitRow({ status: "completed" })],
    ["nie przyszła", target(), visitRow({ status: "no_show" })],
    ["wizyta usunięta (kaskada)", target(), undefined],
  ])("%s → identyczny wynik invalid", async (_n, t, row) => {
    m.resolveVisitToken.mockResolvedValue(t);
    fakeTx([row === undefined ? [] : [row]]);
    expect(await lookupVisitLink(TOKEN, NOW)).toEqual({ kind: "invalid" });
  });
});

describe("lookupVisitLink — podgląd", () => {
  it("whitelista pól; odczyt w kontekście salonu z wiersza tokenu; bez zapisu", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[visitRow()]]);
    const r = await lookupVisitLink(TOKEN, NOW);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(Object.keys(r.view).sort()).toEqual(
      ["canCancel", "deposit", "durationMinutes", "endTime", "salon", "startTime", "status"].sort()
    );
    expect(r.view).toMatchObject({
      durationMinutes: 90,
      status: "scheduled",
      canCancel: true,
      deposit: null,
      salon: { name: "Salon Ewa", address: "ul. Długa 1, Szczecin", phone: "+48 600 100 200" },
    });
    expect(r.view.salon.link).toContain("salon-ewa");
    expect(m.rlsSalons).toEqual([SALON]);
    expect(f.tx.insert).not.toHaveBeenCalled();
    expect(f.tx.update).not.toHaveBeenCalled();
    // Zadatki wyłączone: ani numeru BLIK, ani słowa „zadatek”.
    const json = JSON.stringify(r.view);
    expect(json).not.toContain("600 999 888");
    expect(json.toLowerCase()).not.toContain("zadatek");
  });

  it("wizyta w trakcie → podgląd działa, bez odwołania", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[visitRow({ startTime: new Date(NOW.getTime() - HOUR), endTime: new Date(NOW.getTime() + HOUR) })]]);
    const r = await lookupVisitLink(TOKEN, NOW);
    expect(r.kind === "ok" && r.view).toMatchObject({ status: "in_progress", canCancel: false });
  });

  it("zadatki włączone, niewpłacony → kwota i dane BLIK z bieżącym numerem salonu", async () => {
    m.isDepositEnabled.mockReturnValue(true);
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[visitRow({ depositAmount: "50.00" })]]);
    const r = await lookupVisitLink(TOKEN, NOW);
    expect(r.kind === "ok" && r.view.deposit).toEqual({
      amount: 50,
      paid: false,
      blik: { phone: "+48 600 999 888", recipient: "Salon Ewa", title: `Zadatek MH-${APPT.slice(0, 6).toUpperCase()}` },
    });
  });

  it("zadatek wpłacony → tylko „wpłacony”, bez numeru", async () => {
    m.isDepositEnabled.mockReturnValue(true);
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[visitRow({ depositAmount: "50.00", depositPaid: true })]]);
    const r = await lookupVisitLink(TOKEN, NOW);
    expect(r.kind === "ok" && r.view.deposit).toEqual({ amount: 50, paid: true, blik: null });
  });

  it("numer usunięty przez właściciela → bez danych BLIK", async () => {
    m.isDepositEnabled.mockReturnValue(true);
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[visitRow({ depositAmount: "50.00", blikPhone: null })]]);
    const r = await lookupVisitLink(TOKEN, NOW);
    expect(r.kind === "ok" && r.view.deposit?.blik).toBeNull();
  });

  it("tryb tylko do odczytu: BLIK tylko przy wizycie sprzed końca pełnego dostępu", async () => {
    m.isDepositEnabled.mockReturnValue(true);
    m.isOnlineBookingOpen.mockResolvedValue(false);
    m.salonFullAccessEndedAt.mockResolvedValue(new Date(NOW.getTime() - 12 * HOUR));
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[visitRow({ depositAmount: "50.00" })]]);
    const before = await lookupVisitLink(TOKEN, NOW);
    expect(before.kind === "ok" && before.view.deposit?.blik).not.toBeNull();

    fakeTx([[visitRow({ depositAmount: "50.00", createdAt: new Date(NOW.getTime() - HOUR) })]]);
    const after = await lookupVisitLink(TOKEN, NOW);
    expect(after.kind === "ok" && after.view.deposit?.blik).toBeNull();
  });
});

describe("cancelVisitByToken", () => {
  const details = {
    clientFirstName: null,
    clientLastName: null,
    serviceName: "Botoks czoła",
    employeeFirstName: "lek. med. Anna",
    employeeLastName: "Nowak",
    salonName: "Salon Ewa",
    ownerId: "owner-1",
  };
  const current = (patch: Record<string, unknown> = {}) => ({
    status: "scheduled",
    startTime: START,
    endTime: END,
    depositAmount: null,
    depositPaid: false,
    clientId: null,
    serviceId: "svc-1",
    employeeId: "emp-1",
    guestName: "Gość Ala",
    ...patch,
  });
  const tokenRow = [{ id: "tok-1", expiresAt: new Date(NOW.getTime() + 80 * 24 * HOUR) }];

  it.each([
    ["panel", "odwołano przez link z SMS-a"],
    ["booking", "odwołano przez link z rezerwacji online"],
  ])("źródło %s → status cancelled, unieważnienie, powiadomienie „%s” bez usługi", async (source, text) => {
    m.resolveVisitToken.mockResolvedValue(target({ source }));
    const f = fakeTx([[current()], tokenRow, [{ id: APPT }], [{ id: "tok-1" }, { id: "tok-2" }], [details], undefined]);
    const r = await cancelVisitByToken(TOKEN, NOW);
    expect(r).toMatchObject({ kind: "cancelled", depositPaid: false, appointmentId: APPT });
    const sets = f.log.filter(([mth]) => mth === "set").map(([, a]) => a[0]);
    expect(sets[0]).toMatchObject({ status: "cancelled" });
    expect(sets[1]).toEqual({ revokedAt: NOW, revokedReason: "cancelled" });
    const notif = f.log.filter(([mth]) => mth === "values").map(([, a]) => a[0] as Record<string, unknown>)[0]!;
    expect(notif).toMatchObject({ salonId: SALON, type: "system" });
    expect(notif.message).toContain(text);
    expect(notif.message).not.toContain("Botoks");
    expect(notif.message).not.toContain("lek. med.");
    expect(visitCancelSourceText(source)).toBe(text);
    expect(m.sendPushNotification).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.sendPushNotification.mock.calls)).not.toContain("Botoks");
    expect(m.rlsSalons).toEqual([SALON]);
    expect(m.notifyWaitingList).toHaveBeenCalledTimes(1);
  });

  it("rezerwacje online zamknięte → bez powiadomienia listy oczekujących", async () => {
    m.isOnlineBookingOpen.mockResolvedValue(false);
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[current()], tokenRow, [{ id: APPT }], [], [details], undefined]);
    expect((await cancelVisitByToken(TOKEN, NOW)).kind).toBe("cancelled");
    expect(m.notifyWaitingList).not.toHaveBeenCalled();
  });

  it("błąd push po zatwierdzeniu nie cofa odwołania", async () => {
    m.sendPushNotification.mockRejectedValueOnce(new Error("push down"));
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[current()], tokenRow, [{ id: APPT }], [], [details], undefined]);
    expect((await cancelVisitByToken(TOKEN, NOW)).kind).toBe("cancelled");
  });

  it("wpłacony zadatek → depositPaid: true (komunikat o zwrocie decyduje trasa)", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[current({ depositAmount: "40.00", depositPaid: true })], tokenRow, [{ id: APPT }], [], [details], undefined]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toMatchObject({ kind: "cancelled", depositPaid: true });
  });

  it("wizyta już się zaczęła → started, bez zapisu", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[current({ startTime: new Date(NOW.getTime() - 60_000) })], tokenRow]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "started" });
    expect(f.tx.update).not.toHaveBeenCalled();
    expect(f.tx.insert).not.toHaveBeenCalled();
  });

  it("drugie z dwóch równoległych odwołań: token już unieważniony pod blokadą → invalid", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[current()], []]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "invalid" });
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it("status zmieniony między blokadą a zapisem (UPDATE 0 wierszy) → invalid, bez powiadomienia", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[current()], tokenRow, []]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "invalid" });
    expect(f.tx.insert).not.toHaveBeenCalled();
    expect(m.sendPushNotification).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "completed", "no_show"])("wizyta %s → invalid", async (status) => {
    m.resolveVisitToken.mockResolvedValue(target());
    fakeTx([[current({ status })], tokenRow]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "invalid" });
  });

  it("wizyta niewidoczna pod blokadą → invalid, bez blokady tokenu", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[]]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "invalid" });
    expect(f.tx.select).toHaveBeenCalledTimes(1);
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it("kolejność blokad: najpierw wizyta, potem token (jak w innych ścieżkach statusu — bez 40P01)", async () => {
    m.resolveVisitToken.mockResolvedValue(target());
    const f = fakeTx([[current()], tokenRow, [{ id: APPT }], [], [details], undefined]);
    expect((await cancelVisitByToken(TOKEN, NOW)).kind).toBe("cancelled");
    const fromBeforeLock = f.log
      .map(([mth, a], i) => (mth === "for" && a[0] === "update" ? f.log.slice(0, i).reverse().find(([x]) => x === "from")?.[1][0] : null))
      .filter(Boolean);
    expect(fromBeforeLock).toEqual([appointments, appointmentAccessTokens]);
  });

  it("flaga wyłączona → invalid bez zapytań", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "");
    const f = fakeTx([]);
    expect(await cancelVisitByToken(TOKEN, NOW)).toEqual({ kind: "invalid" });
    expect(m.resolveVisitToken).not.toHaveBeenCalled();
    expect(f.tx.select).not.toHaveBeenCalled();
  });
});
