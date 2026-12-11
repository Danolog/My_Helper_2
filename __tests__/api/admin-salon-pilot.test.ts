/**
 * `POST /api/admin/salon-pilot` — oznaczenie pilotażu salonu przez
 * administratora platformy (`ADMIN_EMAILS`).
 *
 * Prawdziwe `requirePlatformAdmin()` (atrapa tylko sesji Better Auth),
 * prawdziwe `forSalon` i blokada salonu (`withSalonSubscriptionLock`),
 * atrapa bazy z `subscription-db-fake`. Zachowanie na prawdziwym Postgresie
 * (CHECK, kolumny w odczytach dostępu, RLS): `__tests__/pg/salon-pilot.pg.test.ts` (CI).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/admin/salon-pilot/route";
import { PILOT_DURATION_MONTHS, pilotEndsAtFrom, pilotLastDay } from "@/lib/admin-salon-pilot";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { salonDayEnd } from "@/lib/salon-clock";
import { createMockRequest } from "./helpers";
import type { SQL } from "drizzle-orm";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);
const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const ADMIN = { id: "admin-user-1", email: "admin@example.com", emailVerified: true };
const OWNER = { id: "owner-user-1", email: "owner@example.com", role: "owner" };
const SALON_ID = "11111111-1111-4111-8111-111111111111";
const SALON = { id: SALON_ID, name: "Salon Testowy", slug: "salon-testowy" };
const PLAN_BASIC = { slug: "basic" };
// „Teraz” stałe: 10.12.2026 13:00 w Warszawie. Pilotaż do 10.02.2027 (włącznie).
const NOW = new Date("2026-12-10T12:00:00.000Z");
const PILOT_END = salonDayEnd("2027-02-10");
const TRIAL_ENDS = new Date("2026-12-20T10:00:00.000Z");
const ACCEPTED_ON = "2026-12-09";
const REASON = "pilotaż: akceptacja warunków e-mailem";

function currentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    planId: "plan-basic",
    status: "trialing",
    trialEndsAt: TRIAL_ENDS,
    stripeSubscriptionId: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    pilotEndsAt: null,
    ...overrides,
  };
}

/**
 * Włączenie — wyniki odczytów w kolejności: salon → bieżący wiersz (FOR UPDATE)
 * → wcześniejsze pilotaże salonu (wszystkie wiersze) → plan (po zapisie).
 */
function queueHappyPath(row = currentRow(), usedPilots: Record<string, unknown>[] = []) {
  f.selects.push([SALON], [row], usedPilots, [PLAN_BASIC]);
}

/** Wyłączenie — salon → bieżący wiersz (FOR UPDATE) → plan (po zapisie). */
function queueDisable(row = currentRow({ pilotEndsAt: PILOT_END })) {
  f.selects.push([SALON], [row], [PLAN_BASIC]);
}

// Ślad wcześniejszego pilotażu (dowolny wiersz salonu): włączony 01.10.2026.
const USED_PILOT = {
  pilotSetAt: new Date("2026-10-01T09:00:00.000Z"),
  pilotEndsAt: new Date("2026-11-20T10:00:00.000Z"),
};

const LOCKED_PREFIX = ["execute", "execute", "lock_timeout", `lock:salon:${SALON_ID}`];
const dialect = new PgDialect();
const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
const updateWhere = () => {
  const w = f.wheres.find((x) => x.op === "update" && x.table === "salon_subscriptions");
  return w ? dialect.sqlToQuery(w.cond as SQL) : null;
};
const pilotLogs = () =>
  h.logger.info.mock.calls.filter(([msg]) => msg === "[Admin] Salon pilot set" || msg === "[Admin] Salon pilot ended");

