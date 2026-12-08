/**
 * POST /api/register-subscription — konto wyłącznie z sesji.
 *
 * Przed poprawką trasa szukała konta po `email` z body (alias `userTable`),
 * potem tworzyła salon dla TAMTEGO konta albo zmieniała `planId` jego
 * istniejącej subskrypcji. Skutki (P1, audyt bezpieczeństwa):
 *  (a) konto A z e-mailem B w body zmienia plan subskrypcji salonu B,
 *  (b) konto A przestawia własną subskrypcję na Pro bez płatności,
 *  (c) 404 "User not found" / 200 zdradza, czy konto o danym e-mailu istnieje.
 *
 * Kontrakt po poprawce: konto = authResult.user.id, e-mail z body ignorowany;
 * istniejącej subskrypcji ta trasa nie zmienia (zmiana planu tylko przez
 * Stripe) — 409, bez zapisu.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE } from "@/lib/beta-access";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { createMockRequest, parseResponse } from "./helpers";

const USER_A = { id: "user-a", name: "Anna", email: "anna@example.com", emailVerified: true };
const EMAIL_B = "bartek@example.com";
const SALON_A = crypto.randomUUID();
const SALON_B = crypto.randomUUID();
const PLAN_BASIC = { id: crypto.randomUUID(), slug: "basic", name: "Basic" };
const PLAN_PRO = { id: crypto.randomUUID(), slug: "pro", name: "Pro" };

// Stan "bazy": wynik db.select(...) zależy od tabeli w `from` (mock ignoruje
// where — co trasa filtruje, sprawdzamy przez wywołania eq).
let tableRows: Record<string, unknown[]> = {};
const selectedTables: string[] = [];
const mockUpdate = vi.fn();
const mockUpdateSet = vi.fn();
const mockInsert = vi.fn();
const mockInsertValues = vi.fn();

function chain(result: () => unknown[]) {
  const c: Record<string, unknown> = {};
  let fromTable: string | null = null;
  for (const m of ["select", "where", "limit", "returning", "onConflictDoNothing"]) c[m] = vi.fn(() => c);
  c.from = vi.fn((table: { _table?: string }) => {
    fromTable = String(table._table);
    selectedTables.push(fromTable);
    return c;
  });
  c.set = vi.fn((v: unknown) => {
    mockUpdateSet(v);
    return c;
  });
  c.values = vi.fn((v: unknown) => {
    mockInsertValues(v);
    return c;
  });
  c.then = (resolve: (v: unknown[]) => unknown) =>
    resolve(fromTable ? (tableRows[fromTable] ?? []) : result());
  return c;
}

// Kolejność operacji (T3b): `tx:start`, `lock_timeout`, `select:<tabela>`,
// `insert:<tabela>`, `lock:salon:<id>`, `commit`/`rollback`.
const opLog: string[] = [];
const dbOutsideTx = { insert: vi.fn(), update: vi.fn() };
let failInsert: { table: string; error: unknown } | null = null;

function insertChain(table: { _table?: string }) {
  mockInsert(table._table);
  opLog.push(`insert:${table._table}`);
  if (failInsert && failInsert.table === table._table) {
    const { error } = failInsert;
    failInsert = null;
    const c: Record<string, unknown> = {};
    for (const m of ["values", "returning"]) c[m] = (v: unknown) => (m === "values" && mockInsertValues(v), c);
    c.then = (_res: unknown, rej: (e: unknown) => unknown) => rej(error);
    return c;
  }
  return chain(() =>
    table._table === "salons"
      ? [{ id: SALON_A }]
      : [{ id: crypto.randomUUID(), status: "trialing", trialEndsAt: new Date() }]
  );
}

function selectChainLogged() {
  const c = chain(() => []);
  const from = c.from as (t: { _table?: string }) => unknown;
  c.from = (t: { _table?: string }) => {
    opLog.push(`select:${t._table}`);
    return from(t);
  };
  return c;
}

vi.mock("@/lib/db", () => ({
  db: {
    select: () => selectChainLogged(),
    update: (...args: unknown[]) => {
      dbOutsideTx.update(...args);
      mockUpdate(...args);
      return chain(() => []);
    },
    insert: (table: { _table?: string }) => {
      dbOutsideTx.insert(table._table);
      return insertChain(table);
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      opLog.push("tx:start");
      const tx = {
        select: () => selectChainLogged(),
        insert: (table: { _table?: string }) => insertChain(table),
        update: (...args: unknown[]) => {
          mockUpdate(...args);
          return chain(() => []);
        },
      };
      try {
        const r = await fn(tx);
        opLog.push("commit");
        return r;
      } catch (e) {
        opLog.push("rollback");
        throw e;
      }
    },
  },
}));

const { lockFailure } = vi.hoisted(() => ({ lockFailure: { next: null as { code: string } | null } }));
vi.mock("@/lib/subscription-locks", () => ({
  setSubscriptionLockTimeout: async () => {
    opLog.push("lock_timeout");
  },
  lockSalonSubscriptions: async (_tx: unknown, salonId: string) => {
    opLog.push(`lock:salon:${salonId}`);
    if (lockFailure.next) {
      const err = Object.assign(new Error("lock failure"), lockFailure.next);
      lockFailure.next = null;
      throw err;
    }
  },
  isSubscriptionLockFailure: (e: unknown) => ["40P01", "55P03"].includes(String((e as { code?: unknown }).code)),
}));

vi.mock("@/lib/schema", () => {
  const table = (name: string) =>
    new Proxy({}, { get: (_t, col) => (col === "_table" ? name : `${name}.${String(col)}`) });
  return {
    subscriptionPlans: table("subscriptionPlans"),
    salonSubscriptions: table("salonSubscriptions"),
    salons: table("salons"),
    salonSlugHistory: table("salonSlugHistory"),
    user: table("user"),
    legalAcceptances: table("legalAcceptances"),
    salonSignupSources: table("salonSignupSources"),
    ownerMarketingConsents: table("ownerMarketingConsents"),
    onboardingEvents: table("onboardingEvents"),
  };
});

// Stan publikacji dokumentów prawnych. Domyślnie jak w module (nieopublikowane);
// testy akceptacji włączają flagę i ustawiają wersje.
const legalState = vi.hoisted(() => ({
  published: false,
  terms: null as string | null,
  dpa: null as string | null,
}));
vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/legal/documents")>();
  return {
    ...real,
    get LEGAL_DOCS_PUBLISHED() {
      return legalState.published;
    },
    get LEGAL_DOCUMENTS() {
      return {
        ...real.LEGAL_DOCUMENTS,
        terms: { ...real.LEGAL_DOCUMENTS.terms, version: legalState.terms },
        dpa: { ...real.LEGAL_DOCUMENTS.dpa, version: legalState.dpa },
      };
    },
  };
});

const mockEq = vi.fn((...args: unknown[]) => ({ type: "eq", args }));
vi.mock("drizzle-orm", () => ({
  eq: (...args: unknown[]) => mockEq(...args),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
}));

// Wolny adres `/s/<slug>` wybiera wyjście systemowe (zajęte adresy należą do innych
// salonów). Atrapa odnotowuje wywołanie w opLog i oddaje `base` albo pierwszy wolny
// sufiks z listy `takenSlugs`.
const slugState = vi.hoisted(() => ({ taken: [] as string[] }));
const mockPickFreeSalonSlug = vi.fn(async (base: string) => {
  opLog.push(`pick:slug:${base}`);
  if (!slugState.taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!slugState.taken.includes(`${base}-${n}`)) return `${base}-${n}`;
});
vi.mock("@/lib/server/system", () => ({
  pickFreeSalonSlug: (base: string) => mockPickFreeSalonSlug(base),
}));

const mockRequireAuth = vi.fn();
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Poczta na serwerze (isEmailConfigured): domyślnie skonfigurowana; testy bramki
// bety sprawdzają też serwer bez poczty.
const emailState = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/email", () => ({
  isEmailConfigured: () => emailState.configured,
}));

import { POST } from "@/app/api/register-subscription/route";

/**
 * Nazwa salonu w żądaniach, które nie sprawdzają nazwy. Celowo z tym samym
 * adresem co dawny „Salon <imię konta>” (`salon-anna`), więc testy adresów
 * niżej się nie zmieniają; że nazwa idzie z pola, a nie z konta, sprawdza
 * osobny blok z kontem o innym imieniu.
 */
