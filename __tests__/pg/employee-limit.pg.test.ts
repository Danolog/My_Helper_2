/**
 * Limit osób przyjmujących klientów w planie Basic na PRAWDZIWYM Postgresie:
 * `POST /api/employees` i `PUT /api/employees/[id]` z prawdziwym
 * `forSalon` (rola aplikacji, RLS salonu), `requireEmployeeSlot`
 * (`SET LOCAL lock_timeout` + `pg_advisory_xact_lock(730401, hashtext(salonId))`)
 * i zapisem w tej samej transakcji.
 *
 * Przypadki:
 * - równoległe dodania przy 1 osobie → dokładnie jedno 201, reszta 403, w bazie 2 osoby;
 * - równoległa reaktywacja dwóch osób przy 1 aktywnej → dokładnie jedno 200;
 * - właściciel z wierszem w Pracownikach liczy się do limitu; recepcja nie;
 * - zmiana roli z recepcji na przyjmującą przy komplecie → 403, rola bez zmian;
 * - plan czytany z prawdziwych wierszy `salon_subscriptions` w transakcji
 *   zapisu: Basic aktywny (limit), Pro aktywny i okres próbny (bez limitu),
 *   salon bez subskrypcji → 403 (fail-closed, osobno od Basic); Pro w bazie
 *   przy atrapie `readSalonWriteAccess` mówiącej „basic” → 201 (blokada nie
 *   czyta planu drugim połączeniem z puli);
 * - przełącznik wyłączony → limit nieaktywny;
 * - blokada salonu trzymana przez inną transakcję → po limicie czekania 503
 *   EMPLOYEE_SLOT_BUSY, bez nowego wiersza;
 * - PUT czyta osobę w transakcji zapisu (`SELECT … FOR UPDATE`): reaktywacja
 *   osoby, którą równoległy zapis właśnie dezaktywował, a jej miejsce zajął
 *   ktoś inny → 403 (bez obejścia limitu i bez zgubionej aktualizacji);
 * - mieszana para POST ‖ PUT-reaktywacja przy 1 osobie → dokładnie jedno 2xx;
 *   wyścig dowiedziony przez `pg_locks` (oba żądania czekają na blokadę
 *   salonu), nie przez szczęśliwy przeplot `Promise.all`.
 *
 * Atrapy: sesja i salon z sesji (`requireAuth`, `requireSalonStaff`,
 * `getUserSalonId`), bramka trybu tylko do odczytu trasy
 * (`requireWritableSalon` → pełny dostęp) i `readSalonWriteAccess`, który
 * zawsze mówi „aktywny Basic” — `requireEmployeeSlot` go nie czyta, więc plan
 * przypadku ustawia wyłącznie wiersz `salon_subscriptions` (`setSubscription`),
 * przełącznik `PLAN_TIERS_ENFORCED` (włączony, jak po wdrożeniu), limit IP, logger.
 * Dane: użytkownik `it-t3-emplim-…`, salon testu i jego wiersz subskrypcji
 * na planach `basic`/`pro` z seeda (brakujący plan test dosiewa i potem usuwa);
 * `afterAll` usuwa salon (kaskadą pracowników i subskrypcji) i użytkownika.
 * Uruchomienie: tylko CI (`pnpm test:pg -- __tests__/pg/employee-limit.pg.test.ts`).
 * Wymaga bazy po `pnpm db:migrate` (RLS i rola `myhelper_app`).
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PUT } from "@/app/api/employees/[id]/route";
import { POST } from "@/app/api/employees/route";
import { PLANS } from "@/lib/constants";
import { employees, salonSubscriptions, salons, subscriptionPlans, user } from "@/lib/schema";
import { EMPLOYEE_SLOT_LOCK_NAMESPACE } from "@/lib/server/plan-gate";
import { createMockRequest, createRouteParams, parseResponse } from "../api/helpers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({
  salonId: "",
  userId: "",
  enforced: true,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return ctl.enforced;
    },
  };
});
// Ta atrapa wygrywa z setup-salon-write-access.ts. `readSalonWriteAccess` mówi
// zawsze „aktywny Basic”: limit osób czyta plan w transakcji zapisu
// (`readSalonAccessInTx`), więc plan przypadku ustawia tylko wiersz subskrypcji.
vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async () => ({
    state: "active",
    mode: "full",
    planSlug: "basic",
    until: new Date("2099-01-01T00:00:00.000Z"),
  }),
  requireWritableSalon: async () => null,
  isOnlineBookingOpen: async () => true,
  salonFullAccessEndedAt: async () => null,
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: ctl.userId }, session: { user: { id: ctl.userId } } }),
  isAuthError: () => false,
  requireCronSecret: async () => null,
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: async () => ({ salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId }),
  requireSalonStaff: async () => ({
    ctx: { salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId },
  }),
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: async () => ctl.salonId,
}));
// Limit IP poza zakresem: wszystkie żądania testu idą z jednego adresu.
vi.mock("@/lib/rate-limit", () => ({
  apiRateLimit: { check: () => ({ success: true, remaining: 99, reset: 60_000 }) },
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-emplim-${RUN}`;
const UNTIL = new Date("2099-01-01T00:00:00.000Z");
const NON_PROVIDER = ["receptionist", "reception"];

/** Bieżąca subskrypcja salonu w przypadku: plan aktywny, okres próbny na Basic albo brak wiersza. */
type SubscriptionSeed = "activeBasic" | "activePro" | "trialBasic" | null;

