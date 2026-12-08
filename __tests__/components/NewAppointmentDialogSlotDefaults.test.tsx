/**
 * Zadanie 3.5: okno nowej wizyty po szybkim dodaniu ze slotu.
 *
 * resetForm() przy zamknięciu wraca do wartości domyślnych z chwili zamknięcia, więc bez
 * nadpisania przy otwarciu godzina i pracownik ze slotu przechodziłyby do następnego
 * otwarcia z paska narzędzi („Nowa wizyta” ma otwierać puste pola).
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NewAppointmentDialog } from "@/components/appointments/new-appointment-dialog";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const SLOT_DATE = new Date("2026-03-03T10:30:00");

function dialog(props: { open: boolean; defaultTime?: string; defaultEmployeeId?: string }, onOpenChange = vi.fn()) {
  return (
    <NewAppointmentDialog
      open={props.open}
      onOpenChange={onOpenChange}
      onAppointmentCreated={vi.fn()}
      defaultDate={SLOT_DATE}
      defaultTime={props.defaultTime}
      defaultEmployeeId={props.defaultEmployeeId}
    />
  );
}

beforeEach(() => {
  // Okno pobiera salon i listy; brak danych wystarcza do sprawdzenia pól daty i godziny
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 200 }))
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NewAppointmentDialog — wartości ze slotu kalendarza", () => {
  it("otwarcie ze slotu wypełnia datę i godzinę", async () => {
    render(dialog({ open: true, defaultTime: "10:30", defaultEmployeeId: "emp-1" }));

    expect(await screen.findByTestId("appointment-time-input")).toHaveValue("10:30");
    expect(screen.getByTestId("appointment-date-input")).toHaveValue("2026-03-03");
  });

  it("zamknięcie z zewnątrz (bez onOpenChange) czyści notatki i wyszukiwanie klienta", async () => {
    const user = userEvent.setup();
    const { rerender } = render(dialog({ open: true }));
    await user.type(await screen.findByTestId("appointment-notes-input"), "alergia na lateks");
    await user.type(screen.getByTestId("client-search-input"), "Anna");
    expect(screen.getByTestId("appointment-notes-input")).toHaveValue("alergia na lateks");

    rerender(dialog({ open: false }));
    rerender(dialog({ open: true }));

    expect(await screen.findByTestId("appointment-notes-input")).toHaveValue("");
    expect(screen.getByTestId("client-search-input")).toHaveValue("");
  });

  it("po zamknięciu otwarcie bez wartości ze slotu ma pustą godzinę", async () => {
    const user = userEvent.setup();
    const { rerender } = render(dialog({ open: true, defaultTime: "10:30", defaultEmployeeId: "emp-1" }));
    await user.click(await screen.findByTestId("cancel-appointment-btn"));
    rerender(dialog({ open: false, defaultTime: "10:30", defaultEmployeeId: "emp-1" }));

    // Strona czyści wartości ze slotu po zamknięciu; „Nowa wizyta” otwiera bez nich
    rerender(dialog({ open: false }));
    rerender(dialog({ open: true }));

    expect(await screen.findByTestId("appointment-time-input")).toHaveValue("");
  });
});
