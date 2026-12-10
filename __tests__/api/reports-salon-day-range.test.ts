/**
 * Granice zakresu dat raportów (dateFrom/dateTo) w kalendarzu salonu przy
 * procesie w UTC (Cloud Run). Wcześniej `new Date("YYYY-MM-DD")` zaczynało
 * zakres o północy UTC (02:00/01:00 w Warszawie), a `setHours(23,59,59,999)`
 * kończyło go o 01:59/00:59 następnego dnia w Warszawie.
 *
 * Przez prawdziwą bramkę (salon-context + forSalon), mockowane tylko krawędzie
 * z salon-staff-harness.ts. Operatory drizzle są opakowane, żeby odczytać
 * chwile przekazane do warunków `gte/lte/lt/gt`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as invoices } from "@/app/api/invoices/route";
import { GET as commissions } from "@/app/api/finance/commissions/route";
import { GET as cancellations } from "@/app/api/reports/cancellations/route";
import { GET as employeeOccupancy } from "@/app/api/reports/employee-occupancy/route";
import { GET as employeePayroll } from "@/app/api/reports/employee-payroll/route";
import { GET as employeePopularity } from "@/app/api/reports/employee-popularity/route";
import { GET as materials } from "@/app/api/reports/materials/route";
import { GET as materialsProfitloss } from "@/app/api/reports/materials-profitloss/route";
import { GET as promotions } from "@/app/api/reports/promotions/route";
import { GET as revenue } from "@/app/api/reports/revenue/route";
import { GET as serviceProfitability } from "@/app/api/reports/service-profitability/route";
import { GET as servicesPopularity } from "@/app/api/reports/services-popularity/route";
import { SALON_A, SALON_B } from "./salon-staff-harness";

// Test sprawdza logikę trasy, nie plan: salon z zakresem Pro (przełącznik planów
// wyłączony w atrapie). Zakres Basic sprawdzają testy bramek planu.
vi.mock("@/lib/plan-access", async (importOriginal) =>
  (await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(importOriginal),
);

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);

/** Chwile przekazane do operatorów porównania, w kolejności wywołań. */
const bounds = vi.hoisted(() => ({ gte: [] as Date[], lte: [] as Date[], lt: [] as Date[], gt: [] as Date[] }));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const wrap =
    <F extends (...args: never[]) => unknown>(op: keyof typeof bounds, fn: F) =>
    (...args: Parameters<F>) => {
      const value = (args as unknown[])[1];
      if (value instanceof Date) bounds[op].push(value);
      return fn(...args);
    };
  return {
    ...actual,
    gte: wrap("gte", actual.gte),
    lte: wrap("lte", actual.lte),
    lt: wrap("lt", actual.lt),
    gt: wrap("gt", actual.gt),
  };
});
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));

type Handler = (request: Request) => Promise<Response>;

/** Raporty za bramką requireReportSalon — zakres „włącznie” (gte … lte). */
const REPORTS: Record<string, Handler> = {
  cancellations,
  "employee-payroll": employeePayroll,
  "employee-popularity": employeePopularity,
  materials,
  "materials-profitloss": materialsProfitloss,
  promotions,
  revenue,
  "service-profitability": serviceProfitability,
  "services-popularity": servicesPopularity,
};

/** Trasy na getSalonContext (właściciel), też zakres „włącznie”. */
const SALON_ROUTES: Record<string, Handler> = {
  invoices,
  "finance/commissions": commissions,
};

const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

function resetBounds() {
  for (const list of Object.values(bounds)) list.length = 0;
}

function callReport(name: string, handler: Handler, query: string) {
  return handler(new Request(`http://localhost/api/reports/${name}?salonId=${SALON_A}&${query}`));
}

