// @vitest-environment node
/**
 * Limit osób przyjmujących klientów w planie Basic na trasach pracowników:
 * `POST /api/employees` (dodanie) i `PUT /api/employees/[id]` (reaktywacja,
 * zmiana roli z recepcji na osobę przyjmującą).
 *
 * Prawdziwe trasy, prawdziwe `forSalon` i `requireEmployeeSlot`; atrapa bazy
 * zapisuje kolejność operacji każdej transakcji (kontekst salonu, limit
 * czekania, blokada salonu, liczenie, zapis), żeby test pokazał, że liczenie
 * i zapis idą w JEDNEJ transakcji pod blokadą. Przełącznik
 * `PLAN_TIERS_ENFORCED` podmienia atrapa modułu (domyślnie włączony — stan po
 * wdrożeniu; przypadki z wyłączonym pokazują dzisiejsze zachowanie). Wyścig
 * na prawdziwym Postgresie: `__tests__/pg/employee-limit.pg.test.ts`.
 *
 * PUT czyta osobę w transakcji zapisu (`SELECT … FOR UPDATE`, op `row`), a
 * nie przed nią (op `findOne`): `st.stale` udaje stan sprzed równoległej
 * zmiany, `st.existing` stan po blokadzie wiersza. Zakres planu (op `scope`)
 * czytamy dopiero pod blokadą salonu, więc równoległa zmiana planu przez
 * administratora (ta sama blokada) nie przecieka między odczytem a zapisem.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";

const { flags, ctl, st } = vi.hoisted(() => ({
  flags: { enforced: true },
  ctl: {
    access: null as unknown,
    readOnly: null as Response | null,
  },
  st: {
    staff: 0,
    /** Wiersz osoby czytany w transakcji zapisu z `FOR UPDATE` (stan po blokadzie). */
    existing: null as Record<string, unknown> | null,
    /**
     * Wiersz z odczytu bez blokady (przed transakcją zapisu); `null` = ten sam co
     * `existing`. Inny niż `existing` = osobę zmienił równoległy zapis między odczytem a blokadą.
     */
    stale: null as Record<string, unknown> | null,
    /** Operacje kolejnych transakcji: `<nr transakcji>:<operacja>`. */
    log: [] as string[],
    countParams: [] as unknown[][],
    inserts: [] as Record<string, unknown>[],
    updates: [] as Record<string, unknown>[],
    lockFailure: null as Error | null,
    countFailure: null as Error | null,
    transactions: 0,
  },
}));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return flags.enforced;
    },
  };
});

vi.mock("@/lib/db", async () => {
  const { PgDialect: Dialect } = await import("drizzle-orm/pg-core");
  const dialect = new Dialect();
  const newTx = (n: number) => {
    const push = (op: string) => st.log.push(`${n}:${op}`);
    const thenable = (result: () => Promise<unknown[]>) => {
      const builder: Record<string, unknown> = {};
      for (const m of ["from", "limit", "orderBy"]) builder[m] = () => builder;
      builder.for = (strength: string) => {
        (builder as { lockStrength?: string }).lockStrength = strength;
        return builder;
      };
      builder.where = (cond: SQL) => {
        (builder as { cond?: SQL }).cond = cond;
        return builder;
      };
      builder.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
        result().then(resolve, reject);
      return builder;
    };
    return {
      execute: async (q: SQL) => {
        const text = dialect.sqlToQuery(q).sql;
        if (text.includes("lock_timeout")) push("lock_timeout");
        else if (text.includes("pg_advisory_xact_lock")) {
          push("lock");
          if (st.lockFailure) throw st.lockFailure;
        } else push("ctx");
        return [];
      },
      select: (fields?: Record<string, unknown>) => {
        const builder = thenable(async () => {
          if (fields && "value" in fields) {
            push("count");
            const cond = (builder as { cond?: SQL }).cond;
            if (cond) st.countParams.push(dialect.sqlToQuery(cond).params);
            if (st.countFailure) throw st.countFailure;
            return [{ value: st.staff }];
          }
          if (fields && "color" in fields) return [];
          if ((builder as { lockStrength?: string }).lockStrength === "update") {
            push("row");
            return st.existing ? [st.existing] : [];
          }
          push("findOne");
          const row = st.stale ?? st.existing;
          return row ? [row] : [];
        });
        return builder;
      },
      insert: () => ({
        values: (v: Record<string, unknown>) => ({
          returning: async () => {
            push("insert");
            st.inserts.push(v);
            return [{ id: "emp-new", ...v }];
          },
        }),
      }),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              push("update");
              st.updates.push(v);
              return [{ ...st.existing, ...v }];
            },
          }),
        }),
      }),
      delete: () => thenable(async () => []),
    };
  };
  return {
    db: {
      transaction: async (fn: (tx: ReturnType<typeof newTx>) => unknown) => {
        st.transactions += 1;
        return fn(newTx(st.transactions));
      },
    },
  };
});