/** Id planów `basic` i `pro`; `createdPlanIds` — plany dosiane przez test (do usunięcia). */
const planIds = { basic: "", pro: "" };
const createdPlanIds: string[] = [];

/**
 * Id planu o slugu z `PLANS`. Seed CI zakłada oba plany; gdy planu brak,
 * test go dosiewa (`ON CONFLICT (slug) DO NOTHING`) i usuwa w `afterAll`.
 */
async function planIdFor(slug: string): Promise<string> {
  const [inserted] = await h!.db
    .insert(subscriptionPlans)
    .values({ name: `IT T3 emplim ${slug}`, slug, priceMonthly: "1.00" })
    .onConflictDoNothing({ target: subscriptionPlans.slug })
    .returning({ id: subscriptionPlans.id });
  if (inserted) {
    createdPlanIds.push(inserted.id);
    return inserted.id;
  }
  const [existing] = await h!.db
    .select({ id: subscriptionPlans.id })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.slug, slug));
  return existing!.id;
}

/**
 * Ustawia bieżącą subskrypcję salonu testu. Najpierw usuwa wszystkie jego
 * wiersze: `salon_subscriptions_salon_current_uq` dopuszcza jeden bieżący
 * (trialing/active) wiersz na salon.
 */
async function setSubscription(seed: SubscriptionSeed) {
  await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, ctl.salonId));
  if (seed === null) return;
  const base = { salonId: ctl.salonId, planId: seed === "activePro" ? planIds.pro : planIds.basic };
  await h!.db
    .insert(salonSubscriptions)
    .values(
      seed === "trialBasic"
        ? { ...base, status: "trialing", trialEndsAt: UNTIL }
        : { ...base, status: "active", currentPeriodStart: new Date(), currentPeriodEnd: UNTIL }
    );
}

const post = (role?: string) =>
  POST(
    createMockRequest("http://localhost/api/employees", {
      method: "POST",
      body: { salonId: ctl.salonId, firstName: "IT", lastName: `Nowa ${randomUUID().slice(0, 4)}`, ...(role ? { role } : {}) },
    })
  );

const put = (id: string, body: Record<string, unknown>) =>
  PUT(
    createMockRequest(`http://localhost/api/employees/${id}`, {
      method: "PUT",
      body: { firstName: "IT", lastName: "Osoba", ...body },
    }),
    createRouteParams(id)
  );

async function seedEmployee(values: { role?: string; isActive?: boolean } = {}) {
  const [row] = await h!.db
    .insert(employees)
    .values({ salonId: ctl.salonId, firstName: "IT", lastName: "Osoba", role: values.role ?? "employee", isActive: values.isActive ?? true })
    .returning({ id: employees.id });
  return row!.id;
}

async function activeProviders() {
  const rows = await h!.db
    .select({ id: employees.id })
    .from(employees)
    .where(
      and(eq(employees.salonId, ctl.salonId), eq(employees.isActive, true), notInArray(employees.role, NON_PROVIDER))
    );
  return rows.length;
}

