/**
 * Raporty porównawcze (monthly-comparison, yearly-comparison) w kalendarzu
 * salonu przy procesie w UTC (Cloud Run). Wcześniej granice miesiąca i roku
 * liczyło `new Date(y, m, d)` procesu (północ UTC = 01:00/02:00 w Warszawie),
 * a kubełek miesiąca `getMonth()` procesu — wizyta 1. dnia miesiąca przed
 * 01:00/02:00 czasu salonu trafiała do miesiąca poprzedniego.
 *
 * Przez prawdziwą bramkę (salon-context + forSalon), mockowane tylko krawędzie
 * z salon-staff-harness.ts. Operatory drizzle są opakowane, żeby odczytać
 * chwile przekazane do warunków `gte/lte`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as monthlyComparison } from "@/app/api/reports/monthly-comparison/route";
import { GET as yearlyComparison } from "@/app/api/reports/yearly-comparison/route";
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
const bounds = vi.hoisted(() => ({ gte: [] as Date[], lte: [] as Date[] }));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const wrap =
    <F extends (...args: never[]) => unknown>(op: keyof typeof bounds, fn: F) =>
    (...args: Parameters<F>) => {
      const value = (args as unknown[])[1];
      if (value instanceof Date) bounds[op].push(value);
      return fn(...args);
    };
  return { ...actual, gte: wrap("gte", actual.gte), lte: wrap("lte", actual.lte) };
});
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

type Handler = (request: Request) => Promise<Response>;

const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

function call(name: string, handler: Handler, query: string, salonId: string = SALON_A) {
  return handler(new Request(`http://localhost/api/reports/${name}?salonId=${salonId}&${query}`));
}

/** Wynik zapytania trasy, który odrzuca dopiero przy odczycie (bez wiszącej obietnicy). */
const failingRows = { then: (_: unknown, reject: (e: Error) => void) => reject(new Error("DB failure")) };

/** Wiersz wizyty z kształtem zapytań obu raportów. */
function appt(startIso: string, clientId = "cl-1") {
  return {
    appointmentId: `a-${startIso}`,
    startTime: new Date(startIso),
    clientId,
    serviceId: "svc-1",
    serviceName: "Strzyżenie",
    basePrice: "100.00",
    employeeId: "emp-1",
    employeeFirstName: "Anna",
    employeeLastName: "Nowak",
    discountAmount: null,
  };
}

beforeEach(() => {
  m.reset();
  bounds.gte.length = 0;
  bounds.lte.length = 0;
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("monthly-comparison: granice miesiąca = północ salonu", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date(2026, 2, 1).toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("marzec (zmiana na czas letni 29.03) i październik (zmiana na zimowy 25.10)", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call("monthly-comparison", monthlyComparison, "month1=2026-03&month2=2026-10");
    expect(res.status).toBe(200);
    // 1.03 00:00 CET; 1.04 00:00 CEST − 1 ms.
    expect(iso(bounds.gte)).toContain("2026-02-28T23:00:00.000Z");
    expect(iso(bounds.lte)).toContain("2026-03-31T21:59:59.999Z");
    // 1.10 00:00 CEST; 1.11 00:00 CET − 1 ms.
    expect(iso(bounds.gte)).toContain("2026-09-30T22:00:00.000Z");
    expect(iso(bounds.lte)).toContain("2026-10-31T22:59:59.999Z");
  });

  it("styczeń–grudzień: przejście roku w czasie zimowym", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call("monthly-comparison", monthlyComparison, "month1=2026-12&month2=2027-01");
    expect(res.status).toBe(200);
    expect(iso(bounds.gte)).toEqual(expect.arrayContaining(["2026-11-30T23:00:00.000Z", "2026-12-31T23:00:00.000Z"]));
    expect(iso(bounds.lte)).toEqual(expect.arrayContaining(["2026-12-31T22:59:59.999Z", "2027-01-31T22:59:59.999Z"]));
  });

  it("granica doby: pierwsza wizyta 1.04 00:30 w Warszawie to nowa klientka kwietnia, nie marca", async () => {
    m.asOwnerOf(SALON_A);
    // 31.03 22:30Z = 1.04 00:30 CEST; proces w UTC widzi jeszcze 31.03.
    const first = "2026-03-31T22:30:00Z";
    m.txRows.push([{ clientId: "cl-1", firstDate: new Date(first) }]);
    // Ten sam wiersz dla każdego z czterech zapytań (wizyty i odwołania obu miesięcy).
    for (let i = 0; i < 4; i++) m.txRows.push([appt(first)]);
    const res = await call("monthly-comparison", monthlyComparison, "month1=2026-03&month2=2026-04");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { month1: { metrics: { newClients: number } }; month2: { metrics: { newClients: number } } };
    };
    expect(body.data.month1.metrics.newClients).toBe(0);
    expect(body.data.month2.metrics.newClients).toBe(1);
  });
});