// Odczyt zakresu planu pod blokadą idzie transakcją zapisu (to samo połączenie).
vi.mock("@/lib/server/salon-access-tx", () => ({
  readSalonAccessInTx: async () => {
    // Odczyt zakresu planu: w której transakcji (ostatnio otwartej) i po czym.
    st.log.push(`${st.transactions}:scope`);
    return ctl.access;
  },
}));

vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async () => {
    // Odczyt z puli (osobne połączenie) — pod blokadą limitu osób nie wolno.
    st.log.push(`${st.transactions}:pool-scope`);
    return ctl.access;
  },
  requireWritableSalon: async () => ctl.readOnly,
  isOnlineBookingOpen: async () => true,
  salonFullAccessEndedAt: async () => null,
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: "user-1" }, session: { user: { id: "user-1" } } }),
  isAuthError: () => false,
  requireCronSecret: async () => null,
}));

vi.mock("@/lib/rate-limit", () => ({
  apiRateLimit: { check: () => ({ success: true, remaining: 99, reset: 60_000 }) },
  getClientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/salon-context", () => ({
  getSalonContext: async () => ({ salonId: SALON_ID, role: "owner", employeeId: null, userId: "user-1" }),
  requireSalonStaff: async () => ({
    ctx: { salonId: SALON_ID, role: "owner", employeeId: null, userId: "user-1" },
  }),
}));

vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: async () => SALON_ID,
}));

vi.mock("@/lib/server/service-assignments", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/server/service-assignments")>()),
  findSoleActiveProviderId: async () => null,
  assignUnstaffedServicesToEmployee: async () => 0,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { PUT } from "@/app/api/employees/[id]/route";
import { POST } from "@/app/api/employees/route";
import { EMPLOYEE_LIMIT_REACHED_MESSAGE } from "@/lib/plan-access";
import { NON_PROVIDER_SERVICES_MESSAGE } from "@/lib/server/bookable-staff";
import { createMockRequest, createRouteParams, parseResponse } from "./helpers";

const SALON_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const UNTIL = new Date("2027-01-01T00:00:00.000Z");
const ACCESS = {
  activeBasic: { state: "active", mode: "full", planSlug: "basic", until: UNTIL },
  activePro: { state: "active", mode: "full", planSlug: "pro", until: UNTIL },
  trialBasic: { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL },
} as const;
const LIMIT_BODY = {
  success: false,
  code: "EMPLOYEE_LIMIT_REACHED",
  limit: 2,
  error: EMPLOYEE_LIMIT_REACHED_MESSAGE,
};
const LOCK_TIMEOUT_ERROR = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });

function post(role?: string) {
  return POST(
    createMockRequest("http://localhost/api/employees", {
      method: "POST",
      body: { salonId: SALON_ID, firstName: "Ewa", lastName: "Nowa", ...(role === undefined ? {} : { role }) },
    })
  );
}

function put(body: Record<string, unknown>) {
  return PUT(
    createMockRequest(`http://localhost/api/employees/${EMPLOYEE_ID}`, {
      method: "PUT",
      body: { firstName: "Ewa", lastName: "Nowa", ...body },
    }),
    createRouteParams(EMPLOYEE_ID)
  );
}

function existing(overrides: Record<string, unknown> = {}) {
  return {
    id: EMPLOYEE_ID,
    salonId: SALON_ID,
    firstName: "Ewa",
    lastName: "Nowa",
    email: null,
    phone: null,
    role: "employee",
    isActive: true,
    ...overrides,
  };
}

/** Operacje transakcji, w której padło liczenie osób (bez numeru transakcji). */
function countingTransaction(): string[] {
  const countEntry = st.log.find((e) => e.endsWith(":count"));
  if (!countEntry) return [];
  const n = countEntry.split(":")[0];
  return st.log.filter((e) => e.startsWith(`${n}:`)).map((e) => e.split(":")[1]!);
}

