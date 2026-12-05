/**
 * Kreator 4.0 — ekran startowy `/dashboard/start` z danych API
 * (`wizard-start-step.ts`): brak grafiku → 2, brak usług → 3, reszta → 4;
 * znacznik „Gotowe” w adresie; błąd odczytu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasReadyMarker, loadWizardStartFacts, wizardStartStep } from "@/lib/onboarding/wizard-start-step";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const EMPLOYEE = { id: "emp-1", firstName: "Ewa", lastName: "Nowak", role: "employee", isActive: true, userId: "user-1" };
const RECEPTION = { id: "rec-1", firstName: "Ola", lastName: "R", role: "reception", isActive: true, userId: null };

interface Stub {
  employees?: unknown[];
  services?: unknown[];
  schedule?: unknown[];
  status?: Partial<Record<"employees" | "services" | "schedule", number>>;
}

function stub({ employees = [], services = [], schedule = [], status = {} }: Stub = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/employees") return json({ success: true, data: employees }, status.employees ?? 200);
    if (url === "/api/services") return json({ success: true, data: services }, status.services ?? 200);
    if (url.startsWith("/api/work-schedules?employeeId=")) {
      return json({ success: true, data: schedule }, status.schedule ?? 200);
    }
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

const WEEKDAY = [{ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }];
const SERVICE = [{ id: "s1", name: "Manicure" }];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("wizardStartStep", () => {
  it.each([
    [{ hasSchedule: false, hasServices: false }, false, 2],
    [{ hasSchedule: false, hasServices: true }, false, 2],
    [{ hasSchedule: true, hasServices: false }, false, 3],
    [{ hasSchedule: true, hasServices: true }, false, 4],
    // Odświeżenie na „Gotowe” po pominięciu godzin zostaje na „Gotowe”.
    [{ hasSchedule: false, hasServices: true }, true, 4],
    // Znacznik bez usług nie działa: „Gotowe” wymaga usług.
    [{ hasSchedule: true, hasServices: false }, true, 3],
    [{ hasSchedule: false, hasServices: false }, true, 2],
  ] as const)("%o, znacznik %s → ekran %s", (facts, resume, step) => {
    expect(wizardStartStep(facts, resume)).toBe(step);
  });
});

describe("hasReadyMarker", () => {
  it.each([
    ["?krok=gotowe", true],
    ["?a=1&krok=gotowe", true],
    ["?krok=uslugi", false],
    ["", false],
  ])("%j → %s", (search, expected) => {
    expect(hasReadyMarker(search)).toBe(expected);
  });
});

describe("loadWizardStartFacts — dane API", () => {
  it("bez wykonawcy (sama recepcja) → bez grafiku, bez zapytania o grafik → ekran 2", async () => {
    stub({ employees: [RECEPTION] });
    const facts = await loadWizardStartFacts("user-1");
    expect(facts).toEqual({ hasSchedule: false, hasServices: false });
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/work-schedules"), undefined);
    expect(wizardStartStep(facts)).toBe(2);
  });

  it("wykonawca z grafikiem, bez usług → ekran 3", async () => {
    stub({ employees: [RECEPTION, EMPLOYEE], schedule: WEEKDAY });
    const facts = await loadWizardStartFacts("user-1");
    expect(facts).toEqual({ hasSchedule: true, hasServices: false });
    expect(fetchMock).toHaveBeenCalledWith("/api/work-schedules?employeeId=emp-1", undefined);
    expect(wizardStartStep(facts)).toBe(3);
  });

  it("wykonawca z pustym grafikiem i z usługami → ekran 2", async () => {
    stub({ employees: [EMPLOYEE], services: SERVICE });
    const facts = await loadWizardStartFacts("user-1");
    expect(facts).toEqual({ hasSchedule: false, hasServices: true });
    expect(wizardStartStep(facts)).toBe(2);
  });

  it("grafik i usługi → ekran 4", async () => {
    stub({ employees: [EMPLOYEE], services: SERVICE, schedule: WEEKDAY });
    expect(wizardStartStep(await loadWizardStartFacts("user-1"))).toBe(4);
  });

  it("sygnał przerwania trafia do zapytań", async () => {
    stub();
    const controller = new AbortController();
    await loadWizardStartFacts(null, controller.signal);
    expect(fetchMock).toHaveBeenCalledWith("/api/employees", { signal: controller.signal });
    expect(fetchMock).toHaveBeenCalledWith("/api/services", { signal: controller.signal });
  });

  it.each([
    ["employees 500", { employees: 500 }],
    ["services 403", { services: 403 }],
    ["work-schedules 404", { schedule: 404 }],
  ] as const)("błąd odczytu (%s) → wyjątek", async (_label, status) => {
    stub({ employees: [EMPLOYEE], status });
    await expect(loadWizardStartFacts("user-1")).rejects.toThrow();
  });

  it("brak sieci → wyjątek", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(loadWizardStartFacts("user-1")).rejects.toThrow("Failed to fetch");
  });
});
