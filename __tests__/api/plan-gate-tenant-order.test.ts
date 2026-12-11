/**
 * Kolejność bramek: izolacja salonu PRZED bramką planu (recenzja #874, P1 b).
 *
 * Bez atrapy wyłączającej plany (plan-tiers-off): przełącznik planów jest włączony jak na
 * produkcji, a salon A nie ma w atrapie bazy subskrypcji, więc bramka planu
 * widzi zakres Basic. Właściciel salonu A pytający o salon B ma dostać odmowę
 * izolacji salonu (403 bez kodu planu, bez zapytań w RLS), a nie
 * `PLAN_UPGRADE_REQUIRED` / `EMPLOYEE_LIMIT_REACHED`. Gdyby bramka planu weszła
 * przed sprawdzenie salonu, trasa odpowiadałaby inaczej dla cudzego salonu niż
 * dla nieistniejącego, a ten test zrobi się czerwony.
 *
 * Po jednym przypadku na rodzinę tras: magazyn, promocje, raporty zaawansowane,
 * pracownicy. Przypadek kontrolny dla własnego salonu pokazuje, że atrapa bazy
 * naprawdę daje zakres Basic (inaczej test przechodziłby pusto).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST as createEmployee } from "@/app/api/employees/route";
import { GET as listProducts } from "@/app/api/products/route";
import { GET as listPromotions } from "@/app/api/promotions/route";
import { GET as monthlyComparison } from "@/app/api/reports/monthly-comparison/route";
import {
  EMPLOYEE_LIMIT_REACHED_CODE,
  PLAN_TIERS_ENFORCED,
  PLAN_UPGRADE_REQUIRED_CODE,
} from "@/lib/plan-access";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));

const PLAN_CODES = [PLAN_UPGRADE_REQUIRED_CODE, EMPLOYEE_LIMIT_REACHED_CODE];

const reportQuery = (salonId: string) =>
  `?salonId=${salonId}&dateFrom=2026-10-01&dateTo=2026-10-31&month1=2026-09&month2=2026-10`;

const FAMILIES = {
  "GET /api/products (magazyn)": (salonId: string) =>
    listProducts(new Request(`http://localhost/api/products?salonId=${salonId}`)),
  "GET /api/promotions (promocje)": (salonId: string) =>
    listPromotions(new Request(`http://localhost/api/promotions?salonId=${salonId}`)),
  "GET /api/reports/monthly-comparison (raport zaawansowany)": (salonId: string) =>
    monthlyComparison(new Request(`http://localhost/api/reports/monthly-comparison${reportQuery(salonId)}`)),
} as const;

async function codeOf(res: Response): Promise<unknown> {
  return ((await res.clone().json()) as { code?: unknown }).code;
}

describe("izolacja salonu przed bramką planu (przełącznik włączony, bez atrapy)", () => {
  beforeEach(() => m.reset());

  it("przełącznik planów jest włączony w tym pliku (bez atrapy plan-tiers-off)", () => {
    expect(PLAN_TIERS_ENFORCED).toBe(true);
  });

  for (const [name, call] of Object.entries(FAMILIES)) {
    it(`${name}: cudzy salon → 403 izolacji, nie odmowa planu`, async () => {
      m.asOwnerOf(SALON_A);

      const res = await call(SALON_B);

      expect(res.status).toBe(403);
      expect(PLAN_CODES).not.toContain(await codeOf(res));
      expect(m.rlsSalonIds()).toEqual([]);
    });

    it(`${name}: kontrola — własny salon bez subskrypcji (Basic) → 403 PLAN_UPGRADE_REQUIRED`, async () => {
      m.asOwnerOf(SALON_A);

      const res = await call(SALON_A);

      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe(PLAN_UPGRADE_REQUIRED_CODE);
    });
  }

  it("POST /api/employees (pracownicy): cudzy salon → 403 izolacji, bez blokady limitu i bez zapisu", async () => {
    m.asOwnerOf(SALON_A);

    const res = await createEmployee(
      new Request("http://localhost/api/employees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ salonId: SALON_B, firstName: "Anna", lastName: "Nowak" }),
      })
    );

    expect(res.status).toBe(403);
    expect(PLAN_CODES).not.toContain(await codeOf(res));
    expect(m.insertedValues).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });
});
