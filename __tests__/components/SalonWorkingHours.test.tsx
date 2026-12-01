import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SalonWorkingHours } from "@/app/(client)/salons/[id]/_components/SalonWorkingHours";
import type { WorkingDay } from "@/lib/salon-working-hours";

const CLOSED = { opensAt: null, closesAt: null };
const WEEK: WorkingDay[] = [
  { dayOfWeek: 1, opensAt: "09:00", closesAt: "17:00" },
  { dayOfWeek: 2, opensAt: "08:30", closesAt: "19:00" },
  { dayOfWeek: 3, ...CLOSED },
  { dayOfWeek: 4, opensAt: "09:00", closesAt: "17:00" },
  { dayOfWeek: 5, opensAt: "09:00", closesAt: "17:00" },
  { dayOfWeek: 6, opensAt: "10:00", closesAt: "14:00" },
  { dayOfWeek: 0, ...CLOSED },
];

describe("SalonWorkingHours", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Wtorek 1.12.2026, 10:00 w Warszawie.
    vi.setSystemTime(new Date("2026-12-01T09:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("nagłówek „Godziny pracy” i zdanie o wolnych terminach", () => {
    render(<SalonWorkingHours workingHours={WEEK} />);
    expect(screen.getByRole("heading", { level: 2, name: "Godziny pracy" })).toBeInTheDocument();
    expect(screen.queryByText(/Godziny otwarcia/)).not.toBeInTheDocument();
    expect(screen.getByText(/Dokładne wolne terminy zobaczysz przy rezerwacji/)).toBeInTheDocument();
  });

  it("dni od poniedziałku jako lista definicji dt/dd, godziny po polsku", () => {
    render(<SalonWorkingHours workingHours={WEEK} />);
    const section = screen.getByTestId("salon-working-hours");
    const terms = section.querySelectorAll("dt");
    expect(Array.from(terms, (t) => t.textContent?.replace("dziś", "").trim())).toEqual([
      "Poniedziałek", "Wtorek", "Środa", "Czwartek", "Piątek", "Sobota", "Niedziela",
    ]);
    expect(within(screen.getByTestId("working-hours-day-1")).getByText("9:00–17:00")).toBeInTheDocument();
    expect(within(screen.getByTestId("working-hours-day-3")).getByText("Zamknięte")).toBeInTheDocument();
    expect(within(screen.getByTestId("working-hours-day-0")).getByText("Zamknięte")).toBeInTheDocument();
  });

  it("dzisiejszy dzień (strefa salonu) wyróżniony i oznaczony aria-current", () => {
    render(<SalonWorkingHours workingHours={WEEK} />);
    const tuesday = screen.getByTestId("working-hours-day-2");
    expect(tuesday).toHaveAttribute("aria-current", "date");
    expect(within(tuesday).getByText("dziś")).toBeInTheDocument();
    expect(screen.getByTestId("working-hours-day-1")).not.toHaveAttribute("aria-current");
    expect(screen.getAllByText("dziś")).toHaveLength(1);
  });

  it("salon bez grafików (pusta lista) → sekcji nie ma", () => {
    const { container } = render(<SalonWorkingHours workingHours={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("brak pola (stary wpis cache) → sekcji nie ma", () => {
    const { container } = render(<SalonWorkingHours workingHours={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
