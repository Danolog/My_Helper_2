/**
 * Bramka planu na trasach rabatów i kodów rabatowych (plan Basic bez rabatów).
 *
 * Przełącznik `PLAN_TIERS_ENFORCED` podmienia atrapa modułu: `true` to stan
 * po wdrożeniu planów, `false` to dzisiejsze zachowanie. Stan dostępu salonu
 * podaje atrapa `readSalonWriteAccess` (setup.ts), a bramka
 * (`@/lib/server/plan-gate`) i trasy są prawdziwe.
 *
 *   - Basic → 403 `PLAN_UPGRADE_REQUIRED` na każdej metodzie każdej trasy panelu,
 *     bez odczytu i zapisu danych rabatów (forSalon niewołany);
 *   - Basic na publicznych `check*` → ta sama odpowiedź co salon bez promocji
 *     (200, „brak promocji”), bez odczytu rabatów: anonim nie pozna planu salonu;
 *   - Pro i okres próbny → trasa działa jak dotąd;
 *   - przełącznik wyłączony → Basic bez zmian (200/201);
 *   - tryb tylko do odczytu ma pierwszeństwo przy zapisie (403 `SALON_READ_ONLY`);
 *   - błąd odczytu subskrypcji → odmowa (fail-closed).
 *
 * Tworzenie wizyty z `promoCodeId`: `__tests__/api/appointments.test.ts`,
 * blok „bramka planu”.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getPromoCode, PUT as putPromoCode, DELETE as deletePromoCode } from "@/app/api/promo-codes/[id]/route";
import { GET as listPromoCodes, POST as createPromoCode } from "@/app/api/promo-codes/route";
import { POST as validatePromoCode } from "@/app/api/promo-codes/validate/route";
import { GET as getPromotion, PUT as putPromotion, DELETE as deletePromotion } from "@/app/api/promotions/[id]/route";
import { GET as checkBuy2Get1 } from "@/app/api/promotions/check/route";
import { GET as checkHappyHours } from "@/app/api/promotions/check-happy-hours/route";
import { GET as checkPackage } from "@/app/api/promotions/check-package/route";
import { GET as listPromotions, POST as createPromotion } from "@/app/api/promotions/route";
import { PLAN_FEATURE_PRO_ONLY_MESSAGE, PLAN_UPGRADE_REQUIRED_CODE } from "@/lib/plan-access";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import type { SalonAccess } from "@/lib/subscription-predicates";
import { SALON_A } from "./salon-staff-harness";

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);
const flags = vi.hoisted(() => ({ enforced: true }));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return flags.enforced;
    },
  };
});
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));
// Trasy [id] biorą salon z getUserSalonId (owner salonu A); sesję i jej odmowy
// sprawdzają testy izolacji tych tras.
vi.mock("@/lib/auth-middleware", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth-middleware")>()),
  requireAuth: vi.fn(async () => ({ user: { id: "owner-a", email: "owner-a@test.pl", name: "owner-a" }, session: {} })),
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: vi.fn(async () => SALON_A) }));
// Promocje złożone są dziś zamrożone (404 przed czymkolwiek). Bramka planu jest
// drugą linią na wypadek odmrożenia, więc tu zamrożenie jest zdjęte.
vi.mock("@/lib/server/frozen-guard", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/server/frozen-guard")>()),
  frozenModuleResponse: () => null,
}));

const UNTIL = new Date("2099-01-01T00:00:00.000Z");
const BASIC: SalonAccess = { state: "active", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };
const PRO: SalonAccess = { state: "active", mode: "full", planSlug: "pro", until: UNTIL, pilot: false };
const TRIAL: SalonAccess = { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };
const READ_ONLY: SalonAccess = { state: "expired", mode: "read_only", planSlug: null, until: null, pilot: false };

const PROMO_ID = "11111111-1111-4111-8111-111111111111";
const CODE_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "44444444-4444-4444-8444-444444444444";

const promotionRow = {
  id: PROMO_ID,
  salonId: SALON_A,
  name: "Lato -20%",
  type: "percentage",
  value: "20",
  startDate: null,
  endDate: null,
  conditionsJson: {},
  isActive: true,
};
const promoCodeRow = {
  id: CODE_ID,
  salonId: SALON_A,
  code: "LATO",
  promotionId: PROMO_ID,
  usageLimit: null,
  usedCount: 0,
  expiresAt: null,
};

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

type Call = { name: string; session: "owner" | "receptionist" | "guest"; run: () => Promise<Response> };

/** Każda metoda każdej trasy rabatów z żądaniem, które bez bramki przeszłoby dalej. */
const CALLS: Call[] = [
  { name: "GET /api/promotions", session: "owner", run: () => listPromotions(jsonRequest("/api/promotions", "GET")) },
  {
    name: "POST /api/promotions",
    session: "owner",
    run: () => createPromotion(jsonRequest("/api/promotions", "POST", { salonId: SALON_A, name: "Lato", type: "percentage", value: 20 })),
  },
  { name: "GET /api/promotions/[id]", session: "owner", run: () => getPromotion(jsonRequest(`/api/promotions/${PROMO_ID}`, "GET"), params(PROMO_ID)) },
  {
    name: "PUT /api/promotions/[id]",
    session: "owner",
    run: () => putPromotion(jsonRequest(`/api/promotions/${PROMO_ID}`, "PUT", { name: "Zima" }), params(PROMO_ID)),
  },
  {
    name: "DELETE /api/promotions/[id]",
    session: "owner",
    run: () => deletePromotion(jsonRequest(`/api/promotions/${PROMO_ID}`, "DELETE"), params(PROMO_ID)),
  },
  { name: "GET /api/promo-codes", session: "owner", run: () => listPromoCodes(jsonRequest("/api/promo-codes", "GET")) },
  {
    name: "POST /api/promo-codes",
    session: "owner",
    run: () => createPromoCode(jsonRequest("/api/promo-codes", "POST", { salonId: SALON_A, code: "LATO" })),
  },
  { name: "GET /api/promo-codes/[id]", session: "owner", run: () => getPromoCode(jsonRequest(`/api/promo-codes/${CODE_ID}`, "GET"), params(CODE_ID)) },
  {
    name: "PUT /api/promo-codes/[id]",
    session: "owner",
    run: () => putPromoCode(jsonRequest(`/api/promo-codes/${CODE_ID}`, "PUT", { usageLimit: 5 }), params(CODE_ID)),
  },
  {
    name: "DELETE /api/promo-codes/[id]",
    session: "owner",
    run: () => deletePromoCode(jsonRequest(`/api/promo-codes/${CODE_ID}`, "DELETE"), params(CODE_ID)),
  },
  {
    name: "POST /api/promo-codes/validate (właściciel)",
    session: "owner",
    run: () => validatePromoCode(jsonRequest("/api/promo-codes/validate", "POST", { code: "lato", salonId: SALON_A })),
  },
  {
    name: "POST /api/promo-codes/validate (recepcja przy rezerwacji z panelu)",
    session: "receptionist",
    run: () => validatePromoCode(jsonRequest("/api/promo-codes/validate", "POST", { code: "lato", salonId: SALON_A })),
  },
];