async function post(body: unknown) {
  const res = await POST(createMockRequest("http://localhost:3000/api/admin/salon-pilot", { method: "POST", body }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const enable = (overrides: Record<string, unknown> = {}) => ({
  salonId: SALON_ID,
  enabled: true,
  acceptedOn: ACCEPTED_ON,
  reason: REASON,
  ...overrides,
});
const disable = (overrides: Record<string, unknown> = {}) => ({
  salonId: SALON_ID,
  enabled: false,
  reason: "salon zrezygnował",
  ...overrides,
});

/** Atrapa zapisu, który nie objął wiersza (pusty returning) — stan zmienił się mimo blokady. */
async function withEmptyReturning(run: () => Promise<void>) {
  const original = f.db.transaction;
  f.db.transaction = (async (fn: (tx: unknown) => Promise<unknown>) =>
    original(async (tx) => {
      const t = tx as { update: (table: unknown) => Record<string, unknown> };
      const update = t.update.bind(t);
      t.update = (table: unknown) => {
        const chain = update(table);
        return { ...chain, set: () => ({ where: () => ({ returning: async () => [] }) }) };
      };
      return fn(t);
    })) as typeof f.db.transaction;
  try {
    await run();
  } finally {
    f.db.transaction = original;
  }
}

const ORIGINAL_ADMINS = process.env.ADMIN_EMAILS;

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.ADMIN_EMAILS = "admin@example.com";
  h.getSession.mockResolvedValue({ user: ADMIN });
});

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_ADMINS === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = ORIGINAL_ADMINS;
});

describe("koniec pilotażu liczy serwer", () => {
  it(`dziś + ${PILOT_DURATION_MONTHS} miesiące, ostatnia chwila dnia w Warszawie`, () => {
    expect(pilotLastDay(NOW)).toBe("2027-02-10");
    expect(pilotEndsAtFrom(NOW).toISOString()).toBe("2027-02-10T22:59:59.999Z");
  });

  it("dzień spoza docelowego miesiąca przycina się do ostatniego (31.12 → 28.02)", () => {
    expect(pilotLastDay(new Date("2026-12-31T12:00:00.000Z"))).toBe("2027-02-28");
  });

  it("dzień liczony w strefie salonu (23:30 UTC 31.12 to już 1.01 w Warszawie)", () => {
    expect(pilotLastDay(new Date("2026-12-31T23:30:00.000Z"))).toBe("2027-03-01");
  });
});

describe("dostęp: tylko administrator platformy", () => {
  it("401 bez sesji, bez bazy", async () => {
    h.getSession.mockResolvedValue(null);
    expect((await post(enable())).status).toBe(401);
    expect(f.state.transactions).toBe(0);
  });

  it("403 dla właściciela salonu spoza ADMIN_EMAILS, bez bazy", async () => {
    h.getSession.mockResolvedValue({ user: OWNER });
    queueHappyPath();
    const { status, body } = await post(enable());
    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: "Brak uprawnień" });
    expect(f.state.transactions).toBe(0);
    expect(subWrites()).toEqual([]);
  });

  it("403 dla adresu z listy bez potwierdzonego e-maila", async () => {
    h.getSession.mockResolvedValue({ user: { ...ADMIN, emailVerified: false } });
    expect((await post(enable())).status).toBe(403);
    expect(f.log).toEqual([]);
  });
});

