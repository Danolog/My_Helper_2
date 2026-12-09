/**
 * Blokada zakupu planu (`withSalonCheckoutLock`, przestrzeń `checkout` = 730_103, #846)
 * na PRAWDZIWYM Postgresie, przez prawdziwą trasę `POST /api/subscriptions/checkout`.
 *
 * Warunek W2 recenzji #846: test jednostkowy sprawdza tylko wyrenderowany SQL, a tu
 * blokada idzie przez `forSalon(salonId).raw` (rola aplikacji, RLS salonu) i prawdziwy
 * `pg_advisory_xact_lock` z `lock_timeout` 5 s.
 *
 * Dowody:
 * 1. Dwa równoczesne zakupy tego samego salonu: drugi CZEKA w `pg_locks` (granted = false)
 *    i rusza dopiero po zakończeniu pierwszego (kolejność wywołań Stripe: lista, utworzenie,
 *    lista, utworzenie). Gdy pierwszy trzyma blokadę dłużej niż `lock_timeout`, drugi dostaje
 *    503 CHECKOUT_IN_PROGRESS i nie woła Stripe (bez listy, bez nowej sesji).
 * 2. Trzymana blokada jest widoczna w `pg_locks` jako advisory w przestrzeni 730103,
 *    z kluczem `hashtext(salonId)` tego salonu.
 * 3. Zakup innego salonu w tym czasie nie czeka: 200 przed zwolnieniem blokady A.
 *
 * Bariera: atrapa Stripe zatrzymuje NASTĘPNE `checkout.sessions.list` (pierwsze wywołanie
 * Stripe pod blokadą), więc pierwsze żądanie trzyma blokadę, dopóki test jej nie zwolni.
 * Każde oczekiwanie testu ma limit (`within`, 10 s), bariera jest zwalniana w `finally`,
 * więc błąd asercji nie zawiesza CI.
 *
 * Atrapy: Stripe, logger, sesja (`requireAuth`, `getUserSalonId` — salon i konto z
 * AsyncLocalStorage, osobno dla każdego równoczesnego żądania), lista `PLANS_ON_SALE`
 * (slug planu testu) i przełącznik zakupu. Baza, rola aplikacji i blokady — prawdziwe.
 * Dane: konta i plan z prefiksem it-t3- (sprzątanie z pg-harness.ts), dwa salony z danymi
 * do faktury i akceptacją umowy powierzenia; wszystko usuwane w afterAll.
 * Uruchomienie: pnpm test:pg (adres bazy jak w vitest.pg.config.ts); wymaga bazy po db:migrate.
 */
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as checkoutSubscription } from "@/app/api/subscriptions/checkout/route";
import { requiredLegalVersions } from "@/lib/legal/acceptance";
import { logger } from "@/lib/logger";
import { strictRateLimit } from "@/lib/rate-limit";
import { legalAcceptances, salons, subscriptionPlans, user } from "@/lib/schema";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

/** Sesja żądania: każde równoczesne wywołanie trasy ma własny salon i konto. */
interface RequestSession {
  userId: string;
  salonId: string;
}
const sessions = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  return new AsyncLocalStorage<RequestSession>();
});

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
const { getStripeMock } = vi.hoisted(() => ({ getStripeMock: vi.fn() }));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => getStripeMock(),
  isStripeWebhookConfigured: () => true,
  getStripeWebhookSecret: () => "mock-webhook-secret",
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// Schemat body przyjmuje tylko slugi z PLANS_ON_SALE: lista = slug planu testu, reszta modułu prawdziwa.
const { testPlanSlug } = vi.hoisted(() => ({ testPlanSlug: `it-t3-ck-${crypto.randomUUID().slice(0, 8)}` }));
vi.mock("@/lib/plan-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan-catalog")>()),
  PLANS_ON_SALE: [testPlanSlug],
}));
vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isPlanPurchaseOpen: () => true,
}));
const { MAIL_DOMAIN } = vi.hoisted(() => ({ MAIL_DOMAIN: "example.invalid" }));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => {
    const s = sessions.getStore();
    if (!s) throw new Error("checkout called outside a test session");
    return { user: { id: s.userId, name: "IT checkout", email: `${s.userId}@${MAIL_DOMAIN}` } };
  },
  isAuthError: () => false,
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: async () => sessions.getStore()?.salonId ?? null,
}));

// ---------------------------------------------------------------- limity czasu

/** Górny limit każdego oczekiwania testu: zawieszone żądanie kończy test błędem, nie zawiesza CI. */
const WAIT_LIMIT_MS = 10_000;