const CASES = [
  {
    label: "lato (+02:00)",
    day: "2026-07-07",
    start: "2026-07-06T22:00:00.000Z",
    end: "2026-07-07T21:59:59.999Z",
    nextMidnight: "2026-07-07T22:00:00.000Z",
  },
  {
    label: "29.03.2026 — zmiana na czas letni, doba 23 h",
    day: "2026-03-29",
    start: "2026-03-28T23:00:00.000Z",
    end: "2026-03-29T21:59:59.999Z",
    nextMidnight: "2026-03-29T22:00:00.000Z",
  },
  {
    label: "25.10.2026 — zmiana na czas zimowy, doba 25 h",
    day: "2026-10-25",
    start: "2026-10-24T22:00:00.000Z",
    end: "2026-10-25T22:59:59.999Z",
    nextMidnight: "2026-10-25T23:00:00.000Z",
  },
] as const;

beforeEach(() => {
  m.reset();
  resetBounds();
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("raporty: zakres dateFrom–dateTo = doba salonu", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-07-07T22:30:00Z").getDate()).toBe(7);
  });

  describe.each(Object.entries(REPORTS))("%s", (name, handler) => {
    it.each(CASES)("$label", async ({ day, start, end }) => {
      m.asOwnerOf(SALON_A);
      // Ranking bez aktywnych pracowników kończy się przed zapytaniami z datami.
      if (name === "employee-popularity") {
        m.txRows.push([{ id: "emp-1", firstName: "Anna", lastName: "Nowak", color: null }]);
      }
      const res = await callReport(name, handler, `dateFrom=${day}&dateTo=${day}`);
      expect(res.status).toBe(200);
      expect(iso(bounds.gte)).toContain(start);
      expect(iso(bounds.lte)).toContain(end);
    });
  });

  describe.each(Object.entries(SALON_ROUTES))("%s", (name, handler) => {
    it.each(CASES)("$label", async ({ day, start, end }) => {
      m.asOwnerOf(SALON_A);
      const res = await handler(new Request(`http://localhost/api/${name}?dateFrom=${day}&dateTo=${day}`));
      expect(res.status).toBe(200);
      expect(iso(bounds.gte)).toEqual([start]);
      expect(iso(bounds.lte)).toEqual([end]);
    });
  });

  it("granica doby: wizyta 23:30 w Warszawie mieści się w dniu, 00:30 następnego już nie", async () => {
    m.asOwnerOf(SALON_A);
    await callReport("revenue", revenue, "dateFrom=2026-07-07&dateTo=2026-07-07");
    const [from] = bounds.gte;
    const [to] = bounds.lte;
    const at2330 = new Date("2026-07-07T21:30:00Z");
    const next0030 = new Date("2026-07-07T22:30:00Z");
    const own0030 = new Date("2026-07-06T22:30:00Z");
    expect(at2330 >= from! && at2330 <= to!).toBe(true);
    expect(own0030 >= from! && own0030 <= to!).toBe(true);
    expect(next0030 <= to!).toBe(false);
  });

  it("pełna data z godziną w dateTo: koniec dnia salonu, w którym wypada ta chwila", async () => {
    m.asOwnerOf(SALON_A);
    // 22:30Z 06.07 to w Warszawie 07.07, 00:30.
    await callReport("revenue", revenue, "dateFrom=2026-07-06T22:30:00Z&dateTo=2026-07-06T22:30:00Z");
    expect(iso(bounds.gte)).toEqual(["2026-07-06T22:30:00.000Z"]);
    expect(iso(bounds.lte)).toEqual(["2026-07-07T21:59:59.999Z"]);
  });

  it("employee-popularity bez dat: 3 miesiące wstecz do końca dziś w kalendarzu salonu", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // wt 07.07.2026 00:30 w Warszawie; proces w UTC widzi jeszcze 06.07.
      vi.setSystemTime(new Date("2026-07-06T22:30:00Z"));
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ id: "emp-1", firstName: "Anna", lastName: "Nowak", color: null }]);
      const res = await employeePopularity(
        new Request(`http://localhost/api/reports/employee-popularity?salonId=${SALON_A}`)
      );
      expect(res.status).toBe(200);
      expect(iso(bounds.gte)).toContain("2026-04-06T22:00:00.000Z");
      expect(iso(bounds.lte)).toContain("2026-07-07T21:59:59.999Z");
      const body = (await res.json()) as { data: { filters: { dateFrom: string; dateTo: string } } };
      expect(body.data.filters).toMatchObject({ dateFrom: "2026-04-07", dateTo: "2026-07-07" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("trend dzienny: kubełek = dzień salonu, nie data UTC", () => {
  // pon 06.07 22:30Z = wt 07.07 00:30 w Warszawie; 07.07 21:30Z = 07.07 23:30.
  const AT_0030 = new Date("2026-07-06T22:30:00Z");
  const AT_2330 = new Date("2026-07-07T21:30:00Z");
  const query = "dateFrom=2026-07-07&dateTo=2026-07-07";

  it("revenue: wizyty 00:30 i 23:30 w Warszawie w jednym kubełku 2026-07-07", async () => {
    m.asOwnerOf(SALON_A);
    const row = (appointmentId: string, startTime: Date) => ({
      appointmentId,
      startTime,
      endTime: new Date(startTime.getTime() + 60 * 60 * 1000),
      serviceId: "svc-1",
      serviceName: "Strzyżenie",
      basePrice: "100.00",
      employeeId: "emp-1",
      employeeFirstName: "Anna",
      employeeLastName: "Nowak",
      clientId: "cl-1",
      clientFirstName: "Ewa",
      clientLastName: "Kowalska",
      discountAmount: null,
      depositAmount: null,
      depositPaid: false,
      paidAmount: null,
      paymentMethod: null,
    });
    m.txRows.push([row("a-0030", AT_0030), row("a-2330", AT_2330)]);
    const res = await callReport("revenue", revenue, query);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { trend: { date: string; count: number }[] } };
    expect(body.data.trend.map((t) => t.date)).toEqual(["2026-07-07"]);
    expect(body.data.trend[0]!.count).toBe(2);
  });

  it("cancellations: trend dzienny zgodny z dniem tygodnia salonu (wtorek 07.07)", async () => {
    m.asOwnerOf(SALON_A);
    const row = (appointmentId: string, startTime: Date, status: string) => ({
      appointmentId,
      startTime,
      endTime: new Date(startTime.getTime() + 60 * 60 * 1000),
      status,
      serviceId: "svc-1",
      serviceName: "Strzyżenie",
      basePrice: "100.00",
      employeeId: "emp-1",
      employeeFirstName: "Anna",
      employeeLastName: "Nowak",
    });
    m.txRows.push([row("c-0030", AT_0030, "cancelled"), row("c-2330", AT_2330, "completed")]);
    const res = await callReport("cancellations", cancellations, query);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        trend: { date: string; total: number; cancelled: number }[];
        byDayOfWeek: { dayOfWeek: number; total: number }[];
      };
    };
    expect(body.data.trend.map((t) => t.date)).toEqual(["2026-07-07"]);
    expect(body.data.trend[0]).toMatchObject({ total: 2, cancelled: 1 });
    expect(body.data.byDayOfWeek).toEqual([expect.objectContaining({ dayOfWeek: 2, total: 2 })]);
  });
});

