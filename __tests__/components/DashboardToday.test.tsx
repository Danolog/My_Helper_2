import { render, screen, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { DashboardFirstSteps } from "@/components/dashboard/dashboard-first-steps";
import { DashboardNextAppointment } from "@/components/dashboard/dashboard-next-appointment";
import { DashboardTodayAppointments } from "@/components/dashboard/dashboard-today-appointments";
import {
  formatPrice,
  formatTodayHeading,
  pickNextAppointment,
  telHref,
} from "@/components/dashboard/dashboard-types";
import type { DashboardStats, TodayAppointment } from "@/components/dashboard/dashboard-types";
import { computeFirstSteps } from "@/lib/dashboard-first-steps";

const NOW = new Date("2026-11-30T10:20:00.000Z");

function makeAppt(overrides: Partial<TodayAppointment> = {}): TodayAppointment {
  return {
    id: "appt-1",
    startTime: "2026-11-30T10:45:00.000Z",
    endTime: "2026-11-30T12:00:00.000Z",
    status: "confirmed",
    notes: null,
    clientName: "Joanna Wiśniewska",
    clientPhone: "+48 600-100-200",
    employeeId: "emp-1",
    employeeName: "Ola Nowak",
    employeeColor: null,
    serviceName: "Manicure hybrydowy",
    servicePrice: 110,
    serviceDuration: 75,
    ...overrides,
  };
}

function makeStats(todayAppointments: TodayAppointment[]): DashboardStats {
  return {
    todayAppointments,
    employeesToday: [],
    cancellationStats: { totalThisMonth: 0, cancelledThisMonth: 0, noShowThisMonth: 0, cancellationRate: 0 },
    last30Days: {
      totalAppointments: todayAppointments.length,
      completedAppointments: 0,
      cancelledAppointments: 0,
      revenue: 0,
      avgPerDay: 0,
      newClients: 0,
    },
  };
}

const PAST = makeAppt({
  id: "past",
  startTime: "2026-11-30T08:00:00.000Z",
  endTime: "2026-11-30T09:00:00.000Z",
  status: "completed",
  clientName: "Anna Zielińska",
});
const NEXT = makeAppt({ id: "next" });
const LATER = makeAppt({
  id: "later",
  startTime: "2026-11-30T13:00:00.000Z",
  endTime: "2026-11-30T14:00:00.000Z",
  clientName: "Beata Lis",
  clientPhone: null,
});

const loaded = (appts: TodayAppointment[]) => ({ stats: makeStats(appts), statsLoading: false, statsError: null });

describe("pickNextAppointment", () => {
  it("wybiera najbliższą wizytę po teraz, pomija zakończone", () => {
    expect(pickNextAppointment([LATER, PAST, NEXT], NOW)?.id).toBe("next");
  });

  it("pomija anulowane i nieobecności", () => {
    const cancelled = makeAppt({ id: "c", status: "cancelled" });
    const noShow = makeAppt({ id: "n", status: "no_show" });
    expect(pickNextAppointment([cancelled, noShow, LATER], NOW)?.id).toBe("later");
  });

  it("null, gdy wszystkie wizyty już były albo brak wizyt", () => {
    expect(pickNextAppointment([PAST], NOW)).toBeNull();
    expect(pickNextAppointment([], NOW)).toBeNull();
  });

  it("ignoruje wizytę z nieczytelną datą", () => {
    expect(pickNextAppointment([makeAppt({ id: "bad", startTime: "nie-data" })], NOW)).toBeNull();
  });
});

describe("telHref", () => {
  it("zostawia plus i cyfry", () => {
    expect(telHref("+48 600-100-200")).toBe("tel:+48600100200");
    expect(telHref("600 100 200")).toBe("tel:600100200");
  });

  it("null bez numeru albo bez cyfr", () => {
    expect(telHref(null)).toBeNull();
    expect(telHref(undefined)).toBeNull();
    expect(telHref("   ")).toBeNull();
    expect(telHref("brak")).toBeNull();
  });

  it("nie skleja numeru wewnętrznego ani drugiego numeru", () => {
    expect(telHref("600 100 200 wew. 12")).toBe("tel:600100200");
    expect(telHref("600 100 200, 700 800 900")).toBe("tel:600100200");
  });

  it("null przy za krótkim albo za długim numerze i numerze po literach", () => {
    expect(telHref("1")).toBeNull();
    expect(telHref("60 010 020")).toBeNull();
    expect(telHref("+48 600 100 200 300 400")).toBeNull();
    expect(telHref("tel. 600 100 200")).toBeNull();
  });

  it("do adresu trafiają tylko cyfry i plus", () => {
    expect(telHref("+48 600-100-200;ext=1")).toBe("tel:+48600100200");
    expect(telHref("+48 (600) 100.200")).toBe("tel:+48600100200");
  });
});

describe("formatowanie po polsku", () => {
  it("data pod nagłówkiem z wielkiej litery, w strefie salonu", () => {
    expect(formatTodayHeading(NOW)).toBe("Poniedziałek, 30 listopada");
    // 23:30 UTC to już następny dzień w Warszawie
    expect(formatTodayHeading(new Date("2026-11-30T23:30:00.000Z"))).toBe("Wtorek, 1 grudnia");
  });

  it("kwoty w zł", () => {
    expect(formatPrice(120)).toBe("120 zł");
    expect(formatPrice(89.5)).toBe("89,50 zł");
    expect(formatPrice(0)).toBe("0 zł");
    expect(formatPrice(12.3)).toBe("12,30 zł");
  });
});

describe("DashboardNextAppointment", () => {
  it("pokazuje klientkę, usługę, godzinę, pracownika i przycisk Zadzwoń z tel:", () => {
    render(<DashboardNextAppointment {...loaded([PAST, NEXT, LATER])} now={NOW} />);
    const card = screen.getByTestId("next-appointment");
    expect(within(card).getByRole("heading", { name: "Następna wizyta" })).toBeInTheDocument();
    expect(card).toHaveTextContent("Joanna Wiśniewska");
    expect(card).toHaveTextContent("Manicure hybrydowy");
    expect(card).toHaveTextContent("Ola Nowak");
    expect(card).toHaveTextContent("110 zł");
    const call = within(card).getByRole("link", { name: /Zadzwoń/ });
    expect(call).toHaveAttribute("href", "tel:+48600100200");
  });

  it("bez telefonu klientki: brak Zadzwoń, link do kalendarza", () => {
    render(<DashboardNextAppointment {...loaded([LATER])} now={NOW} />);
    const card = screen.getByTestId("next-appointment");
    expect(within(card).queryByRole("link", { name: /Zadzwoń/ })).toBeNull();
    expect(within(card).getByRole("link", { name: "Otwórz w kalendarzu" })).toHaveAttribute(
      "href",
      "/dashboard/calendar",
    );
  });

  it("znika, gdy nie ma już wizyt dziś, podczas ładowania i przy błędzie", () => {
    const { rerender } = render(<DashboardNextAppointment {...loaded([PAST])} now={NOW} />);
    expect(screen.queryByTestId("next-appointment")).toBeNull();
    rerender(<DashboardNextAppointment stats={null} statsLoading statsError={null} now={NOW} />);
    expect(screen.queryByTestId("next-appointment")).toBeNull();
    rerender(<DashboardNextAppointment stats={null} statsLoading={false} statsError="Błąd" now={NOW} />);
    expect(screen.queryByTestId("next-appointment")).toBeNull();
  });
});

describe("DashboardTodayAppointments", () => {
  it("tabela tylko na ≥ md, karty tylko na telefonie", () => {
    render(<DashboardTodayAppointments {...loaded([PAST, NEXT])} now={NOW} />);
    const table = screen.getByRole("table", { name: "Dzisiejsze wizyty" });
    const tableWrapper = screen.getByTestId("today-appointments-table");
    expect(tableWrapper).toContainElement(table);
    expect(tableWrapper).toHaveClass("hidden", "md:block");

    const cards = screen.getByTestId("today-appointments-cards");
    expect(cards.tagName).toBe("UL");
    expect(cards).toHaveClass("md:hidden");
    expect(within(cards).getAllByRole("listitem")).toHaveLength(2);
  });

  it("tabela ma nagłówki kolumn i wiersz na każdą wizytę", () => {
    render(<DashboardTodayAppointments {...loaded([PAST, NEXT])} now={NOW} />);
    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual(["Godzina", "Klientka", "Usługa", "Pracownik", "Status", "Cena"]);
    // nagłówek + 2 wizyty
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table).toHaveTextContent("110 zł");
  });

  it("wyróżnia następną wizytę w tabeli i w kartach", () => {
    const { container } = render(<DashboardTodayAppointments {...loaded([PAST, NEXT])} now={NOW} />);
    const current = container.querySelectorAll('[aria-current="true"]');
    expect(current).toHaveLength(2);
    current.forEach((el) => expect(el).toHaveTextContent("Joanna Wiśniewska"));
  });

  it("pusty dzień: komunikat i link do ręcznego dodania wizyty", () => {
    render(<DashboardTodayAppointments {...loaded([])} now={NOW} />);
    expect(screen.getByText("Dziś nie masz jeszcze wizyt")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dodaj wizytę ręcznie" })).toHaveAttribute("href", "/dashboard/calendar");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("błąd statystyk: komunikat zamiast listy", () => {
    render(<DashboardTodayAppointments stats={null} statsLoading={false} statsError="Nie udało się pobrać" />);
    expect(screen.getByText("Nie udało się pobrać")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("DashboardFirstSteps", () => {
  it("nowy salon: postęp „N z M” i link do każdego niezrobionego kroku", () => {
    const progress = computeFirstSteps({
      servicesCount: 3,
      employeeIds: [],
      scheduleEntriesCount: 0,
      hasAnyAppointment: false,
    });
    render(<DashboardFirstSteps progress={progress} />);

    expect(screen.getByTestId("first-steps-progress")).toHaveTextContent("1 z 4");
    const bar = screen.getByRole("progressbar", { name: "Pierwsze kroki do rezerwacji online" });
    expect(bar).toHaveAttribute("aria-valuenow", "1");
    expect(bar).toHaveAttribute("aria-valuemax", "4");

    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-done"))).toEqual(["true", "false", "false", "false"]);
    // zrobiony krok bez linku, następny krok jako główny przycisk, pozostałe jako linki
    expect(within(items[0]!).queryByRole("link")).toBeNull();
    expect(within(items[1]!).getByRole("link", { name: /Dodaj pracownika/ })).toHaveAttribute(
      "href",
      "/dashboard/employees",
    );
    expect(within(items[3]!).getByRole("link", { name: "Udostępnij link" })).toHaveAttribute(
      "href",
      "/dashboard/settings/booking-link",
    );
  });

  it("zrobiony krok jest oznaczony dla czytnika ekranu", () => {
    const progress = computeFirstSteps({
      servicesCount: 1,
      employeeIds: ["emp-1"],
      scheduleEntriesCount: 5,
      hasAnyAppointment: false,
    });
    render(<DashboardFirstSteps progress={progress} />);
    expect(screen.getAllByText("— zrobione", { exact: false })).toHaveLength(3);
    expect(screen.getByTestId("first-steps-progress")).toHaveTextContent("3 z 4");
  });
});
