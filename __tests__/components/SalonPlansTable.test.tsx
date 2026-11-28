import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SalonPlansTable, type SalonPlanRow } from "@/components/admin/salon-plans-table";

const { mockMutationFetch } = vi.hoisted(() => ({ mockMutationFetch: vi.fn() }));

vi.mock("@/lib/api-client", () => ({ mutationFetch: mockMutationFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function makeRow(overrides: Partial<SalonPlanRow> = {}): SalonPlanRow {
  return {
    id: "s-basic",
    name: "Salon Basic",
    slug: "salon-basic",
    plan: "basic",
    status: "trialing",
    trialEndsAt: "2026-12-10T10:00:00.000Z",
    hasStripe: false,
    hasScheduledChange: false,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const rowOf = (id: string) => within(screen.getByTestId(`salon-plan-row-${id}`));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SalonPlansTable — stan przycisku", () => {
  it.each([
    ["Stripe", makeRow({ id: "s-stripe", hasStripe: true, status: "active" }), "Plan zmienia Stripe"],
    ["zaplanowana zmiana", makeRow({ id: "s-sched", plan: "pro", hasScheduledChange: true }), "Zaplanowana zmiana planu"],
    ["brak bieżącej subskrypcji", makeRow({ id: "s-none", plan: null, status: null, trialEndsAt: null }), "Brak bieżącej subskrypcji"],
  ])("%s → przycisk wyłączony z podpisem", (_n, row, reason) => {
    render(<SalonPlansTable initialRows={[row]} />);
    expect(rowOf(row.id).getByRole("button")).toBeDisabled();
    expect(rowOf(row.id).getByText(reason)).toBeInTheDocument();
  });

  it("Basic → „Ustaw Pro”, Pro → „Ustaw Basic”, oba aktywne bez podpisu", () => {
    render(
      <SalonPlansTable
        initialRows={[makeRow(), makeRow({ id: "s-pro", name: "Salon Pro", plan: "pro", status: "active" })]}
      />
    );
    expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" })).toBeEnabled();
    expect(rowOf("s-pro").getByRole("button", { name: "Ustaw Basic" })).toBeEnabled();
    expect(screen.queryByText("Plan zmienia Stripe")).not.toBeInTheDocument();
  });

  it("polskie etykiety statusu i data końca okresu próbnego", () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    expect(rowOf("s-basic").getByText("Okres próbny")).toBeInTheDocument();
    expect(rowOf("s-basic").getByText("10.12.2026")).toBeInTheDocument();
  });

  it("pusta lista → komunikat", () => {
    render(<SalonPlansTable initialRows={[]} />);
    expect(screen.getByText("Brak salonów.")).toBeInTheDocument();
  });
});

describe("SalonPlansTable — zmiana planu", () => {
  it("200: wysyła salonId i plan, odświeża wiersz z odpowiedzi", async () => {
    mockMutationFetch.mockResolvedValue(
      jsonResponse(200, { success: true, data: makeRow({ plan: "pro" }) })
    );
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() => expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Basic" })).toBeEnabled());
    expect(rowOf("s-basic").getByText("Pro")).toBeInTheDocument();
    expect(mockMutationFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockMutationFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/salon-plans");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ salonId: "s-basic", plan: "pro" });
    expect(toast.success).toHaveBeenCalled();
  });

  it("w trakcie zmiany przyciski są wyłączone — drugie kliknięcie nie wysyła drugiego żądania", async () => {
    let resolve: (r: Response) => void = () => {};
    mockMutationFetch.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    const button = rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(mockMutationFetch).toHaveBeenCalledTimes(1);

    resolve(jsonResponse(200, { success: true, data: makeRow({ plan: "pro" }) }));
    await waitFor(() => expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Basic" })).toBeEnabled());
  });

  it("409: komunikat z trasy, wiersz bez zmian", async () => {
    mockMutationFetch.mockResolvedValue(
      jsonResponse(409, { success: false, code: "STRIPE_MANAGED", error: "Plan tej subskrypcji zmienia Stripe" })
    );
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Plan tej subskrypcji zmienia Stripe"));
    expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" })).toBeEnabled();
  });

  it("błąd sieci → ogólny komunikat", async () => {
    mockMutationFetch.mockRejectedValue(new Error("offline"));
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się zmienić planu"));
  });
});
