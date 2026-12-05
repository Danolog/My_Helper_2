/**
 * Ekran 2 kreatora 4.0 — czyste funkcje (`src/lib/onboarding/wizard-hours.ts`):
 * mapowanie dni ekran ↔ API, lista godzin co 15 min, normalizacja godzin,
 * tydzień z zapisanego grafiku, „Skopiuj poniedziałek”, walidacja tygodnia,
 * imię konta → imię i nazwisko, wybór wykonawcy (nie recepcja, L8).
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEDULE as PANEL_DEFAULT_SCHEDULE } from "@/app/dashboard/employees/[id]/schedule/_hooks/use-schedule-data";
import { NON_PROVIDER_ROLES } from "@/lib/server/service-assignments";
import {
  SCREEN_DAY_ORDER,
  TIME_OPTIONS,
  checkWeek,
  copyMondayToWorkdays,
  dayOfWeekForRow,
  defaultWeek,
  normalizeTime,
  pickWizardProvider,
  schedulesPayload,
  splitAccountName,
  timeOptionsWith,
  weekFromSchedule,
  type WizardEmployee,
} from "@/lib/onboarding/wizard-hours";
import { NON_PROVIDER_ROLES as SHARED_NON_PROVIDER_ROLES, isServiceProviderRole } from "@/lib/employee-roles";
import { DEFAULT_SCHEDULE } from "@/lib/work-schedule-defaults";

describe("mapowanie dni: ekran pn–nd, API 0 = niedziela", () => {
  it("wiersz 0 = poniedziałek (1) … wiersz 6 = niedziela (0)", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(dayOfWeekForRow)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(SCREEN_DAY_ORDER).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });

  it("zgadza się z Date.getDay() (5 stycznia 2026 to poniedziałek)", () => {
    const monday = new Date(2026, 0, 5);
    for (let row = 0; row < 7; row++) {
      const day = new Date(monday);
      day.setDate(monday.getDate() + row);
      expect(dayOfWeekForRow(row)).toBe(day.getDay());
    }
  });
});

describe("domyślny tydzień", () => {
  it("jedna kopia: panel i kreator biorą ten sam obiekt", () => {
    expect(PANEL_DEFAULT_SCHEDULE).toBe(DEFAULT_SCHEDULE);
  });

  it("pn–pt 9–17, sob 9–14, nd wolne — w kolejności ekranu", () => {
    expect(defaultWeek()).toEqual([
      { dayOfWeek: 1, startTime: "09:00", endTime: "17:00", isDayOff: false },
      { dayOfWeek: 2, startTime: "09:00", endTime: "17:00", isDayOff: false },
      { dayOfWeek: 3, startTime: "09:00", endTime: "17:00", isDayOff: false },
      { dayOfWeek: 4, startTime: "09:00", endTime: "17:00", isDayOff: false },
      { dayOfWeek: 5, startTime: "09:00", endTime: "17:00", isDayOff: false },
      { dayOfWeek: 6, startTime: "09:00", endTime: "14:00", isDayOff: false },
      { dayOfWeek: 0, startTime: "09:00", endTime: "17:00", isDayOff: true },
    ]);
  });

  it("kopia: zmiana tygodnia ekranu nie zmienia DEFAULT_SCHEDULE", () => {
    const week = defaultWeek();
    week[0]!.startTime = "10:00";
    expect(DEFAULT_SCHEDULE.find((d) => d.dayOfWeek === 1)?.startTime).toBe("09:00");
  });
});

describe("lista godzin", () => {
  it("6:00–22:00 co 15 minut", () => {
    expect(TIME_OPTIONS[0]).toBe("06:00");
    expect(TIME_OPTIONS[1]).toBe("06:15");
    expect(TIME_OPTIONS.at(-1)).toBe("22:00");
    expect(TIME_OPTIONS).toHaveLength(65);
  });

  it("godzina spoza listy (z panelu) trafia na swoje miejsce; z listy — bez zmian", () => {
    expect(timeOptionsWith("09:00")).toBe(TIME_OPTIONS);
    const withEarly = timeOptionsWith("05:30");
    expect(withEarly[0]).toBe("05:30");
    expect(withEarly).toHaveLength(66);
    expect(timeOptionsWith("09:10").indexOf("09:10")).toBe(TIME_OPTIONS.indexOf("09:00") + 1);
  });

  it("wartość niepoprawna nie trafia na listę", () => {
    expect(timeOptionsWith("abc")).toBe(TIME_OPTIONS);
  });
});

describe("normalizeTime", () => {
  it.each([
    ["9:00", "09:00"],
    ["09:00", "09:00"],
    ["09:00:00", "09:00"],
    [" 17:30 ", "17:30"],
    ["0:00", "00:00"],
  ])("%s → %s", (input, output) => {
    expect(normalizeTime(input)).toBe(output);
  });

  it.each(["", "24:00", "12:60", "9", "ab:cd", null, undefined])("%s → null", (input) => {
    expect(normalizeTime(input)).toBeNull();
  });
});

describe("tydzień z zapisanego grafiku", () => {
  it("brak wierszy → domyślny tydzień", () => {
    expect(weekFromSchedule([])).toEqual(defaultWeek());
  });

  it("dzień bez wiersza → wolny; godziny z bazy (HH:MM:SS) → HH:MM", () => {
    const week = weekFromSchedule([
      { dayOfWeek: 1, startTime: "10:00:00", endTime: "18:00:00" },
      { dayOfWeek: 0, startTime: "11:00", endTime: "15:00" },
    ]);
    expect(week[0]).toEqual({ dayOfWeek: 1, startTime: "10:00", endTime: "18:00", isDayOff: false });
    expect(week[1]).toEqual({ dayOfWeek: 2, startTime: "09:00", endTime: "17:00", isDayOff: true });
    expect(week[6]).toEqual({ dayOfWeek: 0, startTime: "11:00", endTime: "15:00", isDayOff: false });
  });

  it("nieczytelna godzina → domyślna", () => {
    const week = weekFromSchedule([{ dayOfWeek: 6, startTime: null, endTime: "zła" }]);
    expect(week[5]).toEqual({ dayOfWeek: 6, startTime: "09:00", endTime: "14:00", isDayOff: false });
  });
});

describe("„Skopiuj poniedziałek na pozostałe dni pracy”", () => {
  it("godziny poniedziałku trafiają do dni pracujących, dni wolne zostają wolne", () => {
    const week = defaultWeek().map((d) => (d.dayOfWeek === 1 ? { ...d, startTime: "10:00", endTime: "19:00" } : d));
    const copied = copyMondayToWorkdays(week);
    for (const day of copied) {
      if (day.dayOfWeek === 0) {
        expect(day).toEqual({ dayOfWeek: 0, startTime: "09:00", endTime: "17:00", isDayOff: true });
      } else {
        expect(day).toMatchObject({ startTime: "10:00", endTime: "19:00", isDayOff: false });
      }
    }
  });

  it("poniedziałek wolny → tydzień bez zmian", () => {
    const week = defaultWeek().map((d) => (d.dayOfWeek === 1 ? { ...d, isDayOff: true } : d));
    expect(copyMondayToWorkdays(week)).toBe(week);
  });
});

describe("walidacja tygodnia", () => {
  it("domyślny tydzień jest poprawny", () => {
    expect(checkWeek(defaultWeek())).toEqual({ endNotAfterStart: [], noWorkingDay: false });
  });

  it("„do” równe albo wcześniejsze niż „od” w dniu pracującym → błąd tego dnia", () => {
    const week = defaultWeek().map((d) => {
      if (d.dayOfWeek === 2) return { ...d, endTime: "09:00" };
      if (d.dayOfWeek === 6) return { ...d, startTime: "15:00" };
      return d;
    });
    expect(checkWeek(week).endNotAfterStart).toEqual([2, 6]);
  });

  it("zły zakres w dniu wolnym nie jest błędem", () => {
    const week = defaultWeek().map((d) => (d.dayOfWeek === 0 ? { ...d, endTime: "08:00" } : d));
    expect(checkWeek(week).endNotAfterStart).toEqual([]);
  });

  it("wszystkie dni wolne → brak dnia pracy", () => {
    const week = defaultWeek().map((d) => ({ ...d, isDayOff: true }));
    expect(checkWeek(week)).toEqual({ endNotAfterStart: [], noWorkingDay: true });
  });

  it("treść żądania: 7 dni z godzinami i dniem wolnym", () => {
    const payload = schedulesPayload(defaultWeek());
    expect(payload).toHaveLength(7);
    expect(new Set(payload.map((d) => d.dayOfWeek)).size).toBe(7);
    expect(payload.find((d) => d.dayOfWeek === 0)).toEqual({
      dayOfWeek: 0,
      startTime: "09:00",
      endTime: "17:00",
      isDayOff: true,
    });
  });
});

describe("imię konta → osoba", () => {
  it("dwa słowa i więcej: pierwsze to imię, reszta nazwisko", () => {
    expect(splitAccountName("Anna Kowalska")).toEqual({ firstName: "Anna", lastName: "Kowalska", complete: true });
    expect(splitAccountName("  Anna   Maria  Nowak-Kowalska ")).toEqual({
      firstName: "Anna",
      lastName: "Maria Nowak-Kowalska",
      complete: true,
    });
  });

  it.each([
    ["Anna", "Anna"],
    ["", ""],
    ["   ", ""],
  ])("„%s”: niekompletne (pola rozwinięte)", (name, first) => {
    expect(splitAccountName(name)).toEqual({ firstName: first, lastName: "", complete: false });
  });

  it("brak imienia w sesji", () => {
    expect(splitAccountName(undefined).complete).toBe(false);
    expect(splitAccountName(null).complete).toBe(false);
  });
});

describe("wybór wykonawcy (L8)", () => {
  const person = (id: string, role: string | null, extra: Partial<WizardEmployee> = {}): WizardEmployee => ({
    id,
    firstName: id,
    lastName: "X",
    role,
    isActive: true,
    userId: null,
    ...extra,
  });

  it("role recepcji z jednego modułu (trasa i kreator)", () => {
    expect(NON_PROVIDER_ROLES).toBe(SHARED_NON_PROVIDER_ROLES);
    expect(isServiceProviderRole("reception")).toBe(false);
    expect(isServiceProviderRole("receptionist")).toBe(false);
    expect(isServiceProviderRole("employee")).toBe(true);
    expect(isServiceProviderRole(null)).toBe(true);
  });

  it("brak pracowników → null (kreator zakłada wykonawcę)", () => {
    expect(pickWizardProvider([], "user-1")).toBeNull();
  });

  it("sama recepcja → null, nie „pierwszy z listy”", () => {
    expect(pickWizardProvider([person("r1", "reception"), person("r2", "receptionist")], "user-1")).toBeNull();
  });

  it("recepcja przed wykonawcą → wykonawca", () => {
    expect(pickWizardProvider([person("r1", "reception"), person("e1", "employee")], null)?.id).toBe("e1");
  });

  it("nieaktywny wykonawca się nie liczy", () => {
    expect(pickWizardProvider([person("e1", "employee", { isActive: false })], null)).toBeNull();
  });

  it("pierwszeństwo: osoba z kontem zalogowanej właścicielki", () => {
    const employees = [person("e1", "employee"), person("e2", "owner", { userId: "user-1" })];
    expect(pickWizardProvider(employees, "user-1")?.id).toBe("e2");
    expect(pickWizardProvider(employees, "user-2")?.id).toBe("e1");
  });
});
