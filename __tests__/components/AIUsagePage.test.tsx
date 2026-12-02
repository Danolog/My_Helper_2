/**
 * Strona zużycia AI (/dashboard/ai-usage) wg poziomu AI z `GET /api/ai/usage`.
 *
 * - Basic (`tier: "cheap"`): licznik „x / 100 w tym miesiącu”, bez kwot
 *   i bez wyboru okresu; `limitReached` → komunikat o wykorzystanym limicie
 *   (także przy 40 / 100, gdy odmowa wynika z sufitu przed limitem wywołań);
 *   licznik ponad limit przycięty do limitu. Bez obietnicy planu Pro.
 * - Pro (`tier: "full"`): koszty jak dotąd; `limitReached` → komunikat
 *   o wykorzystanym budżecie.
 * - Flaga wyłączona / brak dostępu: bramka strony, bez odczytu zużycia.
 * - Nieznany kształt odpowiedzi: komunikat błędu zamiast wyjątku renderu.
 *
 * Mutacje kontrolne: render Basic przez widok kosztów (`data.usage.reduce`)
 * → czerwone testy Basic; brak przycięcia licznika → czerwone „130 → 100 / 100”.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AIUsagePage from "@/app/dashboard/ai-usage/page";
import { AI_ACCESS_REQUIRED_MESSAGE } from "@/lib/ai/access-message";
import { AI_BUDGET_EXHAUSTED_MESSAGE } from "@/lib/ai/plan-ai-limits";

let subscription: Record<string, unknown> = { aiAvailable: true, aiTier: "cheap", loading: false };
vi.mock("@/hooks/use-subscription", () => ({ useSubscription: () => subscription }));

const fetchMock = vi.fn();

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response);
}

const cheap = (cheapCalls: number, limitReached = false) => ({
  success: true,
  tier: "cheap",
  cheapCalls,
  cheapLimit: 100,
  limitReached,
});

const full = (limitReached = false) => ({
  success: true,
  tier: "full",
  costUSD: 4.5,
  budgetUSD: 8,
  limitReached,
  period: "month",
  startDate: "2026-11-02T00:00:00.000Z",
  usage: [{ type: "text", provider: "vertex", count: 150, estimatedCost: "4.50", costPerUse: 0.03 }],
  totalMediaCost: "4.50",
  note: "Szacunek tekstu: ~$0.03/zapytanie.",
});

beforeEach(() => {
  subscription = { aiAvailable: true, aiTier: "cheap", loading: false };
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Basic — licznik wywołań", () => {
  it("pokazuje „42 / 100”, listę tanich funkcji, bez kwot, okresu i planu Pro", async () => {
    respond(200, cheap(42));
    const { container } = render(<AIUsagePage />);

    expect(await screen.findByTestId("ai-usage-cheap-counter")).toHaveTextContent("42 / 100");
    expect(screen.getByText("42 / 100 w tym miesiącu")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Zużycie AI/ })).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText(/wyszukiwanie AI, opisy usług, podpisy zdjęć/)).toBeInTheDocument();
    expect(screen.queryByTestId("ai-usage-limit-reached")).not.toBeInTheDocument();
    // Ani kwot, ani wyboru okresu, ani obietnicy planu, którego nie można kupić.
    expect(container.textContent).not.toMatch(/\$|USD|koszt/i);
    expect(container.textContent).not.toMatch(/\bPro\b/);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("limitReached przy 40 / 100 (sufit przed limitem wywołań) → komunikat o wykorzystanym limicie", async () => {
    respond(200, cheap(40, true));
    render(<AIUsagePage />);

    expect(await screen.findByTestId("ai-usage-cheap-counter")).toHaveTextContent("40 / 100");
    expect(screen.getByTestId("ai-usage-limit-reached")).toHaveTextContent(
      "Limit wywołań AI w tym miesiącu został wykorzystany. Limit odnowi się 1. dnia miesiąca.",
    );
  });

  it("licznik ponad limit (130) → 100 / 100", async () => {
    respond(200, cheap(130, true));
    render(<AIUsagePage />);

    expect(await screen.findByTestId("ai-usage-cheap-counter")).toHaveTextContent("100 / 100");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });
});

describe("Pro — koszty jak dotąd", () => {
  beforeEach(() => {
    subscription = { aiAvailable: true, aiTier: "full", loading: false };
  });

  it("pokazuje koszty i wybór okresu, bez licznika Basic", async () => {
    respond(200, full());
    render(<AIUsagePage />);

    expect(await screen.findByText("Monitoring zużycia i szacowane koszty funkcji AI")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Zużycie AI/ })).toBeInTheDocument();
    expect((await screen.findAllByText("$4.50")).length).toBeGreaterThan(0);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-usage-cheap")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ai-usage-limit-reached")).not.toBeInTheDocument();
  });

  it("limitReached → komunikat o wykorzystanym budżecie", async () => {
    respond(200, full(true));
    render(<AIUsagePage />);

    expect(await screen.findByTestId("ai-usage-limit-reached")).toHaveTextContent(AI_BUDGET_EXHAUSTED_MESSAGE);
  });
});

describe("brak dostępu i błędy", () => {
  it("flaga wyłączona / brak dostępu → bramka strony, bez odczytu zużycia", () => {
    subscription = { aiAvailable: false, aiTier: "none", loading: false };
    render(<AIUsagePage />);

    expect(screen.getByText(AI_ACCESS_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("403 z trasy → tekst serwera", async () => {
    respond(403, { error: "Funkcje AI są obecnie wyłączone.", code: "AI_DISABLED" });
    render(<AIUsagePage />);

    expect(await screen.findByText("Funkcje AI są obecnie wyłączone.")).toBeInTheDocument();
  });

  it("403 z polem error spoza typu string → ogólny komunikat z kodem statusu", async () => {
    respond(403, { error: { message: "obiekt" } });
    render(<AIUsagePage />);

    expect(await screen.findByText("Błąd serwera (403)")).toBeInTheDocument();
  });

  it("nieznany kształt odpowiedzi → komunikat błędu, bez wyjątku renderu", async () => {
    respond(200, { success: true, tier: "cheap" });
    render(<AIUsagePage />);

    await waitFor(() => expect(screen.getByText("Nieprawidłowa odpowiedź serwera")).toBeInTheDocument());
    expect(screen.queryByTestId("ai-usage-cheap")).not.toBeInTheDocument();
  });
});

describe("ładowanie i błąd — bez elementów widoku kosztów", () => {
  it("w czasie ładowania: nagłówek „Zużycie AI”, bez „Koszty” i bez wyboru okresu", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    const { container } = render(<AIUsagePage />);

    expect(screen.getByRole("heading", { name: /Zużycie AI/ })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/koszt/i);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("przy błędzie: bez „Koszty” i bez wyboru okresu", async () => {
    respond(500, { error: "Nie udało się pobrać danych" });
    const { container } = render(<AIUsagePage />);

    expect(await screen.findByText("Nie udało się pobrać danych")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/koszt/i);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("Basic (cheap) przechodzi bramkę strony; brak AI nie", async () => {
    respond(200, cheap(1));
    const { unmount } = render(<AIUsagePage />);
    expect(await screen.findByTestId("ai-usage-cheap-counter")).toHaveTextContent("1 / 100");
    unmount();

    subscription = { aiAvailable: true, loading: false };
    render(<AIUsagePage />);
    expect(screen.getByText(AI_ACCESS_REQUIRED_MESSAGE)).toBeInTheDocument();
  });
});