describe("yearly-comparison: granice roku i kubełek miesiąca w kalendarzu salonu", () => {
  it("rok 2025 i 2026: od północy 1.01 do ostatniej ms 31.12 w Warszawie", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call("yearly-comparison", yearlyComparison, "year1=2025&year2=2026");
    expect(res.status).toBe(200);
    expect(iso(bounds.gte)).toEqual(expect.arrayContaining(["2024-12-31T23:00:00.000Z", "2025-12-31T23:00:00.000Z"]));
    expect(iso(bounds.lte)).toEqual(expect.arrayContaining(["2025-12-31T22:59:59.999Z", "2026-12-31T22:59:59.999Z"]));
  });

  it("wizyty przy granicy miesiąca, w dni zmiany czasu i 23:30 trafiają do miesiąca salonu", async () => {
    m.asOwnerOf(SALON_A);
    const rows = [
      appt("2025-12-31T23:30:00Z"), // 1.01.2026 00:30 CET → styczeń
      appt("2026-03-29T01:30:00Z"), // 29.03 03:30 CEST (zmiana czasu) → marzec
      appt("2026-03-31T21:30:00Z"), // 31.03 23:30 CEST → marzec
      appt("2026-03-31T22:30:00Z"), // 1.04 00:30 CEST → kwiecień
      appt("2026-10-25T01:30:00Z"), // 25.10 02:30 CET (zmiana czasu) → październik
      appt("2026-10-31T23:00:00Z"), // 1.11 00:00 CET → listopad
    ];
    m.txRows.push([]); // pierwsze wizyty klientek
    // Ten sam rok po obu stronach: każde z czterech zapytań dostaje te wiersze.
    for (let i = 0; i < 4; i++) m.txRows.push(rows);
    const res = await call("yearly-comparison", yearlyComparison, "year1=2026&year2=2026");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { year1: { metrics: { monthlyBreakdown: { month: number; appointments: number; cancellations: number }[] } } };
    };
    const perMonth = Object.fromEntries(
      body.data.year1.metrics.monthlyBreakdown.map((e) => [e.month, e.appointments])
    );
    expect(perMonth).toEqual({ 1: 1, 2: 0, 3: 2, 4: 1, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 1, 11: 1, 12: 0 });
    const cancellationsPerMonth = body.data.year1.metrics.monthlyBreakdown.map((e) => e.cancellations);
    expect(cancellationsPerMonth).toEqual([1, 0, 2, 1, 0, 0, 0, 0, 0, 1, 1, 0]);
  });
});

describe.each([
  ["monthly-comparison", monthlyComparison as Handler, "month1=2026-09&month2=2026-10", "month1=2026-13&month2=2026-10"],
  ["yearly-comparison", yearlyComparison as Handler, "year1=2025&year2=2026", "year1=1999&year2=2026"],
])("%s: statusy bez regresji", (name, handler, validQuery, invalidQuery) => {
  it("200 dla właściciela, zapytania tylko w salonie z sesji", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(name, handler, validQuery);
    expect(res.status).toBe(200);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("400 dla złego parametru okresu", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(name, handler, invalidQuery);
    expect(res.status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("400 bez parametrów okresu", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(name, handler, "");
    expect(res.status).toBe(400);
  });

  it("401 bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await call(name, handler, validQuery);
    expect(res.status).toBe(401);
  });

  it("403 dla salonu innego niż salon sesji", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(name, handler, validQuery, SALON_B);
    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404 dla konta bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    const res = await call(name, handler, validQuery);
    expect(res.status).toBe(404);
  });

  it("500 przy błędzie bazy", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(failingRows as unknown as unknown[]);
    const res = await call(name, handler, validQuery);
    expect(res.status).toBe(500);
    const body = (await res.json()) as { success: boolean };
    expect(body.success).toBe(false);
  });
});
