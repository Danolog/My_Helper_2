import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEMO_SALON_PLAN_LOCKED,
  SalonPlansTable,
  disabledReason,
  isTrialExpired,
  type SalonPlanRow,
} from "@/components/admin/salon-plans-table";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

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
    pilotEndsAt: null,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const rowOf = (id: string) => within(screen.getByTestId(`salon-plan-row-${id}`));

// Stały „teraz” przed końcem okresu próbnego z makeRow (10.12.2026): wynik nie
// zależy od dnia uruchomienia. Podmieniona tylko data — timery waitFor zostają prawdziwe.
const NOW = new Date("2026-11-28T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SalonPlansTable — stan przycisku", () => {
  it.each([
    ["Stripe", makeRow({ id: "s-stripe", hasStripe: true, status: "active" }), "Subskrypcja płatna przez Stripe, plan zmienia się tam"],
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
    expect(screen.queryByText("Subskrypcja płatna przez Stripe, plan zmienia się tam")).not.toBeInTheDocument();
  });

  it("zaplanowana zmiana planu (wiersz bez Stripe) → „Ustaw Basic” aktywny, bez podpisu (trasa zmienia plan i czyści zmianę)", () => {
    render(<SalonPlansTable initialRows={[makeRow({ id: "s-sched", plan: "pro", status: "active", hasScheduledChange: true })]} />);
    expect(rowOf("s-sched").getByRole("button", { name: "Ustaw Basic" })).toBeEnabled();
    expect(screen.queryByText("Zaplanowana zmiana planu")).not.toBeInTheDocument();
  });

  it("polskie etykiety statusu i data końca okresu próbnego", () => {
    render(<SalonPlansTable initialRows={[makeRow()]} />);
    expect(rowOf("s-basic").getByText("Okres próbny")).toBeInTheDocument();
    expect(rowOf("s-basic").getByText("10.12.2026")).toBeInTheDocument();
  });

  it("okres próbny w przyszłości → zwykły „Okres próbny”, bez ostrzeżenia", () => {
    render(<SalonPlansTable initialRows={[makeRow({ trialEndsAt: "2026-11-28T12:00:01.000Z" })]} />);
    expect(rowOf("s-basic").getByText("Okres próbny")).toBeInTheDocument();
    expect(screen.queryByText("Okres próbny wygasł")).not.toBeInTheDocument();
    expect(screen.queryByText("plan nie da dostępu do funkcji Pro")).not.toBeInTheDocument();
  });

  it("okres próbny w przeszłości → „Okres próbny wygasł” z podpisem, przełącznik nadal dostępny", () => {
    render(
      <SalonPlansTable initialRows={[makeRow({ plan: "pro", trialEndsAt: "2026-11-28T11:59:59.000Z" })]} />
    );
    expect(rowOf("s-basic").getByText("Okres próbny wygasł")).toBeInTheDocument();
    expect(rowOf("s-basic").getByText("plan nie da dostępu do funkcji Pro")).toBeInTheDocument();
    expect(rowOf("s-basic").queryByText("Okres próbny")).not.toBeInTheDocument();
    expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Basic" })).toBeEnabled();
  });

  it("isTrialExpired: tylko trialing, którego okres nie trwa (reguła isTrialRunning)", () => {
    const now = NOW.getTime();
    expect(isTrialExpired(makeRow({ trialEndsAt: "2026-11-01T00:00:00.000Z" }), now)).toBe(true);
    // „Dokładnie teraz” = okres już nie trwa (termin wyłączny).
    expect(isTrialExpired(makeRow({ trialEndsAt: NOW.toISOString() }), now)).toBe(true);
    expect(isTrialExpired(makeRow({ trialEndsAt: "2026-12-10T10:00:00.000Z" }), now)).toBe(false);
    expect(isTrialExpired(makeRow({ status: "active", trialEndsAt: "2026-11-01T00:00:00.000Z" }), now)).toBe(false);
    // Brak daty albo data nieprawidłowa = okres nie trwa (jak w resolveSalonAccess).
    expect(isTrialExpired(makeRow({ trialEndsAt: null }), now)).toBe(true);
    expect(isTrialExpired(makeRow({ trialEndsAt: "nie-data" }), now)).toBe(true);
    expect(isTrialExpired(makeRow({ status: null, trialEndsAt: null }), now)).toBe(false);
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
      jsonResponse(409, {
        success: false,
        code: "STRIPE_MANAGED",
        error: "Subskrypcja jest płatna przez Stripe, plan zmienia się tam",
      })
    );
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Subskrypcja jest płatna przez Stripe, plan zmienia się tam")
    );
    expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" })).toBeEnabled();
  });

  it("200 przy wygasłym okresie próbnym: komunikat z dopiskiem o zamkniętych funkcjach Pro", async () => {
    const expired = makeRow({ trialEndsAt: "2026-11-28T11:59:59.000Z" });
    mockMutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { ...expired, plan: "pro" } }));
    render(<SalonPlansTable initialRows={[expired]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Salon Basic: plan Pro, okres próbny wygasł, funkcje Pro pozostaną zamknięte"
      )
    );
  });

  it("200 przy trwającym okresie próbnym: komunikat bez dopisku", async () => {
    mockMutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: makeRow({ plan: "pro" }) }));
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Salon Basic: plan Pro"));
  });

  it("błąd sieci → ogólny komunikat", async () => {
    mockMutationFetch.mockRejectedValue(new Error("offline"));
    render(<SalonPlansTable initialRows={[makeRow()]} />);

    fireEvent.click(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się zmienić planu"));
  });
});

// Salon demo: znacznik i wyłączony przycisk; trasa odpowiada wtedy 409 DEMO_SALON
// (__tests__/api/admin-salon-plans.test.ts).
describe("SalonPlansTable — salon demo", () => {
  it("wiersz demo: znacznik „Demo”, podpis i wyłączony przycisk; zwykły salon bez znacznika", () => {
    render(
      <SalonPlansTable
        initialRows={[makeRow({ id: DEMO_SALON_ID, name: "Pracownia Urody Lena", plan: "pro", status: "active" }), makeRow()]}
      />
    );
    expect(rowOf(DEMO_SALON_ID).getByText("Demo")).toBeInTheDocument();
    expect(rowOf(DEMO_SALON_ID).getByText(DEMO_SALON_PLAN_LOCKED)).toBeInTheDocument();
    expect(rowOf(DEMO_SALON_ID).getByRole("button")).toBeDisabled();
    expect(rowOf("s-basic").queryByText("Demo")).not.toBeInTheDocument();
    expect(rowOf("s-basic").getByRole("button", { name: "Ustaw Pro" })).toBeEnabled();
  });

  it("kliknięcie wyłączonego przycisku demo nie wysyła żądania", () => {
    render(<SalonPlansTable initialRows={[makeRow({ id: DEMO_SALON_ID, plan: "pro" })]} />);
    fireEvent.click(rowOf(DEMO_SALON_ID).getByRole("button"));
    expect(mockMutationFetch).not.toHaveBeenCalled();
  });

  it("disabledReason: demo także przy id wielkimi literami i bez subskrypcji (demo ma pierwszeństwo)", () => {
    expect(disabledReason(makeRow({ id: DEMO_SALON_ID.toUpperCase(), plan: "pro" }))).toBe(DEMO_SALON_PLAN_LOCKED);
    expect(disabledReason(makeRow({ id: DEMO_SALON_ID, plan: null }))).toBe(DEMO_SALON_PLAN_LOCKED);
    expect(disabledReason(makeRow())).toBeNull();
  });
});