const DEFAULT_SALON_NAME = "Salon Anna";

/** Żądanie z domyślną nazwą salonu (o ile body jej nie podaje). */
function post(body: Record<string, unknown>) {
  return postRaw({ salonName: DEFAULT_SALON_NAME, ...body });
}

/** Żądanie dokładnie z podanym body (bez domyślnej nazwy salonu). */
function postRaw(body: unknown) {
  return POST(
    createMockRequest("http://localhost:3000/api/register-subscription", { method: "POST", body }) as never
  ).then(parseResponse);
}

beforeEach(() => {
  vi.clearAllMocks();
  tableRows = {};
  selectedTables.length = 0;
  opLog.length = 0;
  failInsert = null;
  lockFailure.next = null;
  slugState.taken = [];
  legalState.published = false;
  legalState.terms = null;
  legalState.dpa = null;
  mockRequireAuth.mockResolvedValue({ session: { user: USER_A }, user: USER_A });
  // Beta na zaproszenie: konto A jest na liście, poczta skonfigurowana, bez
  // przełącznika testowego (osobne testy bramki niżej).
  vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", USER_A.email);
  vi.stubEnv("BETA_ALLOW_UNVERIFIED_OWNER", undefined);
  emailState.configured = true;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/register-subscription — beta na zaproszenie", () => {
  const OTHER = { id: "user-x", name: "Xawery", email: "xawery@example.com", emailVerified: true };

  it("e-mail z sesji na liście → 200, salon i trial", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    const { status, body } = await post({ planSlug: "basic" });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockInsert).toHaveBeenCalledWith("salons");
  });

  it("e-mail spoza listy → 403 BETA_INVITE_ONLY z kontaktem, bez zapytań i bez zapisu", async () => {
    mockRequireAuth.mockResolvedValue({ session: { user: OTHER }, user: OTHER });
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(body.success).toBe(false);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
    expect(body.error).toBe(BETA_INVITE_ONLY_MESSAGE);
    expect(body.error).toContain(SUPPORT_CONTACT);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("e-mail z treści żądania nie otwiera bramki (liczy się konto z sesji)", async () => {
    mockRequireAuth.mockResolvedValue({ session: { user: OTHER }, user: OTHER });
    const { status } = await post({ planSlug: "basic", email: USER_A.email });
    expect(status).toBe(403);
    expect(opLog).toEqual([]);
  });

  it("wielkość liter i spacje w liście i w e-mailu konta → 200", async () => {
    vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", ` inny@example.com ,  ${USER_A.email.toUpperCase()}  `);
    mockRequireAuth.mockResolvedValue({
      session: { user: { ...USER_A, email: " Anna@Example.COM " } },
      user: { ...USER_A, email: " Anna@Example.COM " },
    });
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(200);
  });

  it.each([
    ["false", false],
    ["brak pola", undefined],
  ])("e-mail na liście, ale niepotwierdzony (emailVerified: %s) → 403, bez zapytań", async (_n, verified) => {
    const unverified = { ...USER_A, emailVerified: verified };
    mockRequireAuth.mockResolvedValue({ session: { user: unverified }, user: unverified });

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it.each([
    ["niepotwierdzony", false],
    ["potwierdzony", true],
  ])("adres na liście, poczta nieskonfigurowana, brak przełącznika, %s → 403, bez zapytań", async (_n, verified) => {
    emailState.configured = false;
    const user = { ...USER_A, emailVerified: verified };
    mockRequireAuth.mockResolvedValue({ session: { user }, user });
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("niepotwierdzony e-mail z listy + przełącznik BETA_ALLOW_UNVERIFIED_OWNER=1 poza hostingiem, bez poczty (E2E/dev) → 200", async () => {
    emailState.configured = false;
    vi.stubEnv("BETA_ALLOW_UNVERIFIED_OWNER", "1");
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("K_SERVICE", undefined);
    const unverified = { ...USER_A, emailVerified: false };
    mockRequireAuth.mockResolvedValue({ session: { user: unverified }, user: unverified });
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(200);
  });

  it.each([
    ["Cloud Run", "K_SERVICE", "myhelper"],
    ["Vercel", "VERCEL", "1"],
  ])("przełącznik na hostingu (%s) jest ignorowany → 403", async (_n, key, value) => {
    emailState.configured = false;
    vi.stubEnv("BETA_ALLOW_UNVERIFIED_OWNER", "1");
    vi.stubEnv(key, value);
    const unverified = { ...USER_A, emailVerified: false };
    mockRequireAuth.mockResolvedValue({ session: { user: unverified }, user: unverified });

    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(403);
    expect(opLog).toEqual([]);
  });

  it("przełącznik nie otwiera bramki dla e-maila spoza listy → 403", async () => {
    vi.stubEnv("BETA_ALLOW_UNVERIFIED_OWNER", "1");
    mockRequireAuth.mockResolvedValue({ session: { user: OTHER }, user: OTHER });
    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(403);
  });

  it.each([
    ["pusta", ""],
    ["nieustawiona", undefined],
  ])("lista %s → 403 dla każdego konta, bez zapytań", async (_n, value) => {
    vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", value);
    const { status, body } = await post({ planSlug: "basic" });
    expect(status).toBe(403);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
    expect(opLog).toEqual([]);
  });

  it("brak sesji → 401 przed bramką (nie 403)", async () => {
    mockRequireAuth.mockResolvedValue(
      NextResponse.json({ success: false, error: "Wymagane logowanie" }, { status: 401 })
    );
    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(401);
    expect(opLog).toEqual([]);
  });

  it("e-mail na liście, niepoprawne body → 400", async () => {
    const { status } = await post({ planSlug: 123 });
    expect(status).toBe(400);
    expect(opLog).toEqual([]);
  });

  it("e-mail spoza listy i niepoprawne body → 403 (bramka przed walidacją)", async () => {
    mockRequireAuth.mockResolvedValue({ session: { user: OTHER }, user: OTHER });
    const { status } = await post({ planSlug: 123 });
    expect(status).toBe(403);
  });

  it("odpowiedź 403 i log nie zawierają listy dozwolonych adresów", async () => {
    vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", "tajny-wpis@example.com");
    mockRequireAuth.mockResolvedValue({ session: { user: OTHER }, user: OTHER });
    const { logger } = await import("@/lib/logger");

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(JSON.stringify(body)).not.toContain("tajny-wpis");
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain("tajny-wpis");
    expect(logged).not.toContain(OTHER.email);
  });

  it.each([
    ["adres spoza listy", "list", { ...USER_A, email: "xawery@example.com" }, true],
    ["serwer bez poczty", "mail", USER_A, false],
    ["e-mail niepotwierdzony", "verified", { ...USER_A, emailVerified: false }, true],
  ])("log odmowy: %s → reason %s, tylko userId i powód", async (_n, reason, account, mail) => {
    emailState.configured = mail;
    mockRequireAuth.mockResolvedValue({ session: { user: account }, user: account });
    const { logger } = await import("@/lib/logger");

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining("Beta gate denied"), {
      userId: account.id,
      reason,
    });
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(account.email);
  });
});

describe("POST /api/register-subscription — konto tylko z sesji", () => {
  it("(a) konto A z e-mailem B w body nie dotyka salonu ani subskrypcji B", async () => {
    // Baza: konto B ma salon z aktywną subskrypcją Basic.
    tableRows = {
      subscriptionPlans: [PLAN_BASIC],
      user: [{ id: "user-b", email: EMAIL_B, name: "Bartek" }],
      salons: [],
      salonSubscriptions: [],
    };
    // Na main trasa po koncie B znajduje salon B i jego subskrypcję:
    const salonB = { id: SALON_B, ownerId: "user-b" };
    const subB = { id: crypto.randomUUID(), salonId: SALON_B, status: "active" };
    tableRows.salons = [salonB];
    tableRows.salonSubscriptions = [subB];
    // Mock nie filtruje po where, więc o tym, CZYJ salon trasa czyta,
    // rozstrzygają wywołania eq: musi szukać po koncie z sesji (A).

    await post({ planSlug: "basic", email: EMAIL_B });

    expect(selectedTables).not.toContain("user");
    expect(mockEq).not.toHaveBeenCalledWith("user.email", EMAIL_B);
    expect(mockEq).toHaveBeenCalledWith("salons.ownerId", USER_A.id);
    expect(mockEq).not.toHaveBeenCalledWith("salons.ownerId", "user-b");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("(b) konto A z istniejącą subskrypcją: trasa jej nie zmienia — 409, bez zapisu", async () => {
    tableRows = {
      subscriptionPlans: [PLAN_BASIC],
      user: [{ id: USER_A.id, email: USER_A.email, name: USER_A.name }],
      salons: [{ id: SALON_A, ownerId: USER_A.id }],
      salonSubscriptions: [{ id: crypto.randomUUID(), salonId: SALON_A, status: "active", planId: "basic" }],
    };

    const { status, body } = await post({ planSlug: "basic", email: USER_A.email });

    expect(status).toBe(409);
    expect(body.success).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("(c) odpowiedź nie zdradza, czy konto o e-mailu z body istnieje", async () => {
    // A bez salonu. Main: e-mail nieistniejący => 404 "User not found",
    // e-mail istniejący => 200 — różnica zdradza istnienie konta.
    tableRows = { subscriptionPlans: [PLAN_BASIC], user: [], salons: [], salonSubscriptions: [] };
    const r1 = await post({ planSlug: "basic", email: "nie-istnieje@example.com" });

    tableRows = {
      subscriptionPlans: [PLAN_BASIC],
      user: [{ id: "user-b", email: EMAIL_B, name: "Bartek" }],
      salons: [],
      salonSubscriptions: [],
    };
    const r2 = await post({ planSlug: "basic", email: EMAIL_B });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(r1.status);
    expect(JSON.stringify(r1.body)).not.toContain("User not found");
    expect(selectedTables).not.toContain("user");
  });

  it("konto bez salonu: tworzy salon dla konta z sesji i subskrypcję trialing", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], user: [{ id: USER_A.id, email: USER_A.email, name: USER_A.name }] };

    const { status, body } = await post({ planSlug: "basic", email: USER_A.email });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockInsert).toHaveBeenNthCalledWith(1, "salons");
    expect(mockInsertValues).toHaveBeenNthCalledWith(1, expect.objectContaining({ ownerId: USER_A.id }));
    // E-mail konta (adres logowania) nie trafia do publicznego e-maila salonu.
    const salonValues = mockInsertValues.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(salonValues).not.toHaveProperty("email");
    expect(JSON.stringify(salonValues)).not.toContain(USER_A.email);
    // 2. wstawienie: adres bieżący w rejestrze adresów; 3.: subskrypcja.
    expect(mockInsertValues).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ salonId: SALON_A, planId: PLAN_BASIC.id, status: "trialing" })
    );
  });

  it("body bez e-maila jest poprawne (e-mail nie jest już częścią kontraktu)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(200);
  });

  it('plan spoza PLANS_ON_SALE ("gold") => 400 z walidacji, bez zapytań i bez zapisu', async () => {
    const { status } = await post({ planSlug: "gold" });
    expect(status).toBe(400);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('planSlug "pro" (stara karta przeglądarki) => 200, okres próbny na planie SOLD_PLAN_SLUG (Basic), nie Pro', async () => {
    // Plan okresu próbnego ustawia serwer (spec kreatora 1.1, B1): `planSlug`
    // z treści jest ignorowany, więc żądanie z "pro" nie może dostać Pro.
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({ planSlug: "pro" });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({ planSlug: SOLD_PLAN_SLUG });
    expect(mockEq).toHaveBeenCalledWith("subscriptionPlans.slug", SOLD_PLAN_SLUG);
    expect(mockEq).not.toHaveBeenCalledWith("subscriptionPlans.slug", "pro");
    expect(mockInsertValues).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ salonId: SALON_A, planId: PLAN_BASIC.id, status: "trialing" })
    );
  });

  it("brak planSlug => 200, okres próbny na planie SOLD_PLAN_SLUG", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({});

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ planSlug: SOLD_PLAN_SLUG });
    expect(mockEq).toHaveBeenCalledWith("subscriptionPlans.slug", SOLD_PLAN_SLUG);
  });

  it('planSlug "Pro" (wielkość liter) => 400 z walidacji, bez zapytań i bez zapisu', async () => {
    tableRows = { subscriptionPlans: [PLAN_PRO] };

    const { status } = await post({ planSlug: "Pro" });

    expect(status).toBe(400);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("brak sesji => 401", async () => {
    mockRequireAuth.mockResolvedValue(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
    const { status } = await post({ planSlug: "basic" });
    expect(status).toBe(401);
  });
});

describe("POST /api/register-subscription — T3b: jedna transakcja, blokada salonu, indeksy unikalne", () => {
  it("salon i trial w JEDNEJ transakcji; blokada salonu przed odczytem jego wierszy", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(opLog).toEqual([
      "select:subscriptionPlans",
      // Wolny adres `/s/<slug>` z wyjścia systemowego PRZED otwarciem transakcji:
      // wyjście bierze własne połączenie z puli, transakcja nie trzyma dwóch naraz.
      "pick:slug:salon-anna",
      "tx:start",
      "lock_timeout",
      "select:salons",
      "insert:salons",
      // Adres bieżący w rejestrze adresów (klucz główny slug), ta sama transakcja.
      "insert:salonSlugHistory",
      `lock:salon:${SALON_A}`,
      "select:salonSubscriptions",
      "insert:salonSubscriptions",
      // Zdarzenie pomiaru `salon_created` w tej samej transakcji (spec kreatora 7.3).
      "insert:onboardingEvents",
      "commit",
    ]);
    expect(dbOutsideTx.insert).not.toHaveBeenCalled();
  });

  it("istniejący salon bez subskrypcji (np. z POST /api/salons): blokada jego id, trial, bez drugiego salonu", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockInsert).not.toHaveBeenCalledWith("salons");
    expect(opLog).toContain(`lock:salon:${SALON_B}`);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ salonId: SALON_B, status: "trialing" }));
  });

  it("błąd zapisu subskrypcji → rollback całej transakcji (salon nie zostaje bez wiersza), 500", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    failInsert = { table: "salonSubscriptions", error: Object.assign(new Error("boom"), { code: "XX000" }) };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(500);
    expect(opLog).toContain("insert:salons");
    expect(opLog.at(-1)).toBe("rollback");
    expect(dbOutsideTx.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["salons_owner_id_uq (równoległe utworzenie salonu)", "salons"],
    ["salon_subscriptions_salon_current_uq (równoległy trial)", "salonSubscriptions"],
  ])("23505 z %s → 409, rollback", async (_name, table) => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    failInsert = { table, error: Object.assign(new Error("db"), { cause: { code: "23505" } }) };

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(409);
    expect(body.success).toBe(false);
    expect(opLog.at(-1)).toBe("rollback");
  });

  it.each(["40P01", "55P03"])("%s przy blokadzie salonu → 503 LOCK_BUSY, rollback", async (code) => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_A, ownerId: USER_A.id }] };
    lockFailure.next = { code };

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(mockInsert).not.toHaveBeenCalled();
    expect(opLog.at(-1)).toBe("rollback");
  });

  it("tylko aktywny plan: zapytanie filtruje isActive = true; plan SOLD_PLAN_SLUG wycofany (brak w wyniku) → 404 bez transakcji", async () => {
    tableRows = { subscriptionPlans: [] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(404);
    expect(mockEq).toHaveBeenCalledWith("subscriptionPlans.slug", SOLD_PLAN_SLUG);
    expect(mockEq).toHaveBeenCalledWith("subscriptionPlans.isActive", true);
    expect(opLog).not.toContain("tx:start");
  });

  it("400 przy niepoprawnym body, bez zapytań", async () => {
    const { status } = await post({ planSlug: 123 });
    expect(status).toBe(400);
    expect(opLog).toEqual([]);
  });
});