type PublicCheck = { name: string; run: () => Promise<Response>; noPromotions: unknown };

/**
 * Publiczne trasy sprawdzenia promocji (bez sesji, wołane z portalu klienta).
 * `noPromotions` to odpowiedź dla salonu bez pasującej promocji — tę samą
 * dostaje salon Basic, żeby odpowiedź nie zdradzała planu.
 */
const PUBLIC_CHECKS: PublicCheck[] = [
  {
    name: "GET /api/promotions/check",
    run: () => checkBuy2Get1(jsonRequest(`/api/promotions/check?salonId=${SALON_A}&clientId=${CLIENT_ID}&serviceId=${SERVICE_ID}`, "GET")),
    noPromotions: { success: true, data: { eligible: false, reason: "No applicable buy2get1 promotions" } },
  },
  {
    name: "GET /api/promotions/check-happy-hours",
    run: () => checkHappyHours(jsonRequest(`/api/promotions/check-happy-hours?salonId=${SALON_A}&date=2026-12-14&time=10:00`, "GET")),
    noPromotions: {
      success: true,
      data: { eligible: false, reason: "No applicable happy hours promotions for this time slot" },
    },
  },
  {
    name: "GET /api/promotions/check-package",
    run: () => checkPackage(jsonRequest(`/api/promotions/check-package?salonId=${SALON_A}`, "GET")),
    noPromotions: { success: true, data: [] },
  },
];

