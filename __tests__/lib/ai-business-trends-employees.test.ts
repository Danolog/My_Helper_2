/**
 * Czat trendów: tekst dla modelu oznacza pracowników jak asystent salonu
 * (`employeeLabelsForModel`): pierwsze imię, inicjał nazwiska tylko przy
 * powtórzonym imieniu. Pełne imię i nazwisko zostaje w danych dla interfejsu
 * (`employeeName`, `message`) i nie trafia do wiadomości wysyłanej do modelu.
 */
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useTrendsChat } from "@/app/dashboard/ai-assistant/trends/_hooks/use-trends-chat";
import type { TrendsData } from "@/app/dashboard/ai-assistant/trends/_types";
import {
  buildEmployeePerformance,
  topPerformerInsight,
  type EmployeeRevenueRow,
} from "@/lib/ai/business/trends";

// Moduł trendów importuje bramę bazy; testowane funkcje są czyste.
vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));

const { mockMutationFetch } = vi.hoisted(() => ({ mockMutationFetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: mockMutationFetch }));

function row(
  employeeId: string,
  firstName: string | null,
  lastName: string | null,
  revenue: string | null,
): EmployeeRevenueRow {
  return { employeeId, firstName, lastName, revenue };
}

const flat = { changePercent: 0, trend: "stable" as const };

function trendsData(rows: {
  current: EmployeeRevenueRow[];
  previous: EmployeeRevenueRow[];
}): TrendsData {
  const employeePerformance = buildEmployeePerformance(rows.current, rows.previous);
  const top = topPerformerInsight(employeePerformance);
  return {
    period: { currentMonth: "2026-11", previousMonth: "2026-10", currentWeek: "w48", previousWeek: "w47" },
    revenue: {
      currentMonth: 100, previousMonth: 100, ...flat,
      weeklyCurrentRevenue: 0, weeklyPreviousRevenue: 0, weeklyChangePercent: 0, weeklyTrend: "stable",
      monthlyBreakdown: [],
    },
    appointments: {
      currentMonth: 1, previousMonth: 1, ...flat,
      weeklyCurrentCount: 0, weeklyPreviousCount: 0, weeklyChangePercent: 0, weeklyTrend: "stable",
    },
    clients: {
      newClientsThisMonth: 0, newClientsPrevMonth: 0, ...flat,
      totalClients: 0, returningClientsThisMonth: 0, returningClientsPrevMonth: 0,
    },
    servicePopularity: [],
    employeePerformance,
    cancellations: { currentRate: 0, previousRate: 0, trend: "stable" },
    ratings: { currentAvg: 0, previousAvg: 0, currentCount: 0, previousCount: 0, trend: "stable" },
    insights: top ? [top] : [],
  };
}

function okStream(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: [DONE]\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

/** Cały tekst wiadomości, którą hook czatu trendów wysyła do trasy modelu. */
async function sentTextFor(data: TrendsData): Promise<string> {
  const hook = renderHook(() => useTrendsChat(data));
  act(() => hook.result.current.setInput("Kto ma najlepszy wynik?"));
  await act(async () => {
    await hook.result.current.sendMessage();
  });
  const [, init] = mockMutationFetch.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body)) as {
    messages: { parts: { text: string }[] }[];
  };
  return body.messages.flatMap((m) => m.parts.map((p) => p.text)).join("\n");
}

describe("buildEmployeePerformance — oznaczenia pracowników", () => {
  it("różne imiona: etykieta to samo imię, pełne nazwisko tylko w employeeName", () => {
    const result = buildEmployeePerformance(
      [row("e1", "Anna", "Kowalska", "500"), row("e2", "Beata", "Nowak", "800")],
      [row("e1", "Anna", "Kowalska", "400")],
    );
    expect(result.map((e) => [e.employeeLabel, e.employeeName])).toEqual([
      ["Beata", "Beata Nowak"],
      ["Anna", "Anna Kowalska"],
    ]);
  });

  it("to samo imię: imię z inicjałem nazwiska", () => {
    const result = buildEmployeePerformance(
      [row("e1", "Anna", "Kowalska", "500"), row("e2", "anna", "Nowak", "300")],
      [],
    );
    expect(result.map((e) => e.employeeLabel)).toEqual(["Anna K.", "anna N."]);
  });

  it("pracownik tylko z poprzedniego miesiąca liczy się do powtórzeń imienia", () => {
    const result = buildEmployeePerformance(
      [row("e1", "Anna", "Kowalska", "500")],
      [row("e2", "Anna", "Zielińska", "200")],
    );
    expect(result.map((e) => [e.employeeLabel, e.currentRevenue])).toEqual([
      ["Anna K.", 500],
      ["Anna Z.", 0],
    ]);
  });

  it("brak imienia: etykieta zastępcza, bez nazwiska", () => {
    const [only] = buildEmployeePerformance([row("e1", null, "Kowalska", "100")], []);
    expect(only?.employeeLabel).toBe("Pracownik");
    expect(only?.employeeName).toBe("Kowalska");
  });

  it("pusta lista daje pustą listę", () => {
    expect(buildEmployeePerformance([], [])).toEqual([]);
  });
});

describe("topPerformerInsight", () => {
  it("interfejs dostaje imię i nazwisko, model samo oznaczenie", () => {
    const insight = topPerformerInsight(
      buildEmployeePerformance([row("e1", "Anna", "Kowalska", "1250.5")], []),
    );
    expect(insight).toEqual({
      type: "info",
      message: "Najlepszy wynik przychodowy: Anna Kowalska (1250.5 PLN)",
      messageForModel: "Najlepszy wynik przychodowy: Anna (1250.5 PLN)",
    });
  });

  it("bez przychodu w bieżącym miesiącu i bez pracowników: brak wniosku", () => {
    expect(topPerformerInsight([])).toBeNull();
    expect(
      topPerformerInsight(buildEmployeePerformance([], [row("e1", "Anna", "Kowalska", "300")])),
    ).toBeNull();
  });
});

describe("czat trendów — tekst dla modelu bez nazwisk", () => {
  beforeEach(() => {
    mockMutationFetch.mockReset();
    mockMutationFetch.mockImplementation(async () => okStream());
  });

  it("różne imiona: same imiona w danych i we wniosku", async () => {
    const text = await sentTextFor(
      trendsData({
        current: [row("e1", "Anna", "Kowalska", "900"), row("e2", "Beata", "Nowak", "300")],
        previous: [],
      }),
    );
    expect(text).toContain("  - Anna: 900 PLN");
    expect(text).toContain("  - Beata: 300 PLN");
    expect(text).toContain("Najlepszy wynik przychodowy: Anna (900 PLN)");
    expect(text).not.toMatch(/Kowalska|Nowak/);
  });

  it("to samo imię: imię z inicjałem, bez pełnego nazwiska", async () => {
    const text = await sentTextFor(
      trendsData({
        current: [row("e1", "Anna", "Kowalska", "900"), row("e2", "Anna", "Nowak", "300")],
        previous: [],
      }),
    );
    expect(text).toContain("  - Anna K.: 900 PLN");
    expect(text).toContain("  - Anna N.: 300 PLN");
    expect(text).toContain("Najlepszy wynik przychodowy: Anna K. (900 PLN)");
    expect(text).not.toMatch(/Kowalska|Nowak/);
  });
});