describe("włączenie — 200", () => {
  it("jeden zapis pod blokadą salonu: koniec pilotażu, kto, kiedy, dzień akceptacji, okres próbny do końca pilotażu", async () => {
    queueHappyPath();

    const { status, body } = await post(enable());

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        ...SALON,
        plan: "basic",
        status: "trialing",
        trialEndsAt: PILOT_END.toISOString(),
        hasStripe: false,
        hasScheduledChange: false,
        pilotEndsAt: PILOT_END.toISOString(),
      },
    });
    expect(f.log).toEqual([
      ...LOCKED_PREFIX,
      "select",
      "for:update",
      "select",
      "select",
      "update:salon_subscriptions",
      "select",
      "commit",
    ]);
    expect(subWrites()).toEqual([
      {
        op: "update",
        table: "salon_subscriptions",
        values: {
          pilotEndsAt: PILOT_END,
          pilotSetAt: NOW,
          pilotSetBy: ADMIN.id,
          pilotAcceptedOn: ACCEPTED_ON,
          trialEndsAt: PILOT_END,
        },
      },
    ]);
  });

  it("okres próbny dłuższy niż pilotaż → zostaje (nie skraca)", async () => {
    const later = new Date("2027-03-01T10:00:00.000Z");
    queueHappyPath(currentRow({ trialEndsAt: later }));
    const { status, body } = await post(enable());
    expect(status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ trialEndsAt: later, pilotEndsAt: PILOT_END }));
    expect(body.data).toEqual(expect.objectContaining({ trialEndsAt: later.toISOString() }));
  });

  it.each([
    ["okres próbny po terminie (bez zakupu)", new Date("2026-12-01T10:00:00.000Z")],
    ["okres próbny bez daty (stary wiersz)", null],
  ])("%s → 200, okres próbny do końca pilotażu", async (_n, trialEndsAt) => {
    queueHappyPath(currentRow({ trialEndsAt }));
    expect((await post(enable())).status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ trialEndsAt: PILOT_END }));
  });

  it("zapis ma warunki: ten wiersz i salon, trialing, brak Stripe, wiersz bez oznaczenia i bez śladu pilotażu", async () => {
    queueHappyPath();
    await post(enable());

    const q = updateWhere();
    expect(q).not.toBeNull();
    expect(q!.sql).toContain('"salon_subscriptions"."id" = $1');
    expect(q!.sql).toContain('"salon_subscriptions"."salon_id" = $2');
    expect(q!.sql).toContain('"salon_subscriptions"."status" = $3');
    expect(q!.sql).toContain(
      '("salon_subscriptions"."stripe_subscription_id" is null or starts_with("salon_subscriptions"."stripe_subscription_id", \'sim_\'))'
    );
    expect(q!.sql).toContain('"salon_subscriptions"."pilot_ends_at" is null');
    expect(q!.sql).toContain('"salon_subscriptions"."pilot_set_at" is null');
    expect(q!.params.slice(0, 3)).toEqual(["sub-1", SALON_ID, "trialing"]);
  });

  it("ślad: jeden log z adminUserId, salonem, datami, dniem akceptacji i powodem — bez e-maila", async () => {
    queueHappyPath();
    await post(enable({ reason: "  pilotaż  " }));

    expect(pilotLogs()).toEqual([
      [
        "[Admin] Salon pilot set",
        {
          salonId: SALON_ID,
          adminUserId: ADMIN.id,
          pilotEndsAt: PILOT_END.toISOString(),
          acceptedOn: ACCEPTED_ON,
          trialFrom: TRIAL_ENDS.toISOString(),
          trialTo: PILOT_END.toISOString(),
          reason: "pilotaż",
        },
      ],
    ]);
    expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain(ADMIN.email);
  });

  it.each([
    ["dziś", "2026-12-10"],
    ["dokładnie 60 dni temu", "2026-10-11"],
  ])("granica dnia akceptacji: %s → 200", async (_n, acceptedOn) => {
    queueHappyPath();
    expect((await post(enable({ acceptedOn }))).status).toBe(200);
  });
});