function signInFor(call: Call) {
  if (call.session === "owner") m.asOwnerOf(SALON_A);
  if (call.session === "receptionist") m.asStaffOf(SALON_A, "receptionist");
}

const accessMock = vi.mocked(readSalonWriteAccess);

beforeEach(() => {
  m.reset();
  flags.enforced = true;
  accessMock.mockReset();
  accessMock.mockResolvedValue({ ...BASIC });
});

afterEach(() => {
  flags.enforced = true;
  accessMock.mockReset();
  accessMock.mockResolvedValue({ state: "active", mode: "full", planSlug: null, until: null, pilot: false });
});

describe("rabaty na planie Basic (przełącznik włączony)", () => {
  it.each(CALLS)("$name → 403 PLAN_UPGRADE_REQUIRED, bez odczytu i zapisu danych", async (call) => {
    signInFor(call);

    const res = await call.run();
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body).toEqual({
      success: false,
      code: PLAN_UPGRADE_REQUIRED_CODE,
      feature: "promotions",
      error: PLAN_FEATURE_PRO_ONLY_MESSAGE,
    });
    expect(m.rlsSalonIds()).toEqual([]);
    expect(m.insertedValues).toEqual([]);
    expect(m.writes).toEqual([]);
    expect(accessMock).toHaveBeenCalledWith(SALON_A);
  });

  it.each(PUBLIC_CHECKS)("$name (publiczna) → odpowiedź „brak promocji”, bez odczytu rabatów", async (call) => {
    const res = await call.run();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(call.noPromotions);
    expect(m.rlsSalonIds()).toEqual([]);
    expect(accessMock).toHaveBeenCalledWith(SALON_A);
  });

  it.each(PUBLIC_CHECKS)("$name: odpowiedź Basic nie różni się od salonu Pro bez promocji", async (call) => {
    const basic = await (await call.run()).json();

    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([]);
    const proWithoutPromotions = await (await call.run()).json();

    expect(basic).toEqual(proWithoutPromotions);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it.each(PUBLIC_CHECKS)("$name: błąd odczytu subskrypcji → „brak promocji” (fail-closed)", async (call) => {
    accessMock.mockRejectedValue(new Error("db down"));

    const res = await call.run();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(call.noPromotions);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("błąd odczytu subskrypcji → odmowa (fail-closed), bez odczytu rabatów", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockRejectedValue(new Error("db down"));

    const res = await listPromotions(jsonRequest("/api/promotions", "GET"));

    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("zapis w trybie tylko do odczytu → 403 SALON_READ_ONLY (pierwszeństwo przed planem)", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...READ_ONLY });

    const res = await createPromotion(
      jsonRequest("/api/promotions", "POST", { salonId: SALON_A, name: "Lato", type: "percentage", value: 20 })
    );
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.code).toBe(SALON_READ_ONLY_CODE);
    expect(m.insertedValues).toEqual([]);
  });

  it("odmowa planu nie wyprzedza odmowy salonu: recepcja bez grantu przy liście promocji → 403 bez odczytu subskrypcji", async () => {
    m.asStaffOf(SALON_A, "receptionist");

    const res = await listPromotions(jsonRequest("/api/promotions", "GET"));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.code).not.toBe(PLAN_UPGRADE_REQUIRED_CODE);
    expect(accessMock).not.toHaveBeenCalled();
  });
});