const limitOps = () => st.log.filter((e) => /:(lock_timeout|lock|count)$/.test(e));
/** Blokada salonu i liczenie osób (bez `lock_timeout`, który PUT ustawia przed blokadą wiersza). */
const slotOps = () => st.log.filter((e) => /:(lock|count)$/.test(e)).map((e) => e.split(":")[1]);
const RETRY_AFTER_SECONDS = "5";

beforeEach(() => {
  flags.enforced = true;
  ctl.access = ACCESS.activeBasic;
  ctl.readOnly = null;
  st.staff = 0;
  st.existing = null;
  st.stale = null;
  st.log.length = 0;
  st.countParams.length = 0;
  st.inserts.length = 0;
  st.updates.length = 0;
  st.lockFailure = null;
  st.countFailure = null;
  st.transactions = 0;
});

describe("POST /api/employees — limit osób w planie Basic", () => {
  it("Basic z 2 osobami przyjmującymi → 403 EMPLOYEE_LIMIT_REACHED, bez zapisu", async () => {
    st.staff = 2;
    const { status, body } = await parseResponse(await post());
    expect(status).toBe(403);
    expect(body).toEqual(LIMIT_BODY);
    expect(st.inserts).toEqual([]);
    expect(countingTransaction()).toEqual(["ctx", "ctx", "lock_timeout", "lock", "scope", "count"]);
  });

  it("Basic z 1 osobą → 201; limit czekania, blokada, zakres planu, liczenie i zapis w jednej transakcji", async () => {
    st.staff = 1;
    const { status } = await parseResponse(await post());
    expect(status).toBe(201);
    expect(countingTransaction()).toEqual(["ctx", "ctx", "lock_timeout", "lock", "scope", "count", "insert"]);
    expect(st.countParams[0]).toEqual([SALON_ID, true, "receptionist", "reception"]);
  });

  it("właściciel z kalendarzem (rola owner) liczy się jak osoba przyjmująca: przy 2 → 403", async () => {
    st.staff = 2;
    const { status } = await parseResponse(await post("owner"));
    expect(status).toBe(403);
    expect(st.inserts).toEqual([]);
  });

  it.each(["reception", "receptionist"])("recepcja (%s) przy 2 osobach → 201 bez blokady i liczenia", async (role) => {
    st.staff = 2;
    const { status } = await parseResponse(await post(role));
    expect(status).toBe(201);
    expect(limitOps()).toEqual([]);
    expect(st.inserts).toHaveLength(1);
  });

  it.each([
    ["Pro", ACCESS.activePro],
    ["okres próbny", ACCESS.trialBasic],
  ])("%s przy 5 osobach → 201 bez liczenia; blokada salonu i zakres planu czytany pod nią", async (_name, access) => {
    ctl.access = access;
    st.staff = 5;
    const { status } = await parseResponse(await post());
    expect(status).toBe(201);
    // Blokada także na Pro: zmiana planu na Basic przez administratora bierze
    // tę samą blokadę, więc zakres przeczytany pod nią jest aktualny do zapisu.
    const lockEntry = st.log.find((e) => e.endsWith(":lock"));
    const n = lockEntry?.split(":")[0];
    expect(st.log.filter((e) => e.startsWith(`${n}:`)).map((e) => e.split(":")[1])).toEqual([
      "ctx",
      "ctx",
      "lock_timeout",
      "lock",
      "scope",
      "insert",
    ]);
    expect(st.countParams).toEqual([]);
  });

  it("przełącznik wyłączony: Basic przy 2 osobach → 201 bez blokady, liczenia i odczytu zakresu", async () => {
    flags.enforced = false;
    st.staff = 2;
    const { status } = await parseResponse(await post());
    expect(status).toBe(201);
    expect(limitOps()).toEqual([]);
    expect(st.log.filter((e) => e.endsWith(":scope"))).toEqual([]);
  });

  it("blokada zajęta dłużej niż limit czekania (55P03) → 503 EMPLOYEE_SLOT_BUSY z Retry-After, bez zapisu", async () => {
    st.lockFailure = LOCK_TIMEOUT_ERROR;
    const res = await post();
    expect(res.headers.get("Retry-After")).toBe(RETRY_AFTER_SECONDS);
    const { status, body } = await parseResponse(res);
    expect(status).toBe(503);
    expect(body).toEqual({
      success: false,
      code: "EMPLOYEE_SLOT_BUSY",
      error: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę.",
    });
    expect(st.inserts).toEqual([]);
  });

  it("inny błąd bazy przy liczeniu → 500, bez zapisu", async () => {
    st.countFailure = new Error("db down");
    const { status } = await parseResponse(await post());
    expect(status).toBe(500);
    expect(st.inserts).toEqual([]);
  });

  it("tryb tylko do odczytu ma pierwszeństwo: 403 SALON_READ_ONLY, bez transakcji", async () => {
    ctl.readOnly = Response.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 });
    st.staff = 2;
    const { status, body } = await parseResponse(await post());
    expect(status).toBe(403);
    expect(body.code).toBe("SALON_READ_ONLY");
    expect(st.transactions).toBe(0);
  });

  it.each(["manager", "admin", "Reception", ""])("rola spoza listy (%j) → 400, bez transakcji", async (role) => {
    const { status } = await parseResponse(await post(role));
    expect(status).toBe(400);
    expect(st.transactions).toBe(0);
    expect(st.inserts).toEqual([]);
  });
});