describe("wyłączenie — 200", () => {
  it("kończy pilotaż teraz: pilot_ends_at = teraz (data końca zostaje), okres próbny i ślad włączenia bez zmian", async () => {
    queueDisable(currentRow({ pilotEndsAt: PILOT_END, trialEndsAt: PILOT_END }));

    const { status, body } = await post(disable());

    expect(status).toBe(200);
    expect(subWrites()).toEqual([{ op: "update", table: "salon_subscriptions", values: { pilotEndsAt: NOW } }]);
    expect(body.data).toEqual(
      expect.objectContaining({ trialEndsAt: PILOT_END.toISOString(), pilotEndsAt: NOW.toISOString(), status: "trialing" })
    );
    // Zapis tylko trwającego pilotażu (koniec później niż teraz).
    const q = updateWhere()!;
    expect(q.sql).toContain('"salon_subscriptions"."pilot_ends_at" > $');
    expect(q.params).toContainEqual(NOW.toISOString());
    expect(pilotLogs()).toEqual([
      [
        "[Admin] Salon pilot ended",
        {
          salonId: SALON_ID,
          adminUserId: ADMIN.id,
          plannedEndsAt: PILOT_END.toISOString(),
          pilotEndsAt: NOW.toISOString(),
          reason: "salon zrezygnował",
        },
      ],
    ]);
  });

  it("wyłączenie nie wymaga dnia akceptacji (pole ignorowane)", async () => {
    queueDisable();
    expect((await post(disable({ acceptedOn: "nie-data" }))).status).toBe(200);
  });
});

describe("409: tylko trialing bez Stripe, pilotaż raz na salon", () => {
  it.each([
    ["wiersz active (kupiony plan)", currentRow({ status: "active", trialEndsAt: null }), "NOT_IN_TRIAL"],
    ["trialing ze Stripe (okres próbny w Stripe)", currentRow({ stripeSubscriptionId: "sub_live_1" }), "STRIPE_MANAGED"],
  ] as const)("włączenie: %s → %s, bez zapisu i śladu", async (_n, row, code) => {
    queueHappyPath(row);
    const { status, body } = await post(enable());
    expect(status).toBe(409);
    expect(body.code).toBe(code);
    expect(subWrites()).toEqual([]);
    expect(pilotLogs()).toEqual([]);
  });

  it.each([
    ["pilotaż trwa na bieżącym wierszu", currentRow({ pilotEndsAt: PILOT_END }), [{ pilotSetAt: NOW, pilotEndsAt: PILOT_END }]],
    ["pilotaż wyłączony albo po terminie (ślad na bieżącym wierszu)", currentRow({ pilotEndsAt: USED_PILOT.pilotEndsAt }), [USED_PILOT]],
    ["pilotaż na starszym wierszu salonu (np. anulowanym)", currentRow(), [USED_PILOT]],
  ] as const)("włączenie: %s → 409 PILOT_ALREADY_USED z datą, bez zapisu i śladu", async (_n, row, used) => {
    queueHappyPath(row, [...used]);
    const { status, body } = await post(enable());
    expect(status).toBe(409);
    expect(body.code).toBe("PILOT_ALREADY_USED");
    expect(body.error).toMatch(/pilotaż przysługuje raz/i);
    expect(subWrites()).toEqual([]);
    expect(pilotLogs()).toEqual([]);
  });

  it("włączenie: komunikat podaje dzień włączenia wcześniejszego pilotażu", async () => {
    queueHappyPath(currentRow(), [USED_PILOT]);
    const { body } = await post(enable());
    expect(body.error).toContain("01.10.2026");
  });

  it.each([
    ["salon bez oznaczenia", currentRow(), "NOT_PILOT"],
    ["pilotaż już się zakończył (termin minął albo wyłączony)", currentRow({ pilotEndsAt: USED_PILOT.pilotEndsAt }), "NOT_PILOT"],
    ["koniec pilotażu dokładnie teraz", currentRow({ pilotEndsAt: NOW }), "NOT_PILOT"],
    ["wiersz active z oznaczeniem (po zakupie)", currentRow({ status: "active", pilotEndsAt: PILOT_END }), "NOT_IN_TRIAL"],
  ] as const)("wyłączenie: %s → %s, bez zapisu", async (_n, row, code) => {
    queueDisable(row);
    const { status, body } = await post(disable());
    expect(status).toBe(409);
    expect(body.code).toBe(code);
    expect(subWrites()).toEqual([]);
  });

  it.each([
    ["włączenie", enable, () => queueHappyPath()],
    ["wyłączenie", disable, () => queueDisable()],
  ] as const)("%s: zapis warunkowy nie objął wiersza → 409 PILOT_NOT_CHANGED, bez śladu", async (_n, build, queue) => {
    queue();
    await withEmptyReturning(async () => {
      const { status, body } = await post(build());
      expect(status).toBe(409);
      expect(body.code).toBe("PILOT_NOT_CHANGED");
      expect(pilotLogs()).toEqual([]);
    });
  });

  it.each([DEMO_SALON_ID, DEMO_SALON_ID.toUpperCase()])("409 DEMO_SALON (%s) → bez transakcji", async (salonId) => {
    const { status, body } = await post(enable({ salonId }));
    expect(status).toBe(409);
    expect(body.code).toBe("DEMO_SALON");
    expect(f.state.transactions).toBe(0);
  });
});