describe("employee-occupancy: wizyty, blokady i grafik na jednym oknie [północ, następna północ)", () => {
  const EMPLOYEE = { id: "emp-1", firstName: "Anna", lastName: "Nowak", color: "#ff0000" };

  it.each(CASES)("$label", async ({ day, start, nextMidnight }) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([EMPLOYEE], [], [], []);
    const res = await callReport("employee-occupancy", employeeOccupancy, `dateFrom=${day}&dateTo=${day}`);
    expect(res.status).toBe(200);
    // Blokady: start < następna północ, koniec > północ pierwszego dnia.
    // Wizyty: start >= północ pierwszego dnia, start < następna północ.
    expect(iso(bounds.lt)).toEqual([nextMidnight, nextMidnight]);
    expect(iso(bounds.gt)).toEqual([start]);
    expect(iso(bounds.gte)).toEqual([start]);
    expect(bounds.lte).toEqual([]);
  });

  it("bez dat: od 1. dnia miesiąca salonu do dziś (31.07 23:30 w Warszawie to jeszcze lipiec)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-07-31T21:30:00Z"));
      m.asOwnerOf(SALON_A);
      m.txRows.push([EMPLOYEE], [], [], []);
      const res = await employeeOccupancy(
        new Request(`http://localhost/api/reports/employee-occupancy?salonId=${SALON_A}`)
      );
      expect(res.status).toBe(200);
      expect(iso(bounds.gte)).toEqual(["2026-06-30T22:00:00.000Z"]);
      expect(iso(bounds.lt)).toEqual(["2026-07-31T22:00:00.000Z", "2026-07-31T22:00:00.000Z"]);
      const body = (await res.json()) as { data: { filters: { dateFrom: string; dateTo: string } } };
      expect(body.data.filters).toMatchObject({ dateFrom: "2026-07-01", dateTo: "2026-07-31" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("błędny wpis grafiku (koniec po 24:00) pomija dzień z ostrzeżeniem zamiast 500", async () => {
    const { logger } = await import("@/lib/logger");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      m.asOwnerOf(SALON_A);
      m.txRows.push(
        [EMPLOYEE],
        [
          // pon 06.07 poprawny, wt 07.07 z końcem „25:00”
          { employeeId: EMPLOYEE.id, dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
          { employeeId: EMPLOYEE.id, dayOfWeek: 2, startTime: "09:00", endTime: "25:00" },
        ],
        [],
        []
      );
      const res = await callReport("employee-occupancy", employeeOccupancy, "dateFrom=2026-07-06&dateTo=2026-07-07");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: { employees: { availableHours: string }[] } };
      expect(body.data.employees[0]!.availableHours).toBe("8.0");
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Invalid work schedule"),
        expect.objectContaining({ employeeId: EMPLOYEE.id, dayKey: "2026-07-07" })
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("raporty z naprawionym zakresem — statusy bez regresji", () => {
  const ALL: Record<string, Handler> = { ...REPORTS, "employee-occupancy": employeeOccupancy };
  const query = "dateFrom=2026-07-01&dateTo=2026-07-31";

  describe.each(Object.entries(ALL))("%s", (name, handler) => {
    it("200: właściciel, zapytania tylko w salonie sesji", async () => {
      m.asOwnerOf(SALON_A);
      const res = await callReport(name, handler, query);
      expect(res.status).toBe(200);
      expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    });

    it("400: zła data, bez zapytań o dane", async () => {
      m.asOwnerOf(SALON_A);
      const res = await callReport(name, handler, "dateFrom=nie-data");
      expect(res.status).toBe(400);
      expect(m.rlsSalonIds()).toEqual([]);
    });

    it("401: bez sesji", async () => {
      m.getSession.mockResolvedValue(null);
      const res = await callReport(name, handler, query);
      expect(res.status).toBe(401);
    });

    it("403: obcy salon w zapytaniu", async () => {
      m.asOwnerOf(SALON_A);
      const res = await handler(
        new Request(`http://localhost/api/reports/${name}?salonId=${SALON_B}&${query}`)
      );
      expect(res.status).toBe(403);
      expect(m.rlsSalonIds()).toEqual([]);
    });

    it("404: konto bez salonu", async () => {
      m.signIn("client-1");
      m.ctxRows.push([], []);
      const res = await callReport(name, handler, query);
      expect(res.status).toBe(404);
    });

    it("500: błąd bazy", async () => {
      m.asOwnerOf(SALON_A);
      m.txRows.push({
        then: (_ok: unknown, fail: (e: unknown) => void) => fail(new Error("boom")),
      } as unknown as unknown[]);
      const res = await callReport(name, handler, query);
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toContain("boom");
    });
  });
});
