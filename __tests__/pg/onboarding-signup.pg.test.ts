/**
 * Źródło rejestracji, zgoda marketingowa właścicielki i zdarzenia pomiaru
 * kreatora (migracja 0026) na PRAWDZIWYM Postgresie:
 * - POST /api/register-subscription ze źródłem i zaznaczoną zgodą (flaga
 *   włączona) zapisuje źródło, zgodę i `salon_created` w TEJ SAMEJ transakcji
 *   co salon i trial (ten sam `xmin`); śmieci w źródle → 200 bez wiersza źródła;
 * - uprawnienia roli aplikacji: źródło i zdarzenia SELECT/INSERT, zgoda
 *   SELECT/INSERT/UPDATE (tylko revoked_at); bez DELETE i TRUNCATE;
 * - RLS: zapis pod kontekstem innego salonu → błąd, odczyt cudzych wierszy → 0;
 * - CHECK-i (wzór parametrów, pusty wiersz źródła, nazwa i krok zdarzenia,
 *   rozmiar props) i unikalność `salon_created` na salon;
 * - zgoda przeżywa usunięcie salonu (bez FK), źródło i zdarzenia znikają
 *   kaskadą;
 * - zapisy pod rolą aplikacji (forSalon + RLS): recordOnboardingEvent zapisuje
 *   wiersz widoczny w kontekście salonu (i niewidoczny z innego), salon demo nic
 *   nie zapisuje; recordFirstOnlineBooking dwa razy = dokładnie jeden wiersz
 *   first_online_booking, bez logger.warn.
 *
 * Atrapami są sesja, logger, lista PLANS_ON_SALE i `isEmailConfigured`;
 * trasa, bramka bety i baza są prawdziwe.
 * Dane: konta `it-k5-…`, plan `it-k5-…`; salony i wpisy sprzątane w `afterAll`.
 *
 *   pnpm test:pg (adres bazy jak w vitest.pg.config.ts)
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as registerSubscription } from "@/app/api/register-subscription/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { requiredLegalVersions } from "@/lib/legal/acceptance";
import {
  legalAcceptances,
  onboardingEvents,
  ownerMarketingConsents,
  salonSignupSources,
  salons,
  subscriptionPlans,
  user,
} from "@/lib/schema";
import { recordFirstOnlineBooking, recordOnboardingEvent } from "@/lib/server/onboarding-signup";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const { testPlanSlug } = vi.hoisted(() => ({ testPlanSlug: `it-k5-${crypto.randomUUID().slice(0, 8)}` }));
vi.mock("@/lib/plan-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan-catalog")>()),
  PLANS_ON_SALE: [testPlanSlug],
}));

const { sessionUser } = vi.hoisted(() => ({
  sessionUser: { current: { id: "", name: "IT", email: "it@example.invalid", emailVerified: true } },
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: sessionUser.current }),
  isAuthError: () => false,
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  isEmailConfigured: () => true,
}));

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; message?: unknown };

const RUN = randomUUID().slice(0, 8);
const PREFIX = `it-k5-${RUN}`;
const CONSENT_V1 = "wlasciciel.marketing.v1";
const createdUsers: string[] = [];
const createdSalons: string[] = [];
let planId = "";
let ownerSeq = 0;
/**
 * Bieżące wersje regulaminu i DPA (null, gdy dokumenty nieopublikowane): trasa bez nich
 * odpowiada 400 LEGAL_ACCEPTANCE_REQUIRED, a ten test sprawdza źródło, zgodę i zdarzenia.
 */
const LEGAL = requiredLegalVersions();

async function newAccount(label: string) {
  const id = `${PREFIX}-${label}`;
  await h!.db.insert(user).values({ id, name: "IT K5", email: `${id}@example.invalid` });
  createdUsers.push(id);
  return { id, name: "IT K5", email: `${id}@example.invalid`, emailVerified: true };
}