describe("POST /api/register-subscription — krótki adres salonu /s/<slug>", () => {
  it("nowy salon dostaje slug z nazwy salonu (polskie znaki → ASCII); wolny adres z wyjścia systemowego", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic", salonName: "Pracownia Żaneta Łęcka" });

    expect(status).toBe(200);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledTimes(1);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledWith("pracownia-zaneta-lecka");
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Pracownia Żaneta Łęcka", slug: "pracownia-zaneta-lecka" })
    );
  });

  it("trasa nie czyta zajętych adresów sama: jedyny odczyt salons to salon konta", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    await post({ planSlug: "basic" });

    expect(opLog.filter((op) => op === "select:salons")).toHaveLength(1);
    expect(mockEq).not.toHaveBeenCalledWith("salons.slug", expect.anything());
  });

  it("adres zajęty → slug wybrany przez wyjście systemowe (-2 zajęte → -3)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    slugState.taken = ["salon-anna", "salon-anna-2"];

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ slug: "salon-anna-3" }));
  });

  it("istniejący salon konta: adres wybrany przed transakcją zostaje niewykorzystany, slug bez zmian", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).not.toHaveBeenCalledWith(expect.objectContaining({ slug: expect.anything() }));
    expect(mockUpdateSet).not.toHaveBeenCalled();
  });

  it("wybór adresu przed otwarciem transakcji (bez drugiego połączenia z puli w otwartej transakcji)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(opLog.indexOf("pick:slug:salon-anna")).toBeGreaterThanOrEqual(0);
    expect(opLog.indexOf("pick:slug:salon-anna")).toBeLessThan(opLog.indexOf("tx:start"));
    expect(opLog.filter((op) => op === "tx:start")).toHaveLength(1);
  });

  it("błąd wyjścia systemowego przy wyborze adresu → 500, transakcja nieotwarta, bez zapisu salonu", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    mockPickFreeSalonSlug.mockRejectedValueOnce(new Error("db down"));

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(500);
    expect(opLog).not.toContain("tx:start");
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("równoległa rejestracja zajęła adres (23505 na salons_slug_uq) → cała transakcja od nowa, 200", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    failInsert = {
      table: "salons",
      error: Object.assign(new Error("db"), { cause: { code: "23505", constraint_name: "salons_slug_uq" } }),
    };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    // Każda próba: najpierw wybór adresu od nowa (stan zajętości po równoległym
    // zapisie) poza transakcją, potem jedna nowa transakcja.
    expect(mockPickFreeSalonSlug).toHaveBeenCalledTimes(2);
    expect(opLog.filter((op) => op === "pick:slug:salon-anna" || op === "tx:start" || op === "rollback" || op === "commit"))
      .toEqual(["pick:slug:salon-anna", "tx:start", "rollback", "pick:slug:salon-anna", "tx:start", "commit"]);
  });

  it("nowy salon zapisuje adres bieżący w rejestrze adresów (slug, salonId, bez retiredAt)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockInsert).toHaveBeenCalledWith("salonSlugHistory");
    expect(mockInsertValues).toHaveBeenCalledWith({ slug: "salon-anna", salonId: SALON_A });
  });

  it("istniejący salon konta: bez zapisu w rejestrze adresów", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    await post({ planSlug: "basic" });

    expect(mockInsert).not.toHaveBeenCalledWith("salonSlugHistory");
  });

  it("adres porzucony równolegle przez inny salon (23505 na salon_slug_history_pkey) → transakcja od nowa, 200", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    failInsert = {
      table: "salonSlugHistory",
      error: Object.assign(new Error("db"), { cause: { code: "23505", constraint_name: "salon_slug_history_pkey" } }),
    };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledTimes(2);
    expect(opLog.filter((op) => op === "pick:slug:salon-anna" || op === "tx:start" || op === "rollback" || op === "commit"))
      .toEqual(["pick:slug:salon-anna", "tx:start", "rollback", "pick:slug:salon-anna", "tx:start", "commit"]);
  });

  it("konflikt adresu w każdej próbie → 503 LOCK_BUSY (nie 409 „salon ma subskrypcję”)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    const slugConflict = Object.assign(new Error("db"), { code: "23505", constraint_name: "salons_slug_uq" });
    // failInsert działa raz — każda kolejna próba dostaje go od nowa.
    mockInsert.mockImplementation((table: string) => {
      if (table === "salons") failInsert = { table: "salons", error: slugConflict };
    });
    failInsert = { table: "salons", error: slugConflict };

    let result: Awaited<ReturnType<typeof post>>;
    try {
      result = await post({ planSlug: "basic" });
    } finally {
      // clearAllMocks w beforeEach nie zdejmuje implementacji — tu zdejmujemy ją sami.
      mockInsert.mockReset();
      failInsert = null;
    }
    const { status, body } = result;

    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(opLog.filter((op) => op === "tx:start")).toHaveLength(3);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledTimes(3);
    // Limit 3 prób: każda z wyborem adresu przed własną transakcją.
    expect(opLog.filter((op) => op.startsWith("pick:slug:") || op === "tx:start")).toEqual([
      "pick:slug:salon-anna",
      "tx:start",
      "pick:slug:salon-anna",
      "tx:start",
      "pick:slug:salon-anna",
      "tx:start",
    ]);
    expect(opLog.at(-1)).toBe("rollback");
  });
});