describe("PUT /api/employees/[id] — reaktywacja i zmiana roli w planie Basic", () => {
  it("reaktywacja przy 2 innych osobach → 403, bez zapisu; liczenie bez zmienianej osoby", async () => {
    st.existing = existing({ isActive: false });
    st.staff = 2;
    const { status, body } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(403);
    expect(body).toEqual(LIMIT_BODY);
    expect(st.updates).toEqual([]);
    expect(st.countParams[0]).toEqual([SALON_ID, true, "receptionist", "reception", EMPLOYEE_ID]);
  });

  it("reaktywacja przy 1 innej osobie → 200; wiersz FOR UPDATE, potem blokada salonu, liczenie i zapis w jednej transakcji", async () => {
    st.existing = existing({ isActive: false });
    st.staff = 1;
    const { status } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(200);
    expect(countingTransaction()).toEqual([
      "ctx",
      "ctx",
      "lock_timeout",
      "row",
      "lock_timeout",
      "lock",
      "scope",
      "count",
      "update",
    ]);
    expect(st.log.filter((e) => e.endsWith(":findOne"))).toEqual([]);
    expect(st.updates[0]).toMatchObject({ isActive: true });
  });

  it("decyzja z wiersza zablokowanego w transakcji: osoba dezaktywowana równolegle (odczyt bez blokady: aktywna) → reaktywacja przy komplecie 403", async () => {
    st.stale = existing({ isActive: true });
    st.existing = existing({ isActive: false });
    st.staff = 2;
    const { status, body } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(403);
    expect(body).toEqual(LIMIT_BODY);
    expect(st.updates).toEqual([]);
  });

  it("edycja bez isActive zapisuje stan z zablokowanego wiersza (równoległa dezaktywacja nie zostaje cofnięta)", async () => {
    st.stale = existing({ isActive: true });
    st.existing = existing({ isActive: false });
    st.staff = 2;
    const { status } = await parseResponse(await put({ lastName: "Zmieniona" }));
    expect(status).toBe(200);
    expect(st.updates).toHaveLength(1);
    expect(st.updates[0]).toMatchObject({ isActive: false, role: "employee" });
    expect(slotOps()).toEqual([]);
  });

  it("zmiana roli z recepcji na przyjmującą przy 2 osobach → 403, rola bez zmian", async () => {
    st.existing = existing({ role: "reception" });
    st.staff = 2;
    const { status } = await parseResponse(await put({ role: "employee" }));
    expect(status).toBe(403);
    expect(st.updates).toEqual([]);
  });

  it("zmiana roli z recepcji na przyjmującą przy osobie nieaktywnej → 200 bez blokady salonu i liczenia", async () => {
    st.existing = existing({ role: "reception", isActive: false });
    st.staff = 2;
    const { status } = await parseResponse(await put({ role: "employee" }));
    expect(status).toBe(200);
    expect(slotOps()).toEqual([]);
  });

  it.each([
    ["edycja danych aktywnej osoby przy 3 osobach (stan ponad limitem)", existing(), {}],
    ["dezaktywacja", existing(), { isActive: false }],
    ["zmiana roli przyjmującej na recepcję", existing(), { role: "reception" }],
    ["edycja recepcji", existing({ role: "receptionist" }), {}],
  ])("%s → 200 bez blokady i liczenia (istniejące osoby pracują dalej)", async (_name, row, body) => {
    st.existing = row;
    st.staff = 3;
    const { status } = await parseResponse(await put(body));
    expect(status).toBe(200);
    expect(limitOps()).toEqual([]);
    expect(st.updates).toHaveLength(1);
  });

  it.each([
    ["Pro", ACCESS.activePro],
    ["okres próbny", ACCESS.trialBasic],
  ])("%s: reaktywacja przy 5 osobach → 200 bez liczenia", async (_name, access) => {
    ctl.access = access;
    st.existing = existing({ isActive: false });
    st.staff = 5;
    const { status } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(200);
    expect(slotOps()).toEqual(["lock"]);
  });

  it("przełącznik wyłączony: reaktywacja na Basic przy 2 osobach → 200 bez limitu czekania i blokady", async () => {
    flags.enforced = false;
    st.existing = existing({ isActive: false });
    st.staff = 2;
    const { status } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(200);
    expect(limitOps()).toEqual([]);
  });

  it("blokada zajęta (55P03) przy reaktywacji → 503 EMPLOYEE_SLOT_BUSY z Retry-After, bez zapisu", async () => {
    st.existing = existing({ isActive: false });
    st.lockFailure = LOCK_TIMEOUT_ERROR;
    const res = await put({ isActive: true });
    expect(res.headers.get("Retry-After")).toBe(RETRY_AFTER_SECONDS);
    const { status, body } = await parseResponse(res);
    expect(status).toBe(503);
    expect(body.code).toBe("EMPLOYEE_SLOT_BUSY");
    expect(st.updates).toEqual([]);
  });

  it("brak pracownika (wiersz FOR UPDATE pusty) → 404 bez blokady salonu i zapisu", async () => {
    st.existing = null;
    const { status } = await parseResponse(await put({ isActive: true }));
    expect(status).toBe(404);
    expect(slotOps()).toEqual([]);
    expect(st.updates).toEqual([]);
  });

  it.each(["admin", "manager", "OWNER"])("rola spoza listy (%j) → 400, bez transakcji", async (role) => {
    st.existing = existing();
    const { status } = await parseResponse(await put({ role }));
    expect(status).toBe(400);
    expect(st.transactions).toBe(0);
  });
});

