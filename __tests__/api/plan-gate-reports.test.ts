/**
 * Bramka planu na trasach raportów (plan Basic bez raportów zaawansowanych).
 *
 * Przełącznik `PLAN_TIERS_ENFORCED` podmienia atrapa modułu: `true` to stan
 * po wdrożeniu planów, `false` to dzisiejsze zachowanie. Stan dostępu salonu
 * podaje atrapa `readSalonWriteAccess` (setup.ts), a bramka
 * (`@/lib/server/plan-gate`), strażnik salonu i trasy są prawdziwe.
 *
 *   - Basic → 403 `PLAN_UPGRADE_REQUIRED` na każdym raporcie zaawansowanym,
 *     także przy eksporcie CSV/XLSX (`?format=`), bez odczytu danych salonu;
 *   - Basic → 200 na raportach podstawowych (`BASIC_REPORT_SLUGS`);
 *   - Pro i okres próbny → 200 na wszystkich raportach;
 *   - przełącznik wyłączony → Basic bez zmian (200 wszędzie);
 *   - błąd odczytu subskrypcji → odmowa na zaawansowanych (fail-closed);
 *   - odmowa roli i salonu zapada przed bramką planu.
 *
 * Eksport PDF raportów składa przeglądarka z odpowiedzi JSON tych samych tras,
 * więc nie ma osobnej trasy do bramkowania.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as bookingSources } from "@/app/api/reports/booking-sources/route";
import { GET as cancellations } from "@/app/api/reports/cancellations/route";
import { GET as employeeOccupancy } from "@/app/api/reports/employee-occupancy/route";
import { GET as employeePayroll } from "@/app/api/reports/employee-payroll/route";
import { GET as employeePopularity } from "@/app/api/reports/employee-popularity/route";
import { GET as materials } from "@/app/api/reports/materials/route";
import { GET as materialsProfitloss } from "@/app/api/reports/materials-profitloss/route";
import { GET as monthlyComparison } from "@/app/api/reports/monthly-comparison/route";
import { GET as promotions } from "@/app/api/reports/promotions/route";
import { GET as revenue } from "@/app/api/reports/revenue/route";
import { GET as serviceProfitability } from "@/app/api/reports/service-profitability/route";
import { GET as servicesPopularity } from "@/app/api/reports/services-popularity/route";
import { GET as yearlyComparison } from "@/app/api/reports/yearly-comparison/route";
import { BASIC_REPORT_SLUGS } from "@/lib/features";
import { PLAN_FEATURE_PRO_ONLY_MESSAGE, PLAN_UPGRADE_REQUIRED_CODE } from "@/lib/plan-access";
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

type Handler = (request: Request) => Promise<Response>;

const ALL_REPORTS: Record<string, Handler> = {
  "booking-sources": bookingSources,
  cancellations,
  "employee-occupancy": employeeOccupancy,
  "employee-payroll": employeePayroll,
  "employee-popularity": employeePopularity,
  materials,
  "materials-profitloss": materialsProfitloss,
  "monthly-comparison": monthlyComparison,
  promotions,
  revenue,
  "service-profitability": serviceProfitability,
  "services-popularity": servicesPopularity,
  "yearly-comparison": yearlyComparison,
};

/** Raporty zaawansowane według planu: 9 tras poza raportami podstawowymi. */
const ADVANCED_REPORTS = [
  "cancellations",
  "employee-occupancy",
  "employee-payroll",
  "materials",
  "materials-profitloss",
  "monthly-comparison",
  "promotions",
  "service-profitability",
  "yearly-comparison",
];
const BASIC_REPORTS = Object.keys(ALL_REPORTS).filter((name) => BASIC_REPORT_SLUGS.includes(name));

/** Trasy zaawansowane z eksportem pliku po stronie serwera (`?format=`). */
const ADVANCED_EXPORTS: [string, string][] = [
  ["cancellations", "csv"],
  ["employee-occupancy", "csv"],
  ["employee-payroll", "csv"],
  ["employee-payroll", "xlsx"],
  ["materials", "csv"],
  ["materials-profitloss", "csv"],
  ["promotions", "csv"],
  ["service-profitability", "csv"],
];

const UNTIL = new Date("2099-01-01T00:00:00.000Z");
const BASIC: SalonAccess = { state: "active", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };
const PRO: SalonAccess = { state: "active", mode: "full", planSlug: "pro", until: UNTIL, pilot: false };
const TRIAL: SalonAccess = { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };

