/**
 * Raport obłożenia pracowników: godziny grafiku to czas salonu (Europe/Warsaw),
 * a blokady to chwile w bazie. Proces serwera działa w UTC (Cloud Run), więc
 * test też — grafik 09:00–17:00 to latem 07:00Z–15:00Z, zimą 08:00Z–16:00Z.
 *
 * Przez prawdziwą bramkę (salon-context + forSalon) — mockowane tylko krawędzie
 * (sesja, db, granty) z salon-staff-harness.ts. Kolejność zapytań trasy w
 * `txRows`: pracownicy, grafiki, blokady, wizyty.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/reports/employee-occupancy/route";
import { SALON_A, SALON_B } from "./salon-staff-harness";

// Test sprawdza logikę trasy, nie plan: salon z zakresem Pro (przełącznik planów
// wyłączony w atrapie). Zakres Basic sprawdzają testy bramek planu.
vi.mock("@/lib/plan-access", async (importOriginal) =>
  (await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(importOriginal),
);

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));

const EMPLOYEE = { id: "emp-1", firstName: "Anna", lastName: "Nowak", color: "#ff0000" };

interface Schedule {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

interface OccupancyBody {
  success: boolean;
  data: {
    employees: { employeeId: string; availableHours: string; appointmentHours: string }[];
    summary: { totalEmployees: number; totalAvailableHours: string };
    filters: { salonId: string; dateFrom: string; dateTo: string };
  };
}

function block(startIso: string, endIso: string) {
  return {
    employeeId: EMPLOYEE.id,
    startTime: new Date(startIso),
    endTime: new Date(endIso),
    blockType: "break",
  };
}

function call(query: string) {
  return GET(new Request(`http://localhost/api/reports/employee-occupancy?${query}`));
}

/** Raport dla jednego pracownika z podanym grafikiem i blokadami. */
async function availableHours(
  dateFrom: string,
  dateTo: string,
  schedules: Schedule[],
  blocks: ReturnType<typeof block>[] = []
): Promise<string> {
  m.asOwnerOf(SALON_A);
  m.txRows.push(
    [EMPLOYEE],
    schedules.map((s) => ({ employeeId: EMPLOYEE.id, ...s })),
    blocks,
    []
  );
  const res = await call(`salonId=${SALON_A}&dateFrom=${dateFrom}&dateTo=${dateTo}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as OccupancyBody;
  expect(body.data.employees).toHaveLength(1);
  return body.data.employees[0]!.availableHours;
}

const NINE_TO_FIVE = (dayOfWeek: number): Schedule => ({
  dayOfWeek,
  startTime: "09:00",
  endTime: "17:00",
});

describe("GET /api/reports/employee-occupancy — grafik w czasie salonu przy procesie w UTC", () => {
  beforeEach(() => {
    m.reset();
    vi.stubEnv("TZ", "UTC");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-07-07T07:00:00Z").getHours()).toBe(7);
  });

  it("lato: blokada 09:00–11:00 czasu salonu odejmuje 2 h od grafiku 09:00–17:00", async () => {
    // wtorek 07.07.2026; przed poprawką grafik liczył się jako 09:00Z–17:00Z i blokada nie trafiała
    const hours = await availableHours("2026-07-07", "2026-07-07", [NINE_TO_FIVE(2)], [
      block("2026-07-07T07:00:00Z", "2026-07-07T09:00:00Z"),
    ]);
    expect(hours).toBe("6.0");
  });

  it("blokada poza grafikiem salonu (17:00–19:00 Warszawa) nie odejmuje nic", async () => {
    // przed poprawką 15:00Z–17:00Z leżało w „grafiku” 09:00Z–17:00Z i zabierało 2 h
    const hours = await availableHours("2026-07-07", "2026-07-07", [NINE_TO_FIVE(2)], [
      block("2026-07-07T15:00:00Z", "2026-07-07T17:00:00Z"),
    ]);
    expect(hours).toBe("8.0");
  });

  it("dzień zmiany na czas letni (niedziela 29.03.2026): grafik w CEST", async () => {
    // 09:00–10:00 CEST = 07:00Z–08:00Z; skrót „północ + 9 h” dałby 08:00Z i blokadę pominął
    const hours = await availableHours("2026-03-29", "2026-03-29", [NINE_TO_FIVE(0)], [
      block("2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z"),
    ]);
    expect(hours).toBe("7.0");
  });

  it("dzień zmiany na czas zimowy (niedziela 25.10.2026): grafik w CET", async () => {
    // 09:00–10:00 CET = 08:00Z–09:00Z, 16:30–17:00 CET = 15:30Z–16:00Z
    const hours = await availableHours("2026-10-25", "2026-10-25", [NINE_TO_FIVE(0)], [
      block("2026-10-25T08:00:00Z", "2026-10-25T09:00:00Z"),
      block("2026-10-25T15:30:00Z", "2026-10-25T16:00:00Z"),
    ]);
    expect(hours).toBe("6.5");
  });

  it("granica doby: blokada od poniedziałku 23:30 do wtorku 10:30 zabiera początek wtorku", async () => {
    // pon 06.07 23:30 Warszawa = 21:30Z; wt 07.07 10:30 Warszawa = 08:30Z; grafik wt 10:00–12:00
    const hours = await availableHours(
      "2026-07-07",
      "2026-07-07",
      [
        { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
        { dayOfWeek: 2, startTime: "10:00", endTime: "12:00" },
      ],
      [block("2026-07-06T21:30:00Z", "2026-07-07T08:30:00Z")]
    );
    expect(hours).toBe("1.5");
  });

  it("zakres kilku dni: każdy dzień salonu raz, dzień tygodnia z kalendarza salonu", async () => {
    // pon 06.07 – nd 12.07.2026, grafik pon–pt 09:00–17:00 → 5 × 8 h
    const hours = await availableHours(
      "2026-07-06",
      "2026-07-12",
      [1, 2, 3, 4, 5].map(NINE_TO_FIVE)
    );
    expect(hours).toBe("40.0");
  });

  it("zakres przez zmianę czasu (28.03–30.03.2026): grafik 8 h każdego dnia", async () => {
    const hours = await availableHours(
      "2026-03-28",
      "2026-03-30",
      [6, 0, 1].map(NINE_TO_FIVE)
    );
    expect(hours).toBe("24.0");
  });

  it("filters w odpowiedzi bez zmian kształtu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([EMPLOYEE], [], [], []);
    const res = await call(`salonId=${SALON_A}&dateFrom=2026-07-01&dateTo=2026-07-31`);
    const body = (await res.json()) as OccupancyBody;
    expect(body.data.filters).toEqual({ salonId: SALON_A, dateFrom: "2026-07-01", dateTo: "2026-07-31" });
    expect(body.data.summary.totalEmployees).toBe(1);
    expect(body.data.employees[0]).toMatchObject({ employeeId: EMPLOYEE.id, availableHours: "0.0" });
  });
});

describe("GET /api/reports/employee-occupancy — statusy", () => {
  const query = `salonId=${SALON_A}&dateFrom=2026-07-01&dateTo=2026-07-31`;

  beforeEach(() => {
    m.reset();
    vi.stubEnv("TZ", "UTC");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("200: właściciel, zapytania przez forSalon salonu sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([EMPLOYEE], [NINE_TO_FIVE(2)].map((s) => ({ employeeId: EMPLOYEE.id, ...s })), [], []);
    const res = await call(query);
    expect(res.status).toBe(200);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: brak aktywnych pracowników → pusty raport", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    const res = await call(query);
    expect(res.status).toBe(200);
    const body = (await res.json()) as OccupancyBody;
    expect(body.data.employees).toEqual([]);
  });

  it("200: CSV", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([EMPLOYEE], [], [], []);
    const res = await call(`${query}&format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
  });

  it("400: zła data", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(`salonId=${SALON_A}&dateFrom=nie-data`);
    expect(res.status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("401: bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await call(query);
    expect(res.status).toBe(401);
  });

  it("403: obcy salon w zapytaniu", async () => {
    m.asOwnerOf(SALON_A);
    const res = await call(`salonId=${SALON_B}&dateFrom=2026-07-01&dateTo=2026-07-31`);
    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    const res = await call(query);
    expect(res.status).toBe(404);
  });

  it("500: błąd bazy bez szczegółów", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push({
      then: (_ok: unknown, fail: (e: unknown) => void) => fail(new Error("boom")),
    } as unknown as unknown[]);
    const res = await call(query);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      success: false,
      error: "Failed to generate employee occupancy report",
    });
  });
});
