import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canChangePilot } from "@/components/admin/salon-pilot-dialog";
import { SalonPlansTable, pilotLabel, type SalonPlanRow } from "@/components/admin/salon-plans-table";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const { mockMutationFetch } = vi.hoisted(() => ({ mockMutationFetch: vi.fn() }));

vi.mock("@/lib/api-client", () => ({ mutationFetch: mockMutationFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const PILOT_END = "2027-02-10T22:59:59.999Z";

function makeRow(overrides: Partial<SalonPlanRow> = {}): SalonPlanRow {
  return {
    id: "s-trial",
    name: "Salon Próba",
    slug: "salon-proba",
    plan: "basic",
    status: "trialing",
    trialEndsAt: "2026-12-20T10:00:00.000Z",
    hasStripe: false,
    hasScheduledChange: false,
    pilotEndsAt: null,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const pilotCell = (id: string) => within(screen.getByTestId(`salon-pilot-${id}`));
// 10.12.2026 13:00 w Warszawie: pilotaż do 10.02.2027, akceptacja od 11.10.2026 do dziś.
const NOW = new Date("2026-12-10T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function openEnableAndFill(acceptedOn: string, reason: string) {
  fireEvent.click(pilotCell("s-trial").getByRole("button", { name: "Włącz" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Dzień akceptacji warunków przez salon (e-mail)"), {
    target: { value: acceptedOn },
  });
  fireEvent.change(within(dialog).getByLabelText("Powód"), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Dalej" }));
  return dialog;
}

describe("canChangePilot — te same warunki co trasa", () => {
  it.each([
    ["trialing bez Stripe", makeRow(), true],
    ["trialing z pilotażem", makeRow({ pilotEndsAt: PILOT_END }), true],
    ["trialing po pilotażu (wykorzystany)", makeRow({ pilotEndsAt: "2026-12-01T22:59:59.999Z" }), false],
    ["active", makeRow({ status: "active", trialEndsAt: null }), false],
    ["trialing ze Stripe", makeRow({ hasStripe: true }), false],
    ["brak subskrypcji", makeRow({ status: null, plan: null, trialEndsAt: null }), false],
    ["salon demo", makeRow({ id: DEMO_SALON_ID }), false],
  ])("%s → %s", (_n, row, expected) => {
    expect(canChangePilot(row)).toBe(expected);
  });

  it("kolumna: termin pilotażu albo kreska; przycisk tylko tam, gdzie trasa pozwala", () => {
    render(
      <SalonPlansTable
        initialRows={[
          makeRow(),
          makeRow({ id: "s-pilot", pilotEndsAt: PILOT_END }),
          makeRow({ id: "s-active", status: "active", trialEndsAt: null, pilotEndsAt: PILOT_END }),
        ]}
      />
    );
    expect(pilotCell("s-trial").getByText("—")).toBeInTheDocument();
    expect(pilotCell("s-trial").getByRole("button", { name: "Włącz" })).toBeEnabled();
    expect(pilotCell("s-pilot").getByText("do 10.02.2027")).toBeInTheDocument();
    expect(pilotCell("s-pilot").getByRole("button", { name: "Wyłącz" })).toBeEnabled();
    expect(pilotCell("s-active").queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("pilotLabel — trwający i zakończony pilotaż", () => {
  const now = NOW.getTime();
  it.each([
    ["bez oznaczenia", null, "—"],
    ["w trakcie", PILOT_END, "do 10.02.2027"],
    ["dokładnie teraz (koniec)", NOW.toISOString(), "zakończony 10.12.2026"],
    ["po terminie", "2026-12-01T22:59:59.999Z", "zakończony 01.12.2026"],
  ])("%s → %s", (_n, pilotEndsAt, expected) => {
    expect(pilotLabel(makeRow({ pilotEndsAt }), now)).toBe(expected);
  });

  it("zakończony pilotaż: etykieta „zakończony”, informacja o wykorzystaniu, bez przycisków", () => {
    render(<SalonPlansTable initialRows={[makeRow({ pilotEndsAt: "2026-12-01T22:59:59.999Z" })]} />);
    expect(pilotCell("s-trial").getByText("zakończony 01.12.2026")).toBeInTheDocument();
    expect(pilotCell("s-trial").getByText("wykorzystany, przysługuje raz")).toBeInTheDocument();
    expect(pilotCell("s-trial").queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("SalonPilotDialog — włączenie", () => {
  it("200: podsumowanie → potwierdzenie → wysyła dzień akceptacji i powód, wiersz dostaje termin pilotażu", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openEnableAndFill("2026-12-09", "pilotaż: akceptacja e-mailem");

    expect(within(dialog).getByTestId("salon-pilot-summary")).toHaveTextContent(
      "Włączyć pilotaż salonu Salon Próba do 10.02.2027 (akceptacja warunków: 09.12.2026)?"
    );
    expect(mockMutationFetch).not.toHaveBeenCalled();

    mockMutationFetch.mockResolvedValue(
      jsonResponse(200, { success: true, data: makeRow({ pilotEndsAt: PILOT_END, trialEndsAt: PILOT_END }) })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź włączenie" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Salon Próba: pilotaż do 10.02.2027"));
    expect(mockMutationFetch).toHaveBeenCalledWith(
      "/api/admin/salon-pilot",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          salonId: "s-trial",
          enabled: true,
          acceptedOn: "2026-12-09",
          reason: "pilotaż: akceptacja e-mailem",
        }),
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(pilotCell("s-trial").getByText("do 10.02.2027")).toBeInTheDocument();
  });

  it.each([
    ["bez dnia akceptacji", "", "pilotaż", "Nieprawidłowa data (oczekiwany format RRRR-MM-DD)"],
    ["akceptacja z przyszłości", "2026-12-11", "pilotaż", "Data akceptacji nie może być z przyszłości"],
    ["akceptacja starsza niż 60 dni", "2026-10-10", "pilotaż", "Akceptacja starsza niż 60 dni"],
    ["powód z adresem e-mail", "2026-12-09", "od a@b.pl", "Powód nie może zawierać adresu e-mail ani numeru telefonu"],
  ])("%s → komunikat w oknie, bez wysyłki", (_n, acceptedOn, reason, message) => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openEnableAndFill(acceptedOn, reason);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(message);
    expect(within(dialog).queryByTestId("salon-pilot-summary")).not.toBeInTheDocument();
    expect(mockMutationFetch).not.toHaveBeenCalled();
  });

  it("409 PILOT_ALREADY_USED (pilotaż na starszym wierszu) → komunikat trasy w oknie, wiersz bez zmian", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openEnableAndFill("2026-12-09", "pilotaż");
    const message =
      "Salon wykorzystał już pilotaż (włączony 01.10.2026). Pilotaż przysługuje raz; przedłużenie to osobna decyzja";
    mockMutationFetch.mockResolvedValue(jsonResponse(409, { success: false, code: "PILOT_ALREADY_USED", error: message }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź włączenie" }));

    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent(message));
    expect(pilotCell("s-trial").getByText("—")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("błąd sieci → ogólny komunikat w oknie", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openEnableAndFill("2026-12-09", "pilotaż");
    mockMutationFetch.mockRejectedValue(new Error("offline"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź włączenie" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Nie udało się zmienić pilotażu"));
  });
});

describe("SalonPilotDialog — wyłączenie", () => {
  it("200: bez dnia akceptacji, wysyła enabled false i powód; kolumna pokazuje koniec dziś, bez ponownego włączenia", async () => {
    render(<SalonPlansTable initialRows={[makeRow({ pilotEndsAt: PILOT_END })]} />);
    fireEvent.click(pilotCell("s-trial").getByRole("button", { name: "Wyłącz" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Pilotaż przysługuje raz: po wyłączeniu nie da się go włączyć ponownie.");
    expect(within(dialog).queryByLabelText("Dzień akceptacji warunków przez salon (e-mail)")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Powód"), { target: { value: "salon zrezygnował" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Dalej" }));
    expect(within(dialog).getByTestId("salon-pilot-summary")).toHaveTextContent("Wyłączyć pilotaż salonu Salon Próba?");

    mockMutationFetch.mockResolvedValue(
      jsonResponse(200, { success: true, data: makeRow({ pilotEndsAt: NOW.toISOString() }) })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź wyłączenie" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Salon Próba: pilotaż wyłączony"));
    expect(mockMutationFetch).toHaveBeenCalledWith(
      "/api/admin/salon-pilot",
      expect.objectContaining({
        body: JSON.stringify({ salonId: "s-trial", enabled: false, reason: "salon zrezygnował" }),
      })
    );
    await waitFor(() => expect(pilotCell("s-trial").getByText("zakończony 10.12.2026")).toBeInTheDocument());
    expect(pilotCell("s-trial").queryByRole("button")).not.toBeInTheDocument();
  });
});