function call(name: string, format?: string) {
  return ALL_REPORTS[name]!(
    new Request(
      `http://localhost/api/reports/${name}?salonId=${SALON_A}&dateFrom=2026-10-01&dateTo=2026-10-31` +
        // komplet parametrów comparison — 400 z walidacji nie może maskować 403
        `&month1=2026-09&month2=2026-10&year1=2025&year2=2026` +
        (format ? `&format=${format}` : "")
    )
  );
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

describe("podział raportów", () => {
  it("13 tras: 4 podstawowe z BASIC_REPORT_SLUGS i 9 zaawansowanych", () => {
    expect([...BASIC_REPORTS].sort()).toEqual([...BASIC_REPORT_SLUGS].sort());
    expect([...BASIC_REPORTS, ...ADVANCED_REPORTS].sort()).toEqual(Object.keys(ALL_REPORTS).sort());
    expect(ADVANCED_REPORTS).toHaveLength(9);
  });
});

describe("raporty na planie Basic (przełącznik włączony)", () => {
  it.each(ADVANCED_REPORTS)("%s → 403 PLAN_UPGRADE_REQUIRED, bez odczytu danych", async (name) => {
    m.asOwnerOf(SALON_A);

    const res = await call(name);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      success: false,
      code: PLAN_UPGRADE_REQUIRED_CODE,
      feature: "reportsAdvanced",
      error: PLAN_FEATURE_PRO_ONLY_MESSAGE,
    });
    expect(m.rlsSalonIds()).toEqual([]);
    expect(accessMock).toHaveBeenCalledWith(SALON_A);
  });

  it.each(ADVANCED_EXPORTS)("%s?format=%s (eksport) → 403, bez pliku i bez odczytu danych", async (name, format) => {
    m.asOwnerOf(SALON_A);

    const res = await call(name, format);

    expect(res.status).toBe(403);
    expect(res.headers.get("Content-Disposition")).toBeNull();
    expect((await res.json()).code).toBe(PLAN_UPGRADE_REQUIRED_CODE);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(ADVANCED_REPORTS)("%s: pracownik z grantem reports → 403 planu", async (name) => {
    m.asStaffOf(SALON_A, "employee");
    m.hasTemporaryAccess.mockResolvedValue(true);

    const res = await call(name);

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe(PLAN_UPGRADE_REQUIRED_CODE);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(BASIC_REPORTS)("%s (podstawowy) → 200 bez pytania o plan", async (name) => {
    m.asOwnerOf(SALON_A);

    const res = await call(name);

    expect(res.status).toBe(200);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    expect(accessMock).not.toHaveBeenCalled();
  });

  it("revenue?format=csv (eksport raportu podstawowego) → 200 z plikiem", async () => {
    m.asOwnerOf(SALON_A);

    const res = await call("revenue", "csv");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
  });

  it.each(ADVANCED_REPORTS)("%s: błąd odczytu subskrypcji → 403 (fail-closed)", async (name) => {
    m.asOwnerOf(SALON_A);
    accessMock.mockRejectedValue(new Error("db down"));

    const res = await call(name);

    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("odmowa roli zapada przed planem: pracownik bez grantu → 403 bez odczytu subskrypcji", async () => {
    m.asStaffOf(SALON_A, "employee");

    const res = await call("employee-payroll");

    expect(res.status).toBe(403);
    expect((await res.json()).code).not.toBe(PLAN_UPGRADE_REQUIRED_CODE);
    expect(accessMock).not.toHaveBeenCalled();
  });

  it("bez sesji → 401 bez odczytu subskrypcji", async () => {
    m.getSession.mockResolvedValue(null);

    const res = await call("cancellations");

    expect(res.status).toBe(401);
    expect(accessMock).not.toHaveBeenCalled();
  });
});

describe("raporty na planie Pro i w okresie próbnym", () => {
  it.each(
    [
      ["Pro", PRO],
      ["okres próbny (plan wiersza basic)", TRIAL],
    ].flatMap(([label, access]) =>
      Object.keys(ALL_REPORTS).map((name) => [label, access, name] as [string, SalonAccess, string])
    )
  )("%s: %s → 200", async (_label, access, name) => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...access });

    const res = await call(name);

    expect(res.status).toBe(200);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("Pro: eksport employee-payroll?format=xlsx → 200 z plikiem", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockResolvedValue({ ...PRO });

    const res = await call("employee-payroll", "xlsx");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain(".xlsx");
  });
});

describe("przełącznik wyłączony (dzisiejsze zachowanie)", () => {
  beforeEach(() => {
    flags.enforced = false;
  });

  it.each(Object.keys(ALL_REPORTS))("Basic: %s → 200", async (name) => {
    m.asOwnerOf(SALON_A);

    const res = await call(name);

    expect(res.status).toBe(200);
  });

  it("Basic: eksport cancellations?format=csv → 200 z plikiem", async () => {
    m.asOwnerOf(SALON_A);

    const res = await call("cancellations", "csv");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
  });

  it("błąd odczytu subskrypcji → raport zaawansowany 200 (zakres pro)", async () => {
    m.asOwnerOf(SALON_A);
    accessMock.mockRejectedValue(new Error("db down"));

    const res = await call("cancellations");

    expect(res.status).toBe(200);
  });
});