describe("POST /api/register-subscription — akceptacja regulaminu i DPA", () => {
  const TERMS_V = "2026-12-01";
  const DPA_V = "2026-12-02";
  const ACCEPTED = { termsVersion: TERMS_V, dpaVersion: DPA_V, acceptanceSource: "registration" };

  function publish() {
    legalState.published = true;
    legalState.terms = TERMS_V;
    legalState.dpa = DPA_V;
  }

  it("dokumenty nieopublikowane: rejestracja bez akceptacji przechodzi, bez wpisów legal_acceptances", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic" });

    expect(status).toBe(200);
    expect(mockInsert).not.toHaveBeenCalledWith("legalAcceptances");
  });

  it("dokumenty nieopublikowane: przysłane wersje są ignorowane (nie ma czego akceptować)", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED });

    expect(status).toBe(200);
    expect(mockInsert).not.toHaveBeenCalledWith("legalAcceptances");
  });

  it("(b) opublikowane, bez obu wersji → 400 LEGAL_ACCEPTANCE_REQUIRED, bez zapytań i bez salonu", async () => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({ planSlug: "basic" });

    expect(status).toBe(400);
    expect(body.code).toBe("LEGAL_ACCEPTANCE_REQUIRED");
    expect(Object.keys(body.details as object)).toEqual(expect.arrayContaining(["termsVersion", "dpaVersion"]));
    expect(body.requiredVersions).toEqual({ terms: TERMS_V, dpa: DPA_V });
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it.each([
    ["tylko regulamin", { termsVersion: TERMS_V, acceptanceSource: "registration" }],
    ["tylko DPA", { dpaVersion: DPA_V, acceptanceSource: "registration" }],
    ["nieaktualna wersja regulaminu", { ...ACCEPTED, termsVersion: "2026-01-01" }],
    ["nieaktualna wersja DPA", { ...ACCEPTED, dpaVersion: "2026-01-01" }],
    ["bez źródła akceptacji", { termsVersion: TERMS_V, dpaVersion: DPA_V }],
  ])("(b) opublikowane, %s → 400, bez salonu", async (_n, fields) => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status, body } = await post({ planSlug: "basic", ...fields });

    expect(status).toBe(400);
    expect(body.code).toBe("LEGAL_ACCEPTANCE_REQUIRED");
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it.each([
    ["źródło spoza formularza (email_pilot)", { ...ACCEPTED, acceptanceSource: "email_pilot" }],
    ["źródło zakupu planu (checkout)", { ...ACCEPTED, acceptanceSource: "checkout" }],
    ["wersja nie jest napisem", { ...ACCEPTED, termsVersion: 20261201 }],
    ["wersja dłuższa niż 64 znaki", { ...ACCEPTED, dpaVersion: "x".repeat(65) }],
  ])("%s → 400 z walidacji, bez zapytań", async (_n, fields) => {
    publish();
    const { status } = await post({ planSlug: "basic", ...fields });
    expect(status).toBe(400);
    expect(opLog).toEqual([]);
  });

  it("(c) opublikowane, obie bieżące wersje → dwa wpisy w tej samej transakcji co salon i trial", async () => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED, acceptanceSource: "create_salon" });

    expect(status).toBe(200);
    expect(opLog).toEqual([
      "select:subscriptionPlans",
      "pick:slug:salon-anna",
      "tx:start",
      "lock_timeout",
      "select:salons",
      "insert:salons",
      "insert:salonSlugHistory",
      `lock:salon:${SALON_A}`,
      "select:salonSubscriptions",
      "insert:salonSubscriptions",
      "insert:legalAcceptances",
      "insert:onboardingEvents",
      "commit",
    ]);
    expect(mockInsertValues).toHaveBeenCalledWith([
      { salonId: SALON_A, userId: USER_A.id, document: "terms", version: TERMS_V, source: "create_salon" },
      { salonId: SALON_A, userId: USER_A.id, document: "dpa", version: DPA_V, source: "create_salon" },
    ]);
    expect(dbOutsideTx.insert).not.toHaveBeenCalled();
  });

  it("(c) każdy dokument akceptowany raz: jedno wstawienie legal_acceptances, po jednym wierszu regulaminu i DPA", async () => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC] };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED, acceptanceSource: "create_salon" });

    expect(status).toBe(200);
    const acceptanceInserts = mockInsert.mock.calls.filter(([table]) => table === "legalAcceptances");
    expect(acceptanceInserts).toHaveLength(1);
    const rows = mockInsertValues.mock.calls
      .map(([values]) => values)
      .filter((values): values is { document: string }[] =>
        Array.isArray(values) && values.every((v) => typeof v === "object" && v !== null && "document" in v)
      )
      .flat();
    expect(rows.map((row) => row.document).sort()).toEqual(["dpa", "terms"]);
  });

  it("(c) opublikowane, istniejący salon bez subskrypcji → trial i dwa wpisy z id istniejącego salonu, bez drugiego salonu", async () => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED, acceptanceSource: "create_salon" });

    expect(status).toBe(200);
    expect(opLog).toEqual([
      "select:subscriptionPlans",
      // Adres wybierany przed transakcją, zanim wiadomo, czy konto ma salon;
      // dla istniejącego salonu zostaje niewykorzystany.
      "pick:slug:salon-anna",
      "tx:start",
      "lock_timeout",
      "select:salons",
      `lock:salon:${SALON_B}`,
      "select:salonSubscriptions",
      "insert:salonSubscriptions",
      "insert:legalAcceptances",
      "commit",
    ]);
    expect(mockInsert).not.toHaveBeenCalledWith("salons");
    expect(mockInsertValues).toHaveBeenCalledWith([
      { salonId: SALON_B, userId: USER_A.id, document: "terms", version: TERMS_V, source: "create_salon" },
      { salonId: SALON_B, userId: USER_A.id, document: "dpa", version: DPA_V, source: "create_salon" },
    ]);
    expect(dbOutsideTx.insert).not.toHaveBeenCalled();
  });

  it("(c) błąd zapisu akceptacji → rollback salonu i triala, 500", async () => {
    publish();
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
    failInsert = { table: "legalAcceptances", error: Object.assign(new Error("boom"), { code: "XX000" }) };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED });

    expect(status).toBe(500);
    expect(opLog).toContain("insert:salons");
    expect(opLog.at(-1)).toBe("rollback");
  });

  it("opublikowane, salon ma już subskrypcję → 409 bez wpisów akceptacji", async () => {
    publish();
    tableRows = {
      subscriptionPlans: [PLAN_BASIC],
      salons: [{ id: SALON_A, ownerId: USER_A.id }],
      salonSubscriptions: [{ id: crypto.randomUUID(), salonId: SALON_A, status: "active" }],
    };

    const { status } = await post({ planSlug: "basic", ...ACCEPTED });

    expect(status).toBe(409);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("flaga włączona, DPA bez wersji (błąd konfiguracji) → 500, bez zapytań i bez salonu", async () => {
    legalState.published = true;
    legalState.terms = TERMS_V;
    legalState.dpa = null;

    const { status } = await post({ planSlug: "basic", ...ACCEPTED });

    expect(status).toBe(500);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/register-subscription — nazwa salonu z pola, nie z konta", () => {
  // Konto z imieniem i nazwiskiem, które nie może trafić na publiczną wizytówkę.
  const OWNER = { ...USER_A, name: "Joanna Prywatna" };

  beforeEach(() => {
    mockRequireAuth.mockResolvedValue({ session: { user: OWNER }, user: OWNER });
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
  });

  /** Wszystkie wartości zapisane w insert (salon, rejestr adresów, subskrypcja). */
  function insertedText(): string {
    return JSON.stringify(mockInsertValues.mock.calls);
  }

  it("nazwa i adres salonu z pola salonName; imię i nazwisko konta nigdzie w zapisie ani w adresie", async () => {
    const { status, body } = await postRaw({ planSlug: "basic", salonName: "Studio Urody Ola" });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockPickFreeSalonSlug).toHaveBeenCalledWith("studio-urody-ola");
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Studio Urody Ola", slug: "studio-urody-ola", ownerId: OWNER.id })
    );
    expect(mockInsertValues).toHaveBeenCalledWith({ slug: "studio-urody-ola", salonId: SALON_A });
    expect(insertedText()).not.toMatch(/Joanna|Prywatna|joanna|prywatna/);
    expect(mockPickFreeSalonSlug.mock.calls.flat().join(" ")).not.toMatch(/joanna|prywatna/);
  });

  it("nazwa przycięta ze spacji na brzegach przed zapisem i przed adresem", async () => {
    const { status } = await postRaw({ planSlug: "basic", salonName: "   Studio Urody Ola  " });

    expect(status).toBe(200);
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Studio Urody Ola", slug: "studio-urody-ola" })
    );
  });

  it("e-mail w body nie zmienia nazwy ani adresu salonu", async () => {
    const { status } = await postRaw({ planSlug: "basic", salonName: "Studio Urody Ola", email: EMAIL_B });

    expect(status).toBe(200);
    expect(insertedText()).not.toContain(EMAIL_B);
    expect(insertedText()).not.toContain(OWNER.email);
  });

  it.each([
    ["dokładnie 2 znaki", "Ab", "ab"],
    ["dokładnie 80 znaków", "S".repeat(80), "sss"],
  ])("granica długości: %s → 200", async (_label, salonName, slug) => {
    const { status } = await postRaw({ planSlug: "basic", salonName });

    expect(status).toBe(200);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ name: salonName }));
    // Adres bierze slugFromSalonName (z własnym limitem długości i przedrostkiem
    // dla za krótkich), więc sprawdzamy tylko, że wyszedł z nazwy salonu.
    expect(String(mockPickFreeSalonSlug.mock.calls[0]?.[0])).toContain(slug);
  });

  it.each([
    ["brak pola", undefined],
    ["pusty napis", ""],
    ["same spacje", "     "],
    ["jeden znak po przycięciu", "  A  "],
    ["81 znaków", "S".repeat(81)],
    ["liczba zamiast napisu", 123],
    ["null", null],
  ])("zła nazwa (%s) → 400 z polskim komunikatem, bez zapytań do bazy", async (_label, salonName) => {
    const body = salonName === undefined ? { planSlug: "basic" } : { planSlug: "basic", salonName };

    const { status, body: res } = await postRaw(body);

    expect(status).toBe(400);
    expect(res.success).toBe(false);
    expect(res.error).toBe("Podaj nazwę salonu (od 2 do 80 znaków)");
    expect(res.details).toMatchObject({ salonName: "Podaj nazwę salonu (od 2 do 80 znaków)" });
    expect(opLog).toEqual([]);
    expect(mockPickFreeSalonSlug).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("zła nazwa przy złym planie: 400 z komunikatem nazwy (pole widoczne dla właściciela)", async () => {
    const { status, body } = await postRaw({ planSlug: "gold", salonName: "" });

    expect(status).toBe(400);
    expect(body.error).toBe("Podaj nazwę salonu (od 2 do 80 znaków)");
    expect(body.details).toHaveProperty("planSlug");
  });

  it("zły plan przy poprawnej nazwie: 400 z ogólnym komunikatem walidacji, jak wcześniej", async () => {
    const { status, body } = await postRaw({ planSlug: "gold", salonName: "Studio Urody Ola" });

    expect(status).toBe(400);
    expect(body.error).toBe("Validation failed");
    expect(body.details).not.toHaveProperty("salonName");
  });

  it("bramka bety przed walidacją nazwy: konto spoza listy bez nazwy → 403, nie 400", async () => {
    // Na liście tylko inne konto (B), więc konto z sesji jest poza listą.
    vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", EMAIL_B);

    const { status, body } = await postRaw({ planSlug: "basic" });

    expect(status).toBe(403);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
  });

  it("brak sesji → 401, bez walidacji nazwy i bez bazy", async () => {
    mockRequireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const { status } = await postRaw({ planSlug: "basic" });

    expect(status).toBe(401);
    expect(opLog).toEqual([]);
  });
});