function within<T>(promise: Promise<T>, label: string, ms = WAIT_LIMIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout ${ms} ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------- atrapa Stripe

/** Kolejność wywołań Stripe pod blokadą: "list" albo "create:<salonId>". */
const stripeCalls: string[] = [];
/** Bariera NASTĘPNEGO `checkout.sessions.list`: wywołanie czeka na `release`. */
let listGate: { reached: () => void; wait: Promise<void> } | null = null;

function gateNextList() {
  let release!: () => void;
  let reached!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const reachedP = new Promise<void>((r) => (reached = r));
  listGate = { reached, wait };
  return { reached: reachedP, release };
}

const fakeStripe = {
  checkout: {
    sessions: {
      list: vi.fn(async () => {
        stripeCalls.push("list");
        const gate = listGate;
        if (gate) {
          listGate = null;
          gate.reached();
          await gate.wait;
        }
        return { data: [], has_more: false };
      }),
      expire: vi.fn(async (id: string) => ({ id, status: "expired" })),
      create: vi.fn(async (params: { metadata?: { salonId?: string } }) => {
        const salonId = params.metadata?.salonId ?? "";
        stripeCalls.push(`create:${salonId}`);
        const id = `cs_it_${randomUUID().slice(0, 8)}`;
        return { id, url: `https://checkout.${MAIL_DOMAIN}/${id}` };
      }),
    },
  },
};

// ---------------------------------------------------------------- dane testu

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-ck-a-${RUN}`;
const OWNER_B = `it-t3-ck-b-${RUN}`;
const ids = { salonA: "", salonB: "", plan: "" };

/** Komplet danych do faktury (src/lib/billing-data.ts); wartości fikcyjne, NIP z poprawną sumą. */
const BILLING = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  settingsJson: { nip: "1234563218", sellerLegalName: "Anna Testowa Studio Test" },
};

async function checkout(session: RequestSession) {
  const res = await sessions.run(session, () =>
    checkoutSubscription(
      new Request("http://localhost/api/subscriptions/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ planSlug: testPlanSlug, acceptedTermsVersion: requiredLegalVersions()!.terms }),
      })
    )
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const salonA = () => ({ userId: OWNER_A, salonId: ids.salonA });
const salonB = () => ({ userId: OWNER_B, salonId: ids.salonB });

/** Połączenia z blokadą zakupu salonu w `pg_locks`: przyznane (granted) albo czekające. */
async function checkoutLocks(salonId: string, granted: boolean): Promise<number> {
  const ns = SUBSCRIPTION_LOCK_NAMESPACE.checkout;
  const [r] = await h!.observer<{ n: number }[]>`
    select count(*)::int as n from pg_locks
    where locktype = 'advisory' and granted = ${granted}
      and classid = ${ns}::oid and objsubid = 2
      and objid = (hashtext(${salonId})::bigint & 4294967295)::oid`;
  return r?.n ?? 0;
}

/** Czeka (najwyżej `timeoutMs`), aż ktoś czeka na blokadę zakupu salonu; false po limicie. */
async function waitForCheckoutWaiter(salonId: string, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await checkoutLocks(salonId, false)) >= 1) return true;
    await new Promise((res) => setTimeout(res, 20));
  }
  return false;
}

/**
 * Pierwsze żądanie zakupu salonu A zatrzymane na barierze listy sesji, czyli pod blokadą
 * zakupu. `finish` zwalnia barierę i czeka na odpowiedź (z limitem); wolno wołać wielokrotnie.
 */
async function holdCheckoutOfSalonA() {
  const gate = gateNextList();
  const first = checkout(salonA());
  await within(gate.reached, "first checkout reaches Stripe list under the lock");
  return {
    first,
    finish: async () => {
      gate.release();
      return within(first, "first checkout finishes after the barrier");
    },
  };
}

const suite = h ? describe : describe.skip;

suite("blokada zakupu planu (checkout, 730_103) — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT checkout A", email: `${OWNER_A}@${MAIL_DOMAIN}` },
      { id: OWNER_B, name: "IT checkout B", email: `${OWNER_B}@${MAIL_DOMAIN}` },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: `IT T3 checkout A ${RUN}`, ownerId: OWNER_A, ...BILLING })
      .returning();
    const [b] = await db
      .insert(salons)
      .values({ name: `IT T3 checkout B ${RUN}`, ownerId: OWNER_B, ...BILLING })
      .returning();
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({ name: "IT T3 checkout", slug: testPlanSlug, priceMonthly: "49.00" })
      .returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
    ids.plan = plan!.id;
    // Umowa powierzenia w bieżącej wersji: bez niej trasa odmawia 409 DPA_ACCEPTANCE_REQUIRED.
    const dpa = requiredLegalVersions()!.dpa;
    await db.insert(legalAcceptances).values([
      { salonId: ids.salonA, userId: OWNER_A, document: "dpa", version: dpa, source: "create_salon" },
      { salonId: ids.salonB, userId: OWNER_B, document: "dpa", version: dpa, source: "create_salon" },
    ]);
    getStripeMock.mockReturnValue(fakeStripe);
  });

  afterAll(async () => {
    if (!h) return;
    try {
      const salonIds = [ids.salonA, ids.salonB].filter(Boolean);
      if (salonIds.length > 0) {
        // Akceptacje (DPA z beforeAll, regulamin z każdego zakupu) nie mają FK do salonu.
        await h.db.delete(legalAcceptances).where(inArray(legalAcceptances.salonId, salonIds));
        await h.db.delete(salons).where(inArray(salons.id, salonIds));
      }
      if (ids.plan) await h.db.delete(subscriptionPlans).where(inArray(subscriptionPlans.id, [ids.plan]));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  beforeEach(() => {
    stripeCalls.length = 0;
    listGate = null;
    fakeStripe.checkout.sessions.list.mockClear();
    fakeStripe.checkout.sessions.create.mockClear();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.error).mockClear();
    strictRateLimit.reset();
    // Bez hostingu: cena tworzona w żądaniu z planu testu (slug spoza basic/pro).
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("K_SERVICE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("przestrzeń checkout = 730103; trzymana blokada widoczna w pg_locks jako advisory dla tego salonu", async () => {
    expect(SUBSCRIPTION_LOCK_NAMESPACE.checkout).toBe(730_103);
    expect(await checkoutLocks(ids.salonA, true)).toBe(0);

    const held = await holdCheckoutOfSalonA();
    try {
      expect(await checkoutLocks(ids.salonA, true)).toBe(1);
      expect(await checkoutLocks(ids.salonB, true)).toBe(0);
    } finally {
      const res = await held.finish();
      expect(res.status).toBe(200);
    }
    // Blokada xact: zwolniona razem z transakcją.
    expect(await checkoutLocks(ids.salonA, true)).toBe(0);
  });

  it("dwa równoczesne zakupy salonu: drugi czeka w pg_locks i rusza dopiero po pierwszym", async () => {
    const held = await holdCheckoutOfSalonA();
    let second: Promise<{ status: number; body: Record<string, unknown> }> | null = null;
    try {
      second = checkout(salonA());
      expect(await waitForCheckoutWaiter(ids.salonA)).toBe(true);
      // Drugie żądanie stoi na blokadzie: żadnego wywołania Stripe poza listą pierwszego.
      expect(stripeCalls).toEqual(["list"]);
    } finally {
      // Gdy asercja wyżej padnie, drugie żądanie nie może zostawić nieobsłużonego błędu.
      second?.catch(() => {});
      const first = await held.finish();
      expect(first.status).toBe(200);
    }
    const res = await within(second!, "second checkout finishes after the first");
    expect(res.status).toBe(200);
    expect(res.body.url).toEqual(expect.any(String));
    // Sekcje pod blokadą nie przeplatają się: druga lista dopiero po utworzeniu pierwszej sesji.
    expect(stripeCalls).toEqual(["list", `create:${ids.salonA}`, "list", `create:${ids.salonA}`]);
  });

  it(
    "blokada trzymana dłużej niż lock_timeout: drugi zakup → 503 CHECKOUT_IN_PROGRESS bez wywołania Stripe",
    async () => {
      const held = await holdCheckoutOfSalonA();
      try {
        const started = Date.now();
        const res = await within(checkout(salonA()), "second checkout gives up on the lock");
        expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
        expect(res.status).toBe(503);
        expect(res.body).toEqual(expect.objectContaining({ success: false, code: "CHECKOUT_IN_PROGRESS" }));
        // Ani lista, ani nowa sesja: jedyne wywołanie Stripe to lista pierwszego żądania.
        expect(stripeCalls).toEqual(["list"]);
        expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
          "Subscription checkout refused: another checkout of this salon in progress",
          expect.objectContaining({ planSlug: testPlanSlug })
        );
      } finally {
        const first = await held.finish();
        expect(first.status).toBe(200);
      }
      expect(stripeCalls).toEqual(["list", `create:${ids.salonA}`]);
    },
    30_000
  );

  it("zakup innego salonu nie czeka na blokadę salonu A", async () => {
    const held = await holdCheckoutOfSalonA();
    try {
      const started = Date.now();
      const res = await within(checkout(salonB()), "checkout of salon B while A holds its lock");
      // Wyraźnie poniżej lock_timeout (5 s): B nie stał w kolejce za A.
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(res.status).toBe(200);
      expect(stripeCalls).toEqual(["list", "list", `create:${ids.salonB}`]);
      // A nadal trzyma swoją blokadę, nikt na nią nie czekał.
      expect(await checkoutLocks(ids.salonA, true)).toBe(1);
      expect(await checkoutLocks(ids.salonA, false)).toBe(0);
    } finally {
      const first = await held.finish();
      expect(first.status).toBe(200);
    }
    expect(stripeCalls).toEqual(["list", "list", `create:${ids.salonB}`, `create:${ids.salonA}`]);
  });
});