async function allEmployees() {
  return h!.db.select({ id: employees.id }).from(employees).where(eq(employees.salonId, ctl.salonId));
}

/** Trzyma blokadę limitu osób salonu w osobnej transakcji, aż do `release()`. */
function holdEmployeeSlotLock() {
  let release!: () => void;
  let held!: () => void;
  const releaseP = new Promise<void>((r) => (release = r));
  const heldP = new Promise<void>((r) => (held = r));
  const done = h!.db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${sql.raw(String(EMPLOYEE_SLOT_LOCK_NAMESPACE))}, hashtext(${ctl.salonId}))`
    );
    held();
    await releaseP;
  });
  return { held: heldP, release, done };
}

/**
 * Czeka, aż `count` połączeń CZEKA (granted = false) w `pg_locks` na blokadę
 * pasującą do `where`. Zwraca false po `timeoutMs` — wtedy asercja w teście pada.
 */
async function waitForWaiters(kind: "employee_slot" | "row", count = 1, timeoutMs = 4_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [r] =
      kind === "employee_slot"
        ? await h!.observer<{ n: number }[]>`
            select count(*)::int as n from pg_locks
            where locktype = 'advisory' and not granted
              and classid = ${EMPLOYEE_SLOT_LOCK_NAMESPACE}::oid and objsubid = 2
              and objid = (hashtext(${ctl.salonId})::bigint & 4294967295)::oid`
        : // Czekanie na blokadę wiersza widać jako czekanie na transakcję trzymającą wiersz.
          await h!.observer<{ n: number }[]>`
            select count(*)::int as n from pg_locks
            where locktype in ('transactionid', 'tuple') and not granted`;
    if ((r?.n ?? 0) >= count) return true;
    await new Promise((res) => setTimeout(res, 10));
  }
  return false;
}

const suite = h ? describe : describe.skip;

suite("limit osób w planie Basic — prawdziwy Postgres", () => {
  beforeAll(async () => {
    await h!.db.insert(user).values({ id: OWNER, name: "IT T3 emplim", email: `${OWNER}@example.invalid` });
    const [salon] = await h!.db
      .insert(salons)
      .values({ name: `IT T3 emplim ${RUN}`, ownerId: OWNER })
      .returning({ id: salons.id });
    ctl.salonId = salon!.id;
    ctl.userId = OWNER;
    planIds.basic = await planIdFor(PLANS.basic.slug);
    planIds.pro = await planIdFor(PLANS.pro.slug);
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (ctl.salonId) {
        await h.db.delete(employees).where(eq(employees.salonId, ctl.salonId));
        await h.db.delete(salons).where(eq(salons.id, ctl.salonId));
      }
      // Po salonie (kaskada usunęła jego subskrypcje, `plan_id` ma `onDelete: restrict`).
      if (createdPlanIds.length > 0) {
        await h.db.delete(subscriptionPlans).where(inArray(subscriptionPlans.id, createdPlanIds));
      }
      await h.db.delete(user).where(inArray(user.id, [OWNER]));
    } finally {
      await h.end();
    }
  });

  beforeEach(async () => {
    ctl.enforced = true;
    await setSubscription("activeBasic");
    await h!.db.delete(employees).where(eq(employees.salonId, ctl.salonId));
  });

  it("4 równoległe dodania przy 1 osobie → dokładnie jedno 201, reszta 403 EMPLOYEE_LIMIT_REACHED; w bazie 2 osoby", async () => {
    await seedEmployee();
    const results = await Promise.all([post(), post(), post(), post()]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 403, 403, 403]);
    for (const res of results.filter((r) => r.status === 403)) {
      expect((await parseResponse(res)).body.code).toBe("EMPLOYEE_LIMIT_REACHED");
    }
    expect(await activeProviders()).toBe(2);
  });

  it("równoległa reaktywacja dwóch osób przy 1 aktywnej → dokładnie jedno 200; aktywne 2", async () => {
    await seedEmployee();
    const a = await seedEmployee({ isActive: false });
    const b = await seedEmployee({ isActive: false });
    const results = await Promise.all([put(a, { isActive: true }), put(b, { isActive: true })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(await activeProviders()).toBe(2);
  });

  it("ponowna reaktywacja tej samej, już aktywnej osoby przy komplecie → 200 (nie liczy samej siebie)", async () => {
    await seedEmployee();
    const a = await seedEmployee();
    const { status } = await parseResponse(await put(a, { isActive: true }));
    expect(status).toBe(200);
    expect(await activeProviders()).toBe(2);
  });

  it("właściciel z wierszem w Pracownikach liczy się: owner + 1 osoba → dodanie 403", async () => {
    await seedEmployee({ role: "owner" });
    await seedEmployee();
    const { status, body } = await parseResponse(await post());
    expect(status, JSON.stringify(body)).toBe(403);
    expect(await allEmployees()).toHaveLength(2);
  });

  it("recepcja nie liczy się i przechodzi przy komplecie: 2 osoby + recepcja → 201", async () => {
    await seedEmployee();
    await seedEmployee();
    const { status, body } = await parseResponse(await post("reception"));
    expect(status, JSON.stringify(body)).toBe(201);
    expect(await activeProviders()).toBe(2);
    expect(await allEmployees()).toHaveLength(3);
  });

  it("zmiana roli z recepcji na przyjmującą przy komplecie → 403, rola bez zmian", async () => {
    await seedEmployee();
    await seedEmployee();
    const r = await seedEmployee({ role: "reception" });
    const { status } = await parseResponse(await put(r, { role: "employee" }));
    expect(status).toBe(403);
    const [row] = await h!.db.select({ role: employees.role }).from(employees).where(eq(employees.id, r));
    expect(row!.role).toBe("reception");
  });

  it("Basic aktywny w bazie: dodanie przy 2 osobach → 403 EMPLOYEE_LIMIT_REACHED z limitem 2", async () => {
    await seedEmployee();
    await seedEmployee();
    const { status, body } = await parseResponse(await post());
    expect(status, JSON.stringify(body)).toBe(403);
    expect(body).toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED", limit: 2 });
    expect(await allEmployees()).toHaveLength(2);
  });

  it.each([
    ["Pro aktywny w bazie", "activePro"],
    ["okres próbny w bazie (trialing na Basic, koniec w przyszłości)", "trialBasic"],
  ] as const)("%s: dodanie przy 2 osobach → 201 (bez limitu)", async (_name, seed) => {
    await setSubscription(seed);
    await seedEmployee();
    await seedEmployee();
    const { status, body } = await parseResponse(await post());
    expect(status, JSON.stringify(body)).toBe(201);
    expect(await activeProviders()).toBe(3);
  });

  it("Pro w bazie, atrapa readSalonWriteAccess mówi Basic → 201: limit czyta plan w transakcji zapisu", async () => {
    // `readSalonWriteAccess` (atrapa, drugie połączenie z puli) daje aktywny
    // Basic. Gdyby blokada pytała ją, dostałaby limit 2 i odmówiła.
    await setSubscription("activePro");
    await seedEmployee();
    await seedEmployee();
    const { status, body } = await parseResponse(await post());
    expect(status, JSON.stringify(body)).toBe(201);
    expect(await activeProviders()).toBe(3);
  });

  it("salon bez subskrypcji → 403 przy 2 osobach (fail-closed: zakres basic, nie Pro)", async () => {
    await setSubscription(null);
    await seedEmployee();
    await seedEmployee();
    const { status, body } = await parseResponse(await post());
    expect(status, JSON.stringify(body)).toBe(403);
    expect(body.code).toBe("EMPLOYEE_LIMIT_REACHED");
    expect(await allEmployees()).toHaveLength(2);
  });

  it("przełącznik wyłączony: Basic przy 2 osobach → 201 (limit nieaktywny)", async () => {
    ctl.enforced = false;
    await seedEmployee();
    await seedEmployee();
    const { status } = await parseResponse(await post());
    expect(status).toBe(201);
    expect(await activeProviders()).toBe(3);
  });

  it("blokada limitu trzymana przez inną transakcję → 503 EMPLOYEE_SLOT_BUSY po limicie czekania, bez nowego wiersza", async () => {
    const lock = holdEmployeeSlotLock();
    await lock.held;
    try {
      const { status, body } = await parseResponse(await post());
      expect(status, JSON.stringify(body)).toBe(503);
      expect(body.code).toBe("EMPLOYEE_SLOT_BUSY");
      expect(await allEmployees()).toHaveLength(0);
    } finally {
      lock.release();
      await lock.done;
    }
  });

  it("PUT reaktywacja czeka na wiersz osoby; w tym czasie osoba dezaktywowana, a jej miejsce zajęte → 403, aktywne 2", async () => {
    await seedEmployee();
    const x = await seedEmployee(); // komplet: 2 aktywne osoby, w tym x
    let release!: () => void;
    let held!: () => void;
    const releaseP = new Promise<void>((r) => (release = r));
    const heldP = new Promise<void>((r) => (held = r));
    // Obserwator trzyma wiersz x (FOR UPDATE), dezaktywuje go i zajmuje
    // zwolnione miejsce nową osobą — dopiero potem kończy transakcję.
    const observer = h!.db.transaction(async (tx) => {
      await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, x)).for("update");
      held();
      await releaseP;
      await tx.update(employees).set({ isActive: false }).where(eq(employees.id, x));
      await tx
        .insert(employees)
        .values({ salonId: ctl.salonId, firstName: "IT", lastName: "Zastępstwo", role: "employee", isActive: true });
    });
    await heldP;
    try {
      // Odczyt sprzed blokady widziałby x jako aktywną (bez sprawdzenia limitu).
      const pending = put(x, { isActive: true });
      expect(await waitForWaiters("row")).toBe(true);
      release();
      await observer;
      const { status, body } = await parseResponse(await pending);
      expect(status, JSON.stringify(body)).toBe(403);
      expect(body.code).toBe("EMPLOYEE_LIMIT_REACHED");
    } finally {
      release();
      await observer.catch(() => undefined);
    }
    expect(await activeProviders()).toBe(2);
    const [row] = await h!.db.select({ isActive: employees.isActive }).from(employees).where(eq(employees.id, x));
    expect(row!.isActive).toBe(false);
  });

  it("edycja danych bez isActive nie cofa równoległej dezaktywacji (zapis z wiersza po blokadzie)", async () => {
    const x = await seedEmployee();
    let release!: () => void;
    let held!: () => void;
    const releaseP = new Promise<void>((r) => (release = r));
    const heldP = new Promise<void>((r) => (held = r));
    const observer = h!.db.transaction(async (tx) => {
      await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, x)).for("update");
      held();
      await releaseP;
      await tx.update(employees).set({ isActive: false }).where(eq(employees.id, x));
    });
    await heldP;
    try {
      const pending = put(x, { lastName: "Zmienione" });
      expect(await waitForWaiters("row")).toBe(true);
      release();
      await observer;
      expect((await pending).status).toBe(200);
    } finally {
      release();
      await observer.catch(() => undefined);
    }
    const [row] = await h!.db
      .select({ isActive: employees.isActive, lastName: employees.lastName })
      .from(employees)
      .where(eq(employees.id, x));
    expect(row).toEqual({ isActive: false, lastName: "Zmienione" });
  });

  it("mieszana para POST ‖ PUT-reaktywacja przy 1 osobie: oba czekają na blokadę salonu, dokładnie jedno 2xx; aktywne 2", async () => {
    await seedEmployee();
    const a = await seedEmployee({ isActive: false });
    const lock = holdEmployeeSlotLock();
    await lock.held;
    let results: Response[] = [];
    try {
      const pending = Promise.all([post(), put(a, { isActive: true })]);
      expect(await waitForWaiters("employee_slot", 2)).toBe(true);
      lock.release();
      await lock.done;
      results = await pending;
    } finally {
      lock.release();
      await lock.done.catch(() => undefined);
    }
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201 || s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 403)).toHaveLength(1);
    expect(await activeProviders()).toBe(2);
  });

  it("4 równoległe dodania czekają na blokadę salonu (wyścig dowiedziony w pg_locks) → jedno 201", async () => {
    await seedEmployee();
    const lock = holdEmployeeSlotLock();
    await lock.held;
    let results: Response[] = [];
    try {
      const pending = Promise.all([post(), post(), post(), post()]);
      expect(await waitForWaiters("employee_slot", 4)).toBe(true);
      lock.release();
      await lock.done;
      results = await pending;
    } finally {
      lock.release();
      await lock.done.catch(() => undefined);
    }
    expect(results.map((r) => r.status).sort()).toEqual([201, 403, 403, 403]);
    expect(await activeProviders()).toBe(2);
  });
});
