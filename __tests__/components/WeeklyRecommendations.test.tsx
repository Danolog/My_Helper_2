/**
 * Karta „Plan tygodnia AI”: wszystkie typy rekomendacji renderują się na jednej
 * powierzchni (--card z ramką), typ rozróżniają ikona i lewy pasek w kolorze tokenu,
 * bez surowej palety Tailwinda (indigo/purple/pink…).
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WEEKLY_TYPE_ACCENT,
  WEEKLY_TYPE_COLORS,
  WeeklyRecommendations,
} from "@/components/dashboard/weekly-recommendations";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const TYPES = ["strategy", "staffing", "marketing", "revenue", "preparation", "warning"] as const;
const RAW_PALETTE = /\b(?:bg|text|border|from|to|via)-(?:indigo|purple|pink|violet|fuchsia|blue|sky)-\d{2,3}\b/;

function payload() {
  return {
    summary: {
      weekStart: "2 grudnia",
      weekEnd: "8 grudnia 2026",
      totalAppointments: 1,
      estimatedRevenue: 100,
      busiestDay: "Czwartek",
      busiestDayCount: 1,
      quietestDay: "Środa",
      quietestDayCount: 0,
      employeesOnVacation: 0,
      daysWithNoAppointments: 6,
    },
    recommendations: TYPES.map((type, i) => ({
      id: `rec-${type}`,
      type,
      priority: (["high", "medium", "low"] as const)[i % 3],
      title: `Tytuł ${type}`,
      description: `Opis ${type}`,
    })),
    dayBreakdown: [
      { date: "2026-12-02", dayName: "Środa", appointmentCount: 0, revenue: 0 },
      { date: "2026-12-03", dayName: "Czwartek", appointmentCount: 1, revenue: 100 },
    ],
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => payload() }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WeeklyRecommendations — wygląd na tokenach", () => {
  it("każdy typ ma kolor ikony i lewy pasek z tokenów motywu", () => {
    for (const type of TYPES) {
      expect(WEEKLY_TYPE_COLORS[type]).toMatch(/^text-(primary|info|chart-4|success|warning|destructive)$/);
      expect(WEEKLY_TYPE_ACCENT[type]).toMatch(/^border-l-(primary|info|chart-4|success|warning|destructive)$/);
    }
  });

  it("po rozwinięciu renderuje wszystkie 6 typów na wspólnej powierzchni --card z lewym paskiem typu", async () => {
    render(<WeeklyRecommendations />);
    await waitFor(() => expect(screen.getByTestId("weekly-recommendations")).toBeInTheDocument());

    screen.getByRole("button", { name: /Pokaż wszystkie \(6\)/ }).click();
    await waitFor(() => expect(screen.getAllByTestId("weekly-recommendation")).toHaveLength(6));

    const rows = screen.getAllByTestId("weekly-recommendation");
    expect(rows.map((r) => r.getAttribute("data-type"))).toEqual([...TYPES]);
    for (const row of rows) {
      const type = row.getAttribute("data-type") as (typeof TYPES)[number];
      expect(row.className).toContain("bg-card");
      expect(row.className).toContain("border-l-4");
      expect(row.className).toContain(WEEKLY_TYPE_ACCENT[type]);
      // Bez pełnego kolorowego tła: żadnej tinty bg-<token>/N na wierszu.
      expect(row.className).not.toMatch(/(^|\s)bg-[\w-]+\/\d+/);
      expect(row.querySelector(`.${WEEKLY_TYPE_COLORS[type]}`)).not.toBeNull();
      expect(screen.getByText(`Tytuł ${type}`)).toBeInTheDocument();
    }
  });

  it("karta, nagłówek i słupki dni nie używają surowej palety", async () => {
    render(<WeeklyRecommendations />);
    const card = await screen.findByTestId("weekly-recommendations");
    expect(card.outerHTML).not.toMatch(RAW_PALETTE);
    expect(card.outerHTML).toContain("bg-primary");
  });

  it("odpowiedź 403 (brak AI): karta się nie renderuje", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }));
    const { container } = render(<WeeklyRecommendations />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