describe("404 / 503 / 500", () => {
  it("404: salon nie istnieje → bez odczytu subskrypcji", async () => {
    f.selects.push([]);
    const { status, body } = await post(enable());
    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie istnieje");
    expect(f.log).toEqual([...LOCKED_PREFIX, "select", "commit"]);
  });

  it("404: salon bez bieżącej subskrypcji", async () => {
    f.selects.push([SALON], []);
    const { status, body } = await post(enable());
    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie ma bieżącej subskrypcji");
    expect(subWrites()).toEqual([]);
  });

  it.each(["40P01", "55P03"])("503: %s przy blokadzie → LOCK_BUSY, bez odczytu i zapisu", async (code) => {
    f.state.failNextLock = { code };
    queueHappyPath();
    const { status, body } = await post(enable());
    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(f.log).not.toContain("select");
    expect(f.committed).toEqual([]);
  });

  it("500: błąd bazy przy zapisie → rollback, odpowiedź bez szczegółów, bez śladu", async () => {
    f.state.failNextSubscriptionWrite = { code: "XX000" };
    queueHappyPath();
    const { status, body } = await post(enable());
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się zmienić pilotażu" });
    expect(f.committed).toEqual([]);
    expect(f.log.at(-1)).toBe("rollback");
    expect(pilotLogs()).toEqual([]);
  });
});

describe("400: walidacja przed blokadą i bazą", () => {
  it.each([
    ["salonId nie jest UUID", enable({ salonId: "salon-1" })],
    ["brak enabled", enable({ enabled: undefined })],
    ["enabled jako napis", enable({ enabled: "true" })],
    ["włączenie bez dnia akceptacji", enable({ acceptedOn: undefined })],
    ["zły format dnia akceptacji", enable({ acceptedOn: "09.12.2026" })],
    ["nieistniejący dzień", enable({ acceptedOn: "2026-11-31" })],
    ["akceptacja z przyszłości (jutro)", enable({ acceptedOn: "2026-12-11" })],
    ["akceptacja starsza niż 60 dni", enable({ acceptedOn: "2026-10-10" })],
    ["brak powodu", enable({ reason: undefined })],
    ["powód za krótki", enable({ reason: " a " })],
    ["powód za długi", enable({ reason: "x".repeat(201) })],
    ["powód z adresem e-mail", enable({ reason: "zgoda od jan@example.com" })],
    ["powód z telefonem", disable({ reason: "tel. 600 100 200" })],
    ["tablica zamiast obiektu", [SALON_ID, true]],
  ] as const)("%s → 400, bez transakcji", async (_n, body) => {
    const { status } = await post(body);
    expect(status).toBe(400);
    expect(f.state.transactions).toBe(0);
  });

  it("nie-JSON → 400, bez transakcji", async () => {
    const res = await POST(
      new Request("http://localhost:3000/api/admin/salon-pilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      })
    );
    expect(res.status).toBe(400);
    expect(f.state.transactions).toBe(0);
  });

  it("administrator nie podaje końca pilotażu: pole pilotEndsAt z żądania nie zmienia zapisu", async () => {
    queueHappyPath();
    await post(enable({ pilotEndsAt: "2030-01-01T00:00:00.000Z" }));
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ pilotEndsAt: PILOT_END }));
  });
});
