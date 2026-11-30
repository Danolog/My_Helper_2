import { describe, it, expect } from "vitest";
import { computeFirstSteps, pluralPl } from "@/lib/dashboard-first-steps";
import type { FirstStepsInput } from "@/lib/dashboard-first-steps";

const EMPTY_SALON: FirstStepsInput = {
  servicesCount: 0,
  employeeIds: [],
  scheduleEntriesCount: 0,
  hasAnyAppointment: false,
};

const WORKING_SALON: FirstStepsInput = {
  servicesCount: 7,
  employeeIds: ["emp-1", "emp-2"],
  scheduleEntriesCount: 10,
  hasAnyAppointment: true,
};

describe("computeFirstSteps", () => {
  it("nowy salon bez danych: 0 z 4, wszystkie kroki do zrobienia", () => {
    const progress = computeFirstSteps(EMPTY_SALON);
    expect(progress.doneCount).toBe(0);
    expect(progress.totalCount).toBe(4);
    expect(progress.isNewSalon).toBe(true);
    expect(progress.steps.map((s) => s.id)).toEqual(["services", "employees", "schedule", "booking"]);
    expect(progress.steps.every((s) => !s.done)).toBe(true);
  });

  it("działający salon: 4 z 4, nie jest nowy", () => {
    const progress = computeFirstSteps(WORKING_SALON);
    expect(progress.doneCount).toBe(4);
    expect(progress.isNewSalon).toBe(false);
  });

  it("liczy tylko zrobione kroki (usługi i pracownicy, bez grafiku i wizyt)", () => {
    const progress = computeFirstSteps({ ...EMPTY_SALON, servicesCount: 3, employeeIds: ["emp-1"] });
    expect(progress.doneCount).toBe(2);
    expect(progress.isNewSalon).toBe(true);
    const byId = Object.fromEntries(progress.steps.map((s) => [s.id, s.done]));
    expect(byId).toEqual({ services: true, employees: true, schedule: false, booking: false });
  });

  it("każdy krok prowadzi na właściwą stronę panelu", () => {
    const hrefs = Object.fromEntries(computeFirstSteps(EMPTY_SALON).steps.map((s) => [s.id, s.href]));
    expect(hrefs).toEqual({
      services: "/dashboard/services",
      employees: "/dashboard/employees",
      // bez pracownika grafik nie ma właściciela — lista pracowników
      schedule: "/dashboard/employees",
      booking: "/dashboard/settings/booking-link",
    });
  });

  it("grafik prowadzi do grafiku pierwszego pracownika", () => {
    const schedule = computeFirstSteps({ ...EMPTY_SALON, employeeIds: ["emp 1/x", "emp-2"] }).steps.find(
      (s) => s.id === "schedule",
    );
    expect(schedule?.href).toBe("/dashboard/employees/emp%201%2Fx/schedule");
  });

  it("opisy z liczbami odmieniają się po polsku", () => {
    const texts = (servicesCount: number, employees: number) => {
      const steps = computeFirstSteps({
        ...EMPTY_SALON,
        servicesCount,
        employeeIds: Array.from({ length: employees }, (_, i) => `emp-${i}`),
      }).steps;
      return [steps[0]?.description, steps[1]?.description];
    };
    expect(texts(1, 1)).toEqual(["Masz 1 usługę w cenniku.", "W zespole jest 1 osoba."]);
    expect(texts(3, 2)).toEqual(["Masz 3 usługi w cenniku.", "W zespole są 2 osoby."]);
    expect(texts(12, 5)).toEqual(["Masz 12 usług w cenniku.", "W zespole jest 5 osób."]);
  });

  it("ujemna liczba usług (błędne dane) liczy się jak zero", () => {
    const progress = computeFirstSteps({ ...EMPTY_SALON, servicesCount: -1 });
    expect(progress.steps[0]?.done).toBe(false);
  });
});

describe("pluralPl", () => {
  it.each([
    [1, "usługa"],
    [2, "usługi"],
    [4, "usługi"],
    [5, "usług"],
    [12, "usług"],
    [14, "usług"],
    [22, "usługi"],
    [25, "usług"],
    [0, "usług"],
  ])("%i → %s", (count, expected) => {
    expect(pluralPl(count, "usługa", "usługi", "usług")).toBe(expected);
  });
});