describe("rabaty na planie Pro i w okresie próbnym", () => {
  it.each([
    ["Pro", PRO],
    ["okres próbny (plan wiersza basic)", TRIAL],
  ])("%s: lista promocji → 200", async (_label, access) => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...access });
    m.txRows.push([promotionRow]);

    const res = await listPromotions(jsonRequest("/api/promotions", "GET"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toHaveLength(1);
  });

  it("Pro: utworzenie promocji → 201 w salonie sesji", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([{ ...promotionRow, name: "Lato" }]);

    const res = await createPromotion(
      jsonRequest("/api/promotions", "POST", { salonId: SALON_A, name: "Lato", type: "percentage", value: 20 })
    );

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([expect.objectContaining({ salonId: SALON_A, name: "Lato" })]);
  });

  it("Pro: promocja po id → 200, usunięcie → 200", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([promotionRow], [promotionRow]);

    const got = await getPromotion(jsonRequest(`/api/promotions/${PROMO_ID}`, "GET"), params(PROMO_ID));
    const deleted = await deletePromotion(jsonRequest(`/api/promotions/${PROMO_ID}`, "DELETE"), params(PROMO_ID));

    expect(got.status).toBe(200);
    expect(deleted.status).toBe(200);
  });

  it("Pro: utworzenie kodu rabatowego → 201", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([], [promoCodeRow]);

    const res = await createPromoCode(jsonRequest("/api/promo-codes", "POST", { salonId: SALON_A, code: "LATO" }));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([expect.objectContaining({ salonId: SALON_A, code: "LATO" })]);
  });

  it("Pro: recepcja sprawdza kod przy rezerwacji → 200 z rabatem", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([{ promoCode: promoCodeRow, promotion: promotionRow }]);

    const res = await validatePromoCode(jsonRequest("/api/promo-codes/validate", "POST", { code: "lato", salonId: SALON_A }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({ valid: true, code: "LATO", discountValue: 20 });
  });

  it("Pro: pakiety w portalu → 200", async () => {
    accessMock.mockResolvedValue({ ...PRO });
    m.txRows.push([]);

    const res = await checkPackage(jsonRequest(`/api/promotions/check-package?salonId=${SALON_A}`, "GET"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, data: [] });
  });
});

describe("przełącznik wyłączony (dzisiejsze zachowanie)", () => {
  beforeEach(() => {
    flags.enforced = false;
  });

  it("Basic: lista promocji → 200", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([promotionRow]);

    const res = await listPromotions(jsonRequest("/api/promotions", "GET"));

    expect(res.status).toBe(200);
  });

  it("Basic: sprawdzenie kodu → 200 z rabatem", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ promoCode: promoCodeRow, promotion: promotionRow }]);

    const res = await validatePromoCode(jsonRequest("/api/promo-codes/validate", "POST", { code: "lato", salonId: SALON_A }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({ valid: true, discountValue: 20 });
  });

  it("Basic: pakiety w portalu → odczyt pakietów jak dotąd", async () => {
    m.txRows.push([]);

    const res = await checkPackage(jsonRequest(`/api/promotions/check-package?salonId=${SALON_A}`, "GET"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: [] });
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("Basic: utworzenie kodu → 201", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([], [promoCodeRow]);

    const res = await createPromoCode(jsonRequest("/api/promo-codes", "POST", { salonId: SALON_A, code: "LATO" }));

    expect(res.status).toBe(201);
  });

  it("tryb tylko do odczytu nadal blokuje zapis", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...READ_ONLY });

    const res = await deletePromoCode(jsonRequest(`/api/promo-codes/${CODE_ID}`, "DELETE"), params(CODE_ID));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.code).toBe(SALON_READ_ONLY_CODE);
    expect(m.writes).toEqual([]);
  });
});
