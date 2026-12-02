/**
 * ProPlanGate z prawdziwym useSubscription: bramka w UI wpuszcza według pól
 * `aiTier` i `aiAvailable` z /api/subscriptions/current (ta sama reguła co bramka tras
 * AI), a nie według planu (`plan.slug` ani `effectivePlanSlug`).
 */
import { render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProPlanGate } from "@/components/subscription/pro-plan-gate";
import { PRO_FEATURE_BADGE } from "@/components/subscription/pro-plan-gate";
import { AI_DISABLED_MESSAGE, AI_PRO_ONLY_MESSAGE } from "@/lib/ai/plan-ai-limits";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const ACCESS_MESSAGE =
  "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.";

const mockFetch = vi.fn();

function currentResponse(extra: Record<string, unknown>) {
  return {
    ok: true,
    json: async () => ({
      success: true,
      plan: { slug: "basic", name: "Basic", priceMonthly: "49.00", features: [] },
      subscription: { status: "trialing", trialEndsAt: "2026-01-01T00:00:00Z" },
      effectivePlanSlug: "basic",
      ...extra,
    }),
  };
}

function renderGate() {
  return render(
    <ProPlanGate featureName="Asystent AI" featureDescription="Opis">
      <div data-testid="pro-content">Pro content</div>
    </ProPlanGate>,
  );
}

describe("ProPlanGate — aiAvailable z serwera", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  it("plan efektywny Basic, aiTier full z serwera: treść AI (dostęp nie wynika z planu)", async () => {
    mockFetch.mockResolvedValueOnce(currentResponse({ aiAvailable: true, aiTier: "full" }));
    renderGate();
    await waitFor(() => expect(screen.getByTestId("pro-content")).toBeTruthy());
    expect(screen.queryByText(ACCESS_MESSAGE)).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith("/api/subscriptions/current", { cache: "no-store" });
  });

  it("plan efektywny Pro, aiAvailable false: bramka, bez treści AI", async () => {
    mockFetch.mockResolvedValueOnce(
      currentResponse({ effectivePlanSlug: "pro", aiAvailable: false }),
    );
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("aiTier cheap (Basic) na stronie Pro, Pro w sprzedaży: tekst odmowy z planem Pro i oznaczenie planu, bez treści AI", async () => {
    mockFetch.mockResolvedValueOnce(currentResponse({ aiAvailable: true, aiTier: "cheap" }));
    renderGate();
    await waitFor(() => expect(screen.getByText(AI_PRO_ONLY_MESSAGE)).toBeTruthy());
    expect(AI_PRO_ONLY_MESSAGE).toContain("w planie Pro");
    expect(screen.getByText(PRO_FEATURE_BADGE)).toBeTruthy();
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("AI wyłączone przy pełnym dostępie (access.mode full, aiAvailable false): tekst o wyłączonym AI, nie o subskrypcji", async () => {
    mockFetch.mockResolvedValueOnce(
      currentResponse({
        aiAvailable: false,
        aiTier: "none",
        access: { state: "trialing", mode: "full", planSlug: "basic", until: "2026-01-01T00:00:00Z" },
      }),
    );
    renderGate();
    await waitFor(() => expect(screen.getByText(AI_DISABLED_MESSAGE)).toBeTruthy());
    expect(screen.queryByText(ACCESS_MESSAGE)).toBeNull();
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("brak AI przy dostępie tylko do odczytu: tekst o subskrypcji", async () => {
    mockFetch.mockResolvedValueOnce(
      currentResponse({
        aiAvailable: false,
        aiTier: "none",
        access: { state: "trial_expired", mode: "read_only", planSlug: "basic", until: null },
      }),
    );
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByText(AI_DISABLED_MESSAGE)).toBeNull();
  });

  it("aiTier full przy aiAvailable false (sprzeczne pola): bramka (fail-closed)", async () => {
    mockFetch.mockResolvedValueOnce(currentResponse({ aiAvailable: false, aiTier: "full" }));
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("aiAvailable true bez pola aiTier (starsza odpowiedź): bramka", async () => {
    mockFetch.mockResolvedValueOnce(currentResponse({ aiAvailable: true }));
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("brak pola aiAvailable (plan efektywny Pro): bramka", async () => {
    mockFetch.mockResolvedValueOnce(currentResponse({ effectivePlanSlug: "pro" }));
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("błąd HTTP odczytu: bramka", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
    renderGate();
    await waitFor(() => expect(screen.getByText(ACCESS_MESSAGE)).toBeTruthy());
    expect(screen.queryByTestId("pro-content")).toBeNull();
  });

  it("przed odpowiedzią serwera: ani treść AI, ani bramka", () => {
    mockFetch.mockReturnValueOnce(new Promise(() => {}));
    renderGate();
    expect(screen.queryByTestId("pro-content")).toBeNull();
    expect(screen.queryByText(ACCESS_MESSAGE)).toBeNull();
  });
});