describe("POST /api/register-subscription — telefon, adres i branża w tym samym INSERT salons (kreator, C2)", () => {
  /** Wartości pierwszego wstawienia (INSERT salons). */
  const salonInsert = () => mockInsertValues.mock.calls[0]?.[0] as Record<string, unknown>;

  beforeEach(() => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
  });

  it("200 — telefon, adres i branża w tym samym wierszu salonu, w jednej transakcji z okresem próbnym", async () => {
    const { status } = await post({ phone: "600 100 200", address: "ul. Kwiatowa 1, Szczecin", industryType: "nails" });

    expect(status).toBe(200);
    expect(mockInsert).toHaveBeenNthCalledWith(1, "salons");
    expect(salonInsert()).toMatchObject({
      name: DEFAULT_SALON_NAME,
      ownerId: USER_A.id,
      phone: "600 100 200",
      address: "ul. Kwiatowa 1, Szczecin",
      industryType: "nails",
    });
    // Bez UPDATE po założeniu: brak stanu pośredniego „salon jest, telefonu nie ma”.
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(opLog.filter((op) => op === "tx:start")).toHaveLength(1);
    expect(opLog.at(-1)).toBe("commit");
  });

  it.each(["nails", "hair_salon", "beauty_salon", "barbershop"])("200 — branża z kafelka %s", async (industryType) => {
    const { status } = await post({ phone: "600100200", industryType });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ industryType });
  });

  it("200 — „Inne” (industryType null) → industryType = null", async () => {
    const { status } = await post({ phone: "600100200", industryType: null });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ industryType: null });
  });

  it("200 — „Nie mam lokalu” (address null) i pola pominięte → null w wierszu", async () => {
    const { status } = await post({ phone: "600100200", address: null });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ address: null, industryType: null });
  });

  it("200 — spacje na brzegach przycięte; adres z samych spacji → null", async () => {
    const { status } = await post({ phone: "  +48 600 100 200  ", address: "    " });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ phone: "+48 600 100 200", address: null });
  });

  it("200 — miasto po normalizacji w tym samym wierszu salonu (także bez lokalu)", async () => {
    const { status } = await post({ phone: "600100200", address: null, city: "  bielsko - Biała " });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ address: null, city: "Bielsko-Biała" });
  });

  it("200 — miasto pominięte → city null", async () => {
    const first = await post({ phone: "600100200" });
    expect(first.status).toBe(200);
    expect(salonInsert()).toMatchObject({ city: null });
  });

  it("200 — miasto z samych spacji → city null", async () => {
    const { status } = await post({ phone: "600100200", city: "    " });
    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ city: null });
  });

  it("200 — telefon dokładnie 20 znaków i adres dokładnie 200 znaków", async () => {
    const phone = "+48   600  100   200";
    expect(phone).toHaveLength(20);
    const address = "A".repeat(200);

    const { status } = await post({ phone, address });

    expect(status).toBe(200);
    expect(salonInsert()).toMatchObject({ phone, address });
  });

  it.each([
    ["branża spoza listy", { industryType: "kebab" }, "industryType"],
    ["branża w złej wielkości liter", { industryType: "Nails" }, "industryType"],
    ["telefon dłuższy niż 20 znaków", { phone: "6".repeat(21) }, "phone"],
    ["telefon w złym formacie", { phone: "12345" }, "phone"],
    ["telefon jako liczba", { phone: 600100200 }, "phone"],
    ["adres dłuższy niż 200 znaków", { address: "A".repeat(201) }, "address"],
    ["miasto za krótkie", { city: "X" }, "city"],
    ["miasto ze znakiem spoza listy", { city: "Szczecin!" }, "city"],
  ])("400 — %s, bez zapytań do bazy i bez zapisu", async (_label, fields, field) => {
    const { status, body } = await post({ phone: "600100200", ...fields });

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.details).toHaveProperty(field);
    expect(opLog).toEqual([]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("409 — drugie założenie (druga karta): pola z drugiej karty nie nadpisują salonu", async () => {
    tableRows = {
      subscriptionPlans: [PLAN_BASIC],
      salons: [{ id: SALON_A, ownerId: USER_A.id }],
      salonSubscriptions: [{ id: "sub-existing" }],
    };

    const { status, body } = await post({ phone: "700800900", address: "ul. Inna 5", industryType: "barbershop" });

    expect(status).toBe(409);
    expect(body.success).toBe(false);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("istniejący salon bez subskrypcji: okres próbny powstaje, ale pola z żądania nie zmieniają salonu", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    const { status } = await post({ phone: "700800900", address: "ul. Inna 5", industryType: "barbershop" });

    expect(status).toBe(200);
    expect(mockInsert).not.toHaveBeenCalledWith("salons");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("503 LOCK_BUSY — blokada salonu zajęta, nic nie zapisane", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_A, ownerId: USER_A.id }] };
    lockFailure.next = { code: "55P03" };

    const { status, body } = await post({ phone: "600100200", industryType: "nails" });

    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(opLog.at(-1)).toBe("rollback");
  });

  it("500 — błąd bazy przy zapisie salonu z nowymi polami: rollback, bez szczegółów błędu w odpowiedzi", async () => {
    failInsert = { table: "salons", error: Object.assign(new Error("db down"), { code: "XX000" }) };

    const { status, body } = await post({ phone: "600100200", industryType: "nails" });

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to create subscription" });
    expect(opLog.at(-1)).toBe("rollback");
  });

  it("403 BETA_INVITE_ONLY — konto spoza listy z poprawnymi polami, bez zapytań", async () => {
    vi.stubEnv("BETA_ALLOWED_OWNER_EMAILS", EMAIL_B);

    const { status, body } = await post({ phone: "600100200", industryType: "nails" });

    expect(status).toBe(403);
    expect(body.code).toBe(BETA_INVITE_ONLY_CODE);
    expect(opLog).toEqual([]);
  });

  it("401 — brak sesji, bez walidacji pól i bez bazy", async () => {
    mockRequireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const { status } = await post({ phone: "6".repeat(30) });

    expect(status).toBe(401);
    expect(opLog).toEqual([]);
  });
});