async function register(
  account: { id: string; name: string; email: string; emailVerified: boolean },
  body: Record<string, unknown>
) {
  sessionUser.current = account;
  vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", account.email);
  const res = await registerSubscription(
    new Request("http://localhost/api/register-subscription", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        planSlug: testPlanSlug,
        salonName: "Salon testowy PG K5",
        ...(LEGAL ? { termsVersion: LEGAL.terms, dpaVersion: LEGAL.dpa, acceptanceSource: "create_salon" } : {}),
        ...body,
      }),
    }) as never
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function salonOf(ownerId: string): Promise<string | null> {
  const [s] = await h!.db.select({ id: salons.id }).from(salons).where(eq(salons.ownerId, ownerId));
  if (s) createdSalons.push(s.id);
  return s?.id ?? null;
}

async function inRolledBackTx(fn: (c: Conn) => Promise<void>): Promise<void> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  try {
    await c.unsafe("BEGIN");
    await fn(c);
  } finally {
    await c.unsafe("ROLLBACK");
    c.release();
  }
}

async function failure(c: Conn, query: string, params?: unknown[]): Promise<PgError | null> {
  await c.unsafe("SAVEPOINT step");
  try {
    await c.unsafe(query, params);
    return null;
  } catch (e) {
    return e as PgError;
  } finally {
    await c.unsafe("ROLLBACK TO SAVEPOINT step");
  }
}

async function asApp<T>(c: Conn, salon: string, query: string, params?: unknown[]): Promise<{ rows?: T[]; error?: PgError }> {
  await c.unsafe("SAVEPOINT app");
  try {
    await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [salon]);
    return { rows: (await c.unsafe(query, params)) as T[] };
  } catch (e) {
    return { error: e as PgError };
  } finally {
    await c.unsafe("ROLLBACK TO SAVEPOINT app");
  }
}

/**
 * Salon zatwierdzony (rola migracji) dla zapisów przez forSalon; sprzątany w afterAll.
 * Każdy salon ma własne konto właściciela (salons_owner_id_uq: jeden salon na konto).
 */
async function committedSalon(): Promise<string> {
  const id = randomUUID();
  const owner = await newAccount(`owner-${++ownerSeq}`);
  await h!.db.insert(salons).values({ id, name: "IT K5 app", ownerId: owner.id });
  createdSalons.push(id);
  return id;
}

/** Wiersze zdarzeń salonu widoczne pod rolą aplikacji w kontekście `context` (odczyt cofany). */
async function eventsVisibleAs(context: string, salonId: string) {
  let rows: Array<{ name: string; step: string | null; props: Record<string, unknown> }> = [];
  await inRolledBackTx(async (c) => {
    const result = await asApp<{ name: string; step: string | null; props: Record<string, unknown> }>(
      c,
      context,
      "SELECT name, step, props FROM onboarding_events WHERE salon_id = $1::uuid ORDER BY created_at",
      [salonId]
    );
    expect(result.error).toBeUndefined();
    rows = result.rows ?? [];
  });
  return rows;
}

/**
 * Salon tymczasowy w transakcji (rola migracji), cofany z nią razem z własnym kontem
 * właściciela (salons_owner_id_uq: jeden salon na konto; owner_id ma FK do "user").
 */
async function tempSalon(c: Conn): Promise<string> {
  const id = randomUUID();
  const owner = `${PREFIX}-tmp-${randomUUID().slice(0, 8)}`;
  await c.unsafe(`INSERT INTO "user" (id, name, email) VALUES ($1, 'IT K5 tmp', $1 || '@example.invalid')`, [owner]);
  await c.unsafe("INSERT INTO salons (id, name, owner_id) VALUES ($1::uuid, 'IT K5 tmp', $2)", [id, owner]);
  return id;
}