describe("PUT /api/employees/[id] — recepcja bez usług (przełącznik planów włączony)", () => {
  const NON_PROVIDER_BODY = {
    success: false,
    code: "NON_PROVIDER_SERVICES",
    error: NON_PROVIDER_SERVICES_MESSAGE,
  };

  it.each(["reception", "receptionist"])("recepcja (%s) z usługami → 400, bez zapisu", async (role) => {
    st.existing = existing({ role });
    const { status, body } = await parseResponse(await put({ serviceIds: ["svc-1"] }));
    expect(status).toBe(400);
    expect(body).toEqual(NON_PROVIDER_BODY);
    expect(st.updates).toEqual([]);
  });

  it("zmiana roli na recepcję z usługami → 400, rola bez zmian", async () => {
    st.existing = existing();
    const { status, body } = await parseResponse(await put({ role: "reception", serviceIds: ["svc-1"] }));
    expect(status).toBe(400);
    expect(body).toEqual(NON_PROVIDER_BODY);
    expect(st.updates).toEqual([]);
  });

  it("recepcja z pustą listą usług → 200 (zdjęcie usług)", async () => {
    st.existing = existing({ role: "reception" });
    const { status } = await parseResponse(await put({ serviceIds: [] }));
    expect(status).toBe(200);
    expect(st.updates).toHaveLength(1);
  });

  it("osoba przyjmująca z usługami → 200", async () => {
    st.existing = existing();
    const { status } = await parseResponse(await put({ serviceIds: ["svc-1"] }));
    expect(status).toBe(200);
  });

  it("przełącznik wyłączony: recepcja z usługami → 200 (dzisiejsze zachowanie)", async () => {
    flags.enforced = false;
    st.existing = existing({ role: "reception" });
    const { status } = await parseResponse(await put({ serviceIds: ["svc-1"] }));
    expect(status).toBe(200);
  });
});
