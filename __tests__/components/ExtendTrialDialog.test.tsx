import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canExtendTrial } from "@/components/admin/extend-trial-dialog";
import { SalonPlansTable, type SalonPlanRow } from "@/components/admin/salon-plans-table";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const { mockMutationFetch } = vi.hoisted(() => ({ mockMutationFetch: vi.fn() }));

vi.mock("@/lib/api-client", () => ({ mutationFetch: mockMutationFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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

const rowOf = (id: string) => within(screen.getByTestId(`salon-plan-row-${id}`));
const NOW = new Date("2026-12-10T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function openAndFill(day: string, reason: string) {
  fireEvent.click(rowOf("s-trial").getByRole("button", { name: "Przedłuż" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Ostatni dzień okresu próbnego"), { target: { value: day } });
  fireEvent.change(within(dialog).getByLabelText("Powód"), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Dalej" }));
  return dialog;
}

describe("canExtendTrial — te same warunki co trasa", () => {
  it.each([
    ["trialing bez Stripe", makeRow(), true],
    ["trialing po terminie", makeRow({ trialEndsAt: "2026-12-01T10:00:00.000Z" }), true],
    ["active", makeRow({ status: "active", trialEndsAt: null }), false],
    ["trialing ze Stripe", makeRow({ hasStripe: true }), false],
    ["brak subskrypcji", makeRow({ status: null, plan: null, trialEndsAt: null }), false],
    ["salon demo", makeRow({ id: DEMO_SALON_ID }), false],
  ])("%s → %s", (_n, row, expected) => {
    expect(canExtendTrial(row)).toBe(expected);
  });

  it("przycisk „Przedłuż” tylko w wierszu, który można przedłużyć", () => {
    render(<SalonPlansTable initialRows={[makeRow(), makeRow({ id: "s-active", status: "active", trialEndsAt: null })]} />);
    expect(rowOf("s-trial").getByRole("button", { name: "Przedłuż" })).toBeEnabled();
    expect(rowOf("s-active").queryByRole("button", { name: "Przedłuż" })).not.toBeInTheDocument();
  });
});

describe("ExtendTrialDialog — data, powód, potwierdzenie", () => {
  it("200: podsumowanie → potwierdzenie → wysyła dzień i powód, wiersz dostaje nową datę", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openAndFill("2027-02-08", "beta: porozumienie e-mailem");

    expect(within(dialog).getByTestId("extend-trial-summary")).toHaveTextContent("do 08.02.2027 (włącznie)");
    expect(mockMutationFetch).not.toHaveBeenCalled();

    mockMutationFetch.mockResolvedValue(
      jsonResponse(200, { success: true, data: makeRow({ trialEndsAt: "2027-02-08T22:59:59.999Z" }) })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź przedłużenie" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Salon Próba: okres próbny do 08.02.2027"));
    expect(mockMutationFetch).toHaveBeenCalledWith(
      "/api/admin/salon-trial",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ salonId: "s-trial", trialEndsOn: "2027-02-08", reason: "beta: porozumienie e-mailem" }),
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(rowOf("s-trial").getByText("08.02.2027")).toBeInTheDocument();
  });

  it.each([
    ["powód z telefonem", "2027-02-08", "tel. 600100200", "Powód nie może zawierać adresu e-mail ani numeru telefonu"],
    ["data wcześniejsza niż obecny koniec", "2026-12-15", "beta", "Nowa data musi być późniejsza niż obecny koniec okresu próbnego"],
    ["ponad 90 dni", "2027-04-01", "beta", "Okres próbny można przedłużyć najwyżej o 90 dni od dziś"],
  ])("%s → komunikat w oknie, bez wysyłki", (_n, day, reason, message) => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openAndFill(day, reason);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(message);
    expect(within(dialog).queryByTestId("extend-trial-summary")).not.toBeInTheDocument();
    expect(mockMutationFetch).not.toHaveBeenCalled();
  });

  it("409 z trasy → komunikat trasy w oknie, wiersz bez zmian", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openAndFill("2027-02-08", "beta");
    mockMutationFetch.mockResolvedValue(
      jsonResponse(409, { success: false, code: "NOT_IN_TRIAL", error: "Salon nie jest w okresie próbnym (ma wykupiony plan)" })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź przedłużenie" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent("Salon nie jest w okresie próbnym (ma wykupiony plan)")
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(rowOf("s-trial").getByText("20.12.2026")).toBeInTheDocument();
  });

  it("błąd sieci → ogólny komunikat", async () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    const dialog = openAndFill("2027-02-08", "beta");
    mockMutationFetch.mockRejectedValue(new Error("offline"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Potwierdź przedłużenie" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Nie udało się przedłużyć okresu próbnego"));
  });
});
