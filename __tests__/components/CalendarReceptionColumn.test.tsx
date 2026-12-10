/**
 * Kolumna recepcji w kalendarzu (recenzja Leo #873, U1). Kolumny recepcji
 * zostają (widać wizyty umówione u niej wcześniej), ale przy włączonym
 * przełączniku planów panel nie proponuje recepcji jako wykonawcy:
 * - klik w wolny termin kolumny recepcji nie otwiera okna nowej wizyty, tylko
 *   pokazuje „Recepcja nie przyjmuje wizyt”;
 * - przeciągnięcie wizyty na kolumnę recepcji nie otwiera okna przeniesienia,
 *   tylko pokazuje ten sam komunikat; zmiana godziny wizyty w jej własnej
 *   kolumnie recepcji przechodzi (wizyta umówiona wcześniej);
 * - okno nowej wizyty nie trzyma wykonawcy spoza listy osób przyjmujących
 *   (`bookableSelection`), więc nie wyśle recepcji przy zapisie.
 * Przy wyłączonym przełączniku wszystko jak dziś.
 */
import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import {
  RECEPTION_TAKES_NO_BOOKINGS_MESSAGE,
  bookableSelection,
  refusesBookings,
} from "@/lib/employee-roles";
import type { CalendarEvent, Employee } from "@/types/calendar";

const ctl = vi.hoisted(() => ({ enforced: true }));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return ctl.enforced;
    },
  };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/components/dashboard/role-provider", () => ({
  useSalonRole: () => "owner",
}));
vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

function makeEmployee(id: string, role: string): Employee {
  return {
    id,
    salonId: "salon-1",
    firstName: id,
    lastName: "Test",
    phone: null,
    email: null,
    photoUrl: null,
    role,
    isActive: true,
    color: "#3b82f6",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const ewa = makeEmployee("emp-1", "employee");
const recepcja = makeEmployee("emp-r", "reception");
const recepcjaStara = makeEmployee("emp-r2", "receptionist");
const TEAM = [ewa, recepcja, recepcjaStara];

function visit(employeeId: string): CalendarEvent {
  return {
    id: `apt-${employeeId}`,
    title: "Strzyżenie",
    start: new Date("2026-03-03T10:00:00"),
    end: new Date("2026-03-03T11:00:00"),
    employeeId,
    appointment: { id: `apt-${employeeId}`, status: "scheduled" },
  } as unknown as CalendarEvent;
}

function renderNav() {
  const employeesRef = { current: TEAM as readonly Employee[] };
  return renderHook(() => useCalendarNavigation({ employeesRef }));
}

beforeEach(() => {
  ctl.enforced = true;
  vi.mocked(toast.info).mockClear();
});

describe("refusesBookings / bookableSelection", () => {
  it("przełącznik włączony: recepcja (obie wartości roli) nie przyjmuje wizyt, osoba przyjmująca tak", () => {
    expect(refusesBookings(TEAM, recepcja.id)).toBe(true);
    expect(refusesBookings(TEAM, recepcjaStara.id)).toBe(true);
    expect(refusesBookings(TEAM, ewa.id)).toBe(false);
  });

  it("osoba spoza listy albo brak osoby → false (decyduje serwer)", () => {
    expect(refusesBookings(TEAM, "emp-obca")).toBe(false);
    expect(refusesBookings(TEAM, undefined)).toBe(false);
    expect(refusesBookings([], recepcja.id)).toBe(false);
  });

  it("przełącznik wyłączony: recepcja przyjmuje wizyty (dzisiejsze zachowanie)", () => {
    ctl.enforced = false;
    expect(refusesBookings(TEAM, recepcja.id)).toBe(false);
  });

  it("bookableSelection: wybór spoza listy → pusty, z listy → bez zmian", () => {
    const list = [ewa];
    expect(bookableSelection(recepcja.id, list)).toBe("");
    expect(bookableSelection(ewa.id, list)).toBe(ewa.id);
    expect(bookableSelection("", list)).toBe("");
    expect(bookableSelection(ewa.id, [])).toBe("");
  });
});

describe("useCalendarNavigation — klik w kolumnę recepcji", () => {
  const time = new Date("2026-03-03T10:30:00");

  it("przełącznik włączony: okno nowej wizyty się nie otwiera, jasny komunikat", () => {
    const { result } = renderNav();
    act(() => result.current.handleSlotClick(time, recepcja.id));
    expect(result.current.newAppointmentDialogOpen).toBe(false);
    expect(result.current.newAppointmentDefaults).toBeNull();
    expect(toast.info).toHaveBeenCalledWith(RECEPTION_TAKES_NO_BOOKINGS_MESSAGE, expect.objectContaining({ id: expect.any(String) }));
  });

  it("osoba przyjmująca: okno otwiera się z jej kolumną", () => {
    const { result } = renderNav();
    act(() => result.current.handleSlotClick(time, ewa.id));
    expect(result.current.newAppointmentDialogOpen).toBe(true);
    expect(result.current.newAppointmentDefaults?.employeeId).toBe(ewa.id);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("przełącznik wyłączony: klik w kolumnę recepcji otwiera okno jak dziś", () => {
    ctl.enforced = false;
    const { result } = renderNav();
    act(() => result.current.handleSlotClick(time, recepcja.id));
    expect(result.current.newAppointmentDialogOpen).toBe(true);
    expect(result.current.newAppointmentDefaults?.employeeId).toBe(recepcja.id);
  });
});

describe("useCalendarNavigation — przeciągnięcie wizyty na kolumnę recepcji", () => {
  const newTime = new Date("2026-03-03T12:00:00");

  it("przełącznik włączony: bez okna przeniesienia, jasny komunikat, przeciąganie zakończone", () => {
    const { result } = renderNav();
    act(() => result.current.handleDragStart(visit(ewa.id)));
    act(() => result.current.handleDrop(recepcja.id, newTime));
    expect(result.current.rescheduleDialogOpen).toBe(false);
    expect(result.current.pendingReschedule).toBeNull();
    expect(result.current.draggedEvent).toBeNull();
    expect(toast.info).toHaveBeenCalledWith(RECEPTION_TAKES_NO_BOOKINGS_MESSAGE, expect.objectContaining({ id: expect.any(String) }));
  });

  it("na kolumnę osoby przyjmującej: okno przeniesienia jak dziś", () => {
    const { result } = renderNav();
    act(() => result.current.handleDragStart(visit(recepcja.id)));
    act(() => result.current.handleDrop(ewa.id, newTime));
    expect(result.current.rescheduleDialogOpen).toBe(true);
    expect(result.current.pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("wizyta recepcji przesunięta w jej własnej kolumnie (sama godzina) → okno przeniesienia", () => {
    const { result } = renderNav();
    act(() => result.current.handleDragStart(visit(recepcja.id)));
    act(() => result.current.handleDrop(recepcja.id, newTime));
    expect(result.current.rescheduleDialogOpen).toBe(true);
    expect(result.current.pendingReschedule?.newEmployeeId).toBe(recepcja.id);
  });

  it("przełącznik wyłączony: przeciągnięcie na recepcję otwiera okno przeniesienia jak dziś", () => {
    ctl.enforced = false;
    const { result } = renderNav();
    act(() => result.current.handleDragStart(visit(ewa.id)));
    act(() => result.current.handleDrop(recepcja.id, newTime));
    expect(result.current.rescheduleDialogOpen).toBe(true);
    expect(toast.info).not.toHaveBeenCalled();
  });
});