suite("onboarding: źródło, zgoda, zdarzenia — prawdziwy Postgres (migracja 0026)", () => {
  beforeAll(async () => {
    const [plan] = await h!.db
      .insert(subscriptionPlans)
      .values({ name: "IT K5", slug: testPlanSlug, priceMonthly: "49.00" })
      .returning({ id: subscriptionPlans.id });
    planId = plan!.id;
    await newAccount("base");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!h) return;
    try {
      // Zgody bez FK nie znikają z salonem: usuwane wprost rolą migracji.
      if (createdUsers.length > 0) {
        await h.db.delete(ownerMarketingConsents).where(inArray(ownerMarketingConsents.userId, createdUsers));
        // Akceptacje regulaminu i DPA z trasy też są bez FK.
        await h.db.delete(legalAcceptances).where(inArray(legalAcceptances.userId, createdUsers));
      }
      if (createdSalons.length > 0) await h.db.delete(salons).where(inArray(salons.id, createdSalons));
      if (planId) await h.db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
      if (createdUsers.length > 0) await h.db.delete(user).where(inArray(user.id, createdUsers));
    } finally {
      await h.end();
    }
  });

  it("źródło, zgoda i salon_created w tej samej transakcji co salon i trial", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");
    const account = await newAccount("all");

    const { status } = await register(account, {
      source: { ref: "partner-anna", utm_source: "fb", code: "KOD1", codeEnteredManually: true },
      marketingConsent: true,
      marketingConsentVersion: CONSENT_V1,
    });

    expect(status).toBe(200);
    const salonId = (await salonOf(account.id))!;
    const [source] = await h!.db.select().from(salonSignupSources).where(eq(salonSignupSources.salonId, salonId));
    expect(source).toMatchObject({ ref: "partner-anna", utmSource: "fb", code: "KOD1", codeEnteredManually: true });
    const [consent] = await h!.db.select().from(ownerMarketingConsents).where(eq(ownerMarketingConsents.salonId, salonId));
    expect(consent).toMatchObject({ userId: account.id, consentTextVersion: CONSENT_V1, source: "create_salon", revokedAt: null });
    const events = await h!.db.select().from(onboardingEvents).where(eq(onboardingEvents.salonId, salonId));
    expect(events.map((e) => ({ name: e.name, props: e.props }))).toEqual([
      { name: "salon_created", props: { has_source: true, source_kind: "code" } },
    ]);

    const xmins = (await h!.observer.unsafe(
      `SELECT 'salon' AS t, xmin::text AS x FROM salons WHERE id = $1::uuid
       UNION ALL SELECT 'sub', xmin::text FROM salon_subscriptions WHERE salon_id = $1::uuid
       UNION ALL SELECT 'src', xmin::text FROM salon_signup_sources WHERE salon_id = $1::uuid
       UNION ALL SELECT 'consent', xmin::text FROM owner_marketing_consents WHERE salon_id = $1::uuid
       UNION ALL SELECT 'event', xmin::text FROM onboarding_events WHERE salon_id = $1::uuid`,
      [salonId]
    )) as Array<{ t: string; x: string }>;
    expect(xmins.map((r) => r.t).sort()).toEqual(["consent", "event", "salon", "src", "sub"]);
    expect(new Set(xmins.map((r) => r.x)).size).toBe(1);
    vi.unstubAllEnvs();
  });

  it("śmieci w źródle i flaga wyłączona → 200, salon bez wiersza źródła i bez zgody", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "");
    const account = await newAccount("junk");

    const { status } = await register(account, {
      source: { ref: "<script>", code: "żółw" },
      marketingConsent: true,
      marketingConsentVersion: CONSENT_V1,
    });

    expect(status).toBe(200);
    const salonId = (await salonOf(account.id))!;
    expect(await h!.db.select().from(salonSignupSources).where(eq(salonSignupSources.salonId, salonId))).toEqual([]);
    expect(await h!.db.select().from(ownerMarketingConsents).where(eq(ownerMarketingConsents.userId, account.id))).toEqual([]);
  });

  it("uprawnienia roli aplikacji: źródło i zdarzenia SELECT/INSERT; zgoda także UPDATE tylko revoked_at; bez DELETE/TRUNCATE", async () => {
    const privs = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"];
    const check = async (table: string) =>
      Object.fromEntries(
        ((await h!.observer.unsafe(
          `SELECT p, has_table_privilege('${APP_ROLE}', 'public.' || $2, p) AS app FROM unnest($1::text[]) AS p`,
          [privs, table]
        )) as Array<{ p: string; app: boolean }>).map((r) => [r.p, r.app])
      );
    const readInsert = { SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false };
    expect(await check("salon_signup_sources")).toEqual(readInsert);
    expect(await check("onboarding_events")).toEqual(readInsert);
    expect(await check("owner_marketing_consents")).toMatchObject({ SELECT: true, INSERT: true, DELETE: false, TRUNCATE: false });
    const [cols] = (await h!.observer.unsafe(
      `SELECT has_column_privilege('${APP_ROLE}', 'public.owner_marketing_consents', 'revoked_at', 'UPDATE') AS revoked,
              has_column_privilege('${APP_ROLE}', 'public.owner_marketing_consents', 'consent_text_version', 'UPDATE') AS version`
    )) as Array<{ revoked: boolean; version: boolean }>;
    expect(cols).toEqual({ revoked: true, version: false });
  });

  it("RLS: zdarzenie pod kontekstem innego salonu → błąd; odczyt cudzych wierszy → 0", async () => {
    await inRolledBackTx(async (c) => {
      const a = await tempSalon(c);
      const b = await tempSalon(c);
      await c.unsafe("INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'link_copied')", [a]);

      const crossInsert = await asApp(c, b, "INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'link_copied')", [a]);
      expect(crossInsert.error).toBeDefined();

      const crossRead = await asApp<{ n: string }>(c, b, "SELECT count(*)::text AS n FROM onboarding_events WHERE salon_id = $1::uuid", [a]);
      expect(crossRead.rows?.[0]?.n).toBe("0");

      const ownInsert = await asApp(c, a, "INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'qr_downloaded')", [a]);
      expect(ownInsert.error).toBeUndefined();
    });
  });

  it("CHECK: wzór parametrów źródła, pusty wiersz, nazwa i krok zdarzenia, rozmiar props → 23514", async () => {
    await inRolledBackTx(async (c) => {
      const s = await tempSalon(c);
      for (const [query, params] of [
        ["INSERT INTO salon_signup_sources (salon_id, ref) VALUES ($1::uuid, 'a b')", [s]],
        ["INSERT INTO salon_signup_sources (salon_id) VALUES ($1::uuid)", [s]],
        ["INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'page_view')", [s]],
        ["INSERT INTO onboarding_events (salon_id, name, step) VALUES ($1::uuid, 'wizard_exited', 'zdjecie')", [s]],
        ["INSERT INTO onboarding_events (salon_id, name, props) VALUES ($1::uuid, 'link_copied', '[]'::jsonb)", [s]],
        [
          "INSERT INTO onboarding_events (salon_id, name, props) VALUES ($1::uuid, 'link_copied', jsonb_build_object('x', repeat('y', 600)))",
          [s],
        ],
        ["INSERT INTO owner_marketing_consents (salon_id, user_id, consent_text_version, source) VALUES ($1::uuid, 'u', 'v1', 'email')", [s]],
      ] as const) {
        expect((await failure(c, query, [...params]))?.code, query).toBe("23514");
      }
    });
  });

  it("salon_created raz na salon (ON CONFLICT DO NOTHING nie dubluje); zdarzenia kreatora wielokrotnie", async () => {
    await inRolledBackTx(async (c) => {
      const s = await tempSalon(c);
      const once = "INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'salon_created') ON CONFLICT DO NOTHING";
      await c.unsafe(once, [s]);
      await c.unsafe(once, [s]);
      await c.unsafe("INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'link_copied'), ($1::uuid, 'link_copied')", [s]);
      const rows = (await c.unsafe(
        "SELECT name, count(*)::int AS n FROM onboarding_events WHERE salon_id = $1::uuid GROUP BY name ORDER BY name",
        [s]
      )) as Array<{ name: string; n: number }>;
      expect(rows).toEqual([
        { name: "link_copied", n: 2 },
        { name: "salon_created", n: 1 },
      ]);
    });
  });

  it("recordOnboardingEvent (forSalon, rola aplikacji, RLS) zapisuje wiersz widoczny w kontekście salonu", async () => {
    const a = await committedSalon();
    const b = await committedSalon();

    const saved = await recordOnboardingEvent(a, { name: "wizard_step_completed", step: "uslugi", props: { count: 3 } });

    expect(saved).toBe(true);
    expect(await eventsVisibleAs(a, a)).toEqual([{ name: "wizard_step_completed", step: "uslugi", props: { count: 3 } }]);
    // RLS: z kontekstu innego salonu wiersz niewidoczny.
    expect(await eventsVisibleAs(b, a)).toEqual([]);
    const all = await h!.db.select().from(onboardingEvents).where(eq(onboardingEvents.salonId, a));
    expect(all).toHaveLength(1);
  });

  it("recordOnboardingEvent dla salonu demo: false i brak zapisu", async () => {
    const countDemo = async () =>
      (await h!.db.select().from(onboardingEvents).where(eq(onboardingEvents.salonId, DEMO_SALON_ID))).length;
    const before = await countDemo();

    const saved = await recordOnboardingEvent(DEMO_SALON_ID, { name: "link_copied", step: null, props: {} });

    expect(saved).toBe(false);
    expect(await countDemo()).toBe(before);
  });

  it("recordFirstOnlineBooking dwa razy → dokładnie jeden wiersz first_online_booking, bez logger.warn", async () => {
    const a = await committedSalon();
    vi.mocked(logger.warn).mockClear();

    await recordFirstOnlineBooking(a);
    await recordFirstOnlineBooking(a);

    const rows = await h!.db.select().from(onboardingEvents).where(eq(onboardingEvents.salonId, a));
    expect(rows.map((r) => r.name)).toEqual(["first_online_booking"]);
    const days = (rows[0]!.props as Record<string, unknown>).days_since_created;
    expect(typeof days).toBe("number");
    expect(days as number).toBeGreaterThanOrEqual(0);
    expect(await eventsVisibleAs(a, a)).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("usunięcie salonu: źródło i zdarzenia kaskadą, zgoda zostaje (bez FK)", async () => {
    await inRolledBackTx(async (c) => {
      const s = await tempSalon(c);
      await c.unsafe("INSERT INTO salon_signup_sources (salon_id, ref) VALUES ($1::uuid, 'p')", [s]);
      await c.unsafe("INSERT INTO onboarding_events (salon_id, name) VALUES ($1::uuid, 'link_copied')", [s]);
      await c.unsafe(
        "INSERT INTO owner_marketing_consents (salon_id, user_id, consent_text_version, source) VALUES ($1::uuid, $2, $3, 'create_salon')",
        [s, `${PREFIX}-cascade`, CONSENT_V1]
      );
      await c.unsafe("DELETE FROM salons WHERE id = $1::uuid", [s]);
      const [counts] = (await c.unsafe(
        `SELECT (SELECT count(*) FROM salon_signup_sources WHERE salon_id = $1::uuid)::int AS src,
                (SELECT count(*) FROM onboarding_events WHERE salon_id = $1::uuid)::int AS ev,
                (SELECT count(*) FROM owner_marketing_consents WHERE salon_id = $1::uuid)::int AS consent`,
        [s]
      )) as Array<{ src: number; ev: number; consent: number }>;
      expect(counts).toEqual({ src: 0, ev: 0, consent: 1 });
    });
  });
});