describe("POST /api/register-subscription — źródło rejestracji, zgoda marketingowa, salon_created (spec kreatora 7.1–7.3)", () => {
  const CONSENT_V1 = "wlasciciel.marketing.v1";

  beforeEach(() => {
    tableRows = { subscriptionPlans: [PLAN_BASIC] };
  });

  /** Wartości zapisane do tabeli (kolejność wstawień z `mockInsert`). */
  function valuesFor(table: string): unknown[] {
    const tables = mockInsert.mock.calls.map((call) => call[0]);
    return tables.flatMap((name, i) => (name === table ? [mockInsertValues.mock.calls[i]?.[0]] : []));
  }

  it("parametry źródła → wiersz salon_signup_sources w transakcji; salon_created z rodzajem źródła, bez wartości", async () => {
    const { status } = await post({
      source: { ref: "partner-anna", utm_source: "facebook", utm_campaign: "zima_2026" },
    });

    expect(status).toBe(200);
    expect(valuesFor("salonSignupSources")).toEqual([
      {
        salonId: SALON_A,
        ref: "partner-anna",
        utmSource: "facebook",
        utmMedium: null,
        utmCampaign: "zima_2026",
        code: null,
        codeEnteredManually: false,
      },
    ]);
    expect(valuesFor("onboardingEvents")).toEqual([
      { salonId: SALON_A, name: "salon_created", props: { has_source: true, source_kind: "ref" } },
    ]);
    const inTx = opLog.slice(opLog.indexOf("tx:start"), opLog.indexOf("commit"));
    expect(inTx).toContain("insert:salonSignupSources");
    expect(inTx).toContain("insert:onboardingEvents");
    expect(dbOutsideTx.insert).not.toHaveBeenCalled();
  });

  it("kod wpisany ręcznie → code + codeEnteredManually; rodzaj „code” wygrywa z ref", async () => {
    const { status } = await post({ source: { ref: "partner-anna", code: "KOD-ANI.1", codeEnteredManually: true } });

    expect(status).toBe(200);
    expect(valuesFor("salonSignupSources")[0]).toMatchObject({ code: "KOD-ANI.1", codeEnteredManually: true });
    expect(valuesFor("onboardingEvents")[0]).toMatchObject({ props: { has_source: true, source_kind: "code" } });
  });

  it.each([
    ["wartość spoza wzoru", { ref: "<script>" }],
    ["polskie znaki", { code: "żółw" }],
    ["za długa", { utm_source: "x".repeat(65) }],
    ["nie obiekt", "ref=abc"],
    ["liczba zamiast napisu", { ref: 123 }],
  ])("śmieci w source (%s) → 200, salon jest, wiersza źródła nie ma", async (_n, source) => {
    const { status, body } = await post({ source });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockInsert).toHaveBeenCalledWith("salons");
    expect(valuesFor("salonSignupSources")).toEqual([]);
    expect(valuesFor("onboardingEvents")).toEqual([
      { salonId: SALON_A, name: "salon_created", props: { has_source: false, source_kind: "brak" } },
    ]);
  });

  it("brak source → bez wiersza źródła, salon_created z „brak”", async () => {
    const { status } = await post({});

    expect(status).toBe(200);
    expect(valuesFor("salonSignupSources")).toEqual([]);
    expect(valuesFor("onboardingEvents")[0]).toMatchObject({ props: { has_source: false, source_kind: "brak" } });
  });

  it("salon już istniał (trial dla salonu z POST /api/salons) → ani źródła, ani salon_created", async () => {
    tableRows = { subscriptionPlans: [PLAN_BASIC], salons: [{ id: SALON_B, ownerId: USER_A.id }] };

    const { status } = await post({ source: { ref: "partner-anna" } });

    expect(status).toBe(200);
    expect(valuesFor("salonSignupSources")).toEqual([]);
    expect(valuesFor("onboardingEvents")).toEqual([]);
  });

  it("flaga OWNER_MARKETING_CONSENT=on i zaznaczone pole → zgoda z wersją treści w transakcji, bez IP", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");

    const { status } = await post({ marketingConsent: true, marketingConsentVersion: CONSENT_V1 });

    expect(status).toBe(200);
    expect(valuesFor("ownerMarketingConsents")).toEqual([
      { salonId: SALON_A, userId: USER_A.id, consentTextVersion: CONSENT_V1, source: "create_salon" },
    ]);
    const inTx = opLog.slice(opLog.indexOf("tx:start"), opLog.indexOf("commit"));
    expect(inTx).toContain("insert:ownerMarketingConsents");
  });

  it("flaga włączona, pole niezaznaczone (false albo brak) → bez zgody, salon zakłada się tak samo", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");

    const unchecked = await post({ marketingConsent: false, marketingConsentVersion: CONSENT_V1 });
    expect(unchecked.status).toBe(200);
    const missing = await post({});
    expect(missing.status).toBe(200);
    expect(valuesFor("ownerMarketingConsents")).toEqual([]);
  });

  it.each([
    ["nieustawiona", undefined],
    ["„On”", "On"],
    ["„true”", "true"],
  ])("flaga %s → marketingConsent z żądania ignorowane (bez zapisu)", async (_n, value) => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", value);

    const { status } = await post({ marketingConsent: true, marketingConsentVersion: CONSENT_V1 });

    expect(status).toBe(200);
    expect(valuesFor("ownerMarketingConsents")).toEqual([]);
  });

  it("nieznana wersja treści → bez zapisu zgody (nie 400), salon założony", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");

    const { status } = await post({ marketingConsent: true, marketingConsentVersion: "wlasciciel.marketing.v999" });

    expect(status).toBe(200);
    expect(valuesFor("ownerMarketingConsents")).toEqual([]);
    expect(mockInsert).toHaveBeenCalledWith("salons");
  });

  it.each([
    ["marketingConsent nie jest boolem", { marketingConsent: "tak" }],
    ["wersja dłuższa niż 64 znaki", { marketingConsent: true, marketingConsentVersion: "v".repeat(65) }],
  ])("%s → 400 z walidacji, bez zapytań", async (_n, fields) => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");
    const { status } = await post(fields);
    expect(status).toBe(400);
    expect(opLog).toEqual([]);
  });

  it("błąd zapisu zgody → rollback całej transakcji (bez salonu i triala), 500", async () => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", "on");
    failInsert = { table: "ownerMarketingConsents", error: new Error("db down") };

    const { status } = await post({ marketingConsent: true, marketingConsentVersion: CONSENT_V1 });

    expect(status).toBe(500);
    expect(opLog.at(-1)).toBe("rollback");
    expect(opLog).not.toContain("commit");
  });

  it("błąd zapisu źródła → rollback, 500", async () => {
    failInsert = { table: "salonSignupSources", error: new Error("check violation") };

    const { status } = await post({ source: { ref: "partner-anna" } });

    expect(status).toBe(500);
    expect(opLog.at(-1)).toBe("rollback");
  });
});
