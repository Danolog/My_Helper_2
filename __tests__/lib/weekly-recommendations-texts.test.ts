/**
 * Teksty rekomendacji tygodniowych: polskie znaki w nazwach dni i zdaniach
 * oraz odmiana liczebników (1 wizyta / 2–4 wizyty / 5+ wizyt, także 22 i 12).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  weekRows: [] as unknown[],
  schedules: [] as Array<{ employeeId: string; dayOfWeek: number; startTime: string; endTime: string }>,
}));

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({
    raw: (fn: (tx: unknown) => unknown) => {
      const tx = {
        select: (fields?: Record<string, unknown>) => {
          const isWeekAppointments =
            !!fields && "appointmentId" in fields && "serviceDuration" in fields && "clientFirstName" in fields;
          const isWorkSchedules =
            !!fields && "dayOfWeek" in fields && "startTime" in fields && !("appointmentId" in fields);
          const chain: Record<string, unknown> = {};
          for (const step of ["from", "innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit"]) {
            chain[step] = () => chain;
          }
          const rows = isWeekAppointments ? m.weekRows : isWorkSchedules ? m.schedules : [];
          chain.then = (resolve: (r: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve([...rows]).then(resolve, reject);
          return chain;
        },
      };
      return fn(tx);
    },
  }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { generateWeeklyRecommendations } from "@/lib/ai/business/weekly-recommendations";

function appt(id: string, startIso: string) {
  const startTime = new Date(startIso);
  return {
    appointmentId: id,
    startTime,
    endTime: new Date(startTime.getTime() + 30 * 60_000),
    status: "confirmed",
    clientId: `client-${id}`,
    clientFirstName: "Ewa",
    clientLastName: "Kowalska",
    employeeId: "emp-1",
    employeeFirstName: "Anna",
    employeeLastName: "Nowak",
    serviceName: "Strzyżenie",
    servicePrice: "100.00",
    serviceDuration: 30,
  };
}

/** n wizyt w czwartek 09.07.2026 o 10:00 w Warszawie (tydzień wt 07.07 – pn 13.07). */
function thursdayAppointments(n: number) {
  return Array.from({ length: n }, (_, i) => appt(`a${i}`, "2026-07-09T08:00:00Z"));
}

async function overview() {
  const result = await generateWeeklyRecommendations("salon-1");
  const rec = result.recommendations.find((r) => r.id === "week-overview");
  expect(rec).toBeDefined();
  return rec!;
}

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  // pon 06.07.2026, 12:00 w Warszawie → przyszły tydzień wt 07.07 – pn 13.07
  vi.setSystemTime(new Date("2026-07-06T10:00:00Z"));
  m.weekRows.length = 0;
  m.schedules.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("rekomendacje tygodniowe — odmiana liczebników", () => {
  it.each([
    [1, "1 wizyta zaplanowana na przyszły tydzień", "zaplanowano 1 wizytę", "(1 wizyta)."],
    [2, "2 wizyty zaplanowane na przyszły tydzień", "zaplanowano 2 wizyty", "(2 wizyty)."],
    [5, "5 wizyt zaplanowanych na przyszły tydzień", "zaplanowano 5 wizyt", "(5 wizyt)."],
    [12, "12 wizyt zaplanowanych na przyszły tydzień", "zaplanowano 12 wizyt", "(12 wizyt)."],
    [22, "22 wizyty zaplanowane na przyszły tydzień", "zaplanowano 22 wizyty", "(22 wizyty)."],
  ])("%i wizyt w tygodniu: „%s”", async (n, title, planned, busiest) => {
    m.weekRows.push(...thursdayAppointments(n));
    const rec = await overview();
    expect(rec.title).toBe(title);
    expect(rec.description).toContain(planned);
    expect(rec.description).toContain(`Najintensywniejszy dzień: Czwartek ${busiest}`);
    expect(rec.actionLabel).toBe("Otwórz kalendarz");
  });
});

describe("rekomendacje tygodniowe — polskie znaki", () => {
  it("puste dni z grafikiem: nazwy dni z ogonkami i „dni” w tytule", async () => {
    m.weekRows.push(...thursdayAppointments(1));
    // Pracownik pracuje w środę (3), piątek (5) i poniedziałek (1).
    for (const dayOfWeek of [1, 3, 5]) {
      m.schedules.push({ employeeId: "emp-1", dayOfWeek, startTime: "09:00", endTime: "17:00" });
    }
    const result = await generateWeeklyRecommendations("salon-1");
    const rec = result.recommendations.find((r) => r.id === "empty-days");
    expect(rec?.title).toBe("3 dni bez wizyt w przyszłym tygodniu");
    expect(rec?.metric).toBe("3 dni");
    expect(rec?.description).toBe(
      "Środa, Piątek, Poniedziałek - brak zaplanowanych wizyt mimo dostępnych pracowników. Rozważ promocje last-minute lub kontakt z klientami, którzy dawno nie odwiedzili salonu.",
    );
  });

  it("jeden pusty dzień: „1 dzień”", async () => {
    m.weekRows.push(...thursdayAppointments(1));
    m.schedules.push({ employeeId: "emp-1", dayOfWeek: 3, startTime: "09:00", endTime: "17:00" });
    const result = await generateWeeklyRecommendations("salon-1");
    const rec = result.recommendations.find((r) => r.id === "empty-days");
    expect(rec?.title).toBe("1 dzień bez wizyt w przyszłym tygodniu");
  });

  it("pusty tydzień: tytuł i opis z ogonkami", async () => {
    const result = await generateWeeklyRecommendations("salon-1");
    const rec = result.recommendations.find((r) => r.id === "empty-week");
    expect(rec?.title).toBe("Brak zaplanowanych wizyt na przyszły tydzień");
    expect(rec?.description).toContain("nie ma jeszcze żadnych rezerwacji");
    expect(rec?.actionLabel).toBe("Dodaj promocję");
  });

  it("rozbicie dni używa pełnych polskich nazw", async () => {
    const result = await generateWeeklyRecommendations("salon-1");
    expect(result.dayBreakdown.map((d) => d.dayName)).toEqual([
      "Wtorek",
      "Środa",
      "Czwartek",
      "Piątek",
      "Sobota",
      "Niedziela",
      "Poniedziałek",
    ]);
  });
});
