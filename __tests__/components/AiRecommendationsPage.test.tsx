/**
 * Strona /dashboard/ai-recommendations (zgłoszenie: kafelki nieresponsywne —
 * były atrapami bez linków i danych, z obietnicą cen i konkurencji).
 *
 * - poziom `full`: te same komponenty co pulpit (dzienne i tygodniowe),
 *   jedyny kafelek to link do /dashboard/ai-assistant/trends; brak atrap;
 * - Basic / brak AI: bramka, bez rekomendacji;
 * - warunek pokazania jest jeden (`canShowAiRecommendations`), jak na pulpicie;
 * - układ od 375 px: bez stałych szerokości, cel dotyku 44 px.
 */
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AiRecommendationsPage from "@/app/dashboard/ai-recommendations/page";
import { canShowAiRecommendations } from "@/lib/ai/plan-ai-limits";

let subscription: Record<string, unknown> = { aiTier: "full", loading: false };
vi.mock("@/hooks/use-subscription", () => ({ useSubscription: () => subscription }));
vi.mock("@/components/dashboard/daily-recommendations", () => ({
  DailyRecommendations: () => <div data-testid="daily-recommendations" />,
}));
vi.mock("@/components/dashboard/weekly-recommendations", () => ({
  WeeklyRecommendations: () => <div data-testid="weekly-recommendations" />,
}));

beforeEach(() => {
  subscription = { aiTier: "full", loading: false };
});

describe("strona Rekomendacje AI", () => {
  it("full: dzienne i tygodniowe rekomendacje zamiast atrap", () => {
    render(<AiRecommendationsPage />);
    expect(screen.getByTestId("daily-recommendations")).toBeTruthy();
    expect(screen.getByTestId("weekly-recommendations")).toBeTruthy();
    expect(screen.queryByText("Optymalizacja cen")).toBeNull();
    expect(screen.queryByText("Prognoza przychodów")).toBeNull();
    expect(screen.queryByText(/konkurencj/i)).toBeNull();
  });

  it("brak martwych kafelków: jedyny kafelek jest linkiem do trendów, a link ma cel 44 px", () => {
    render(<AiRecommendationsPage />);
    const trends = screen.getByText("Analiza trendów").closest("a");
    expect(trends?.getAttribute("href")).toBe("/dashboard/ai-assistant/trends");
    expect(trends?.className).toContain("min-h-11");
  });

  it.each(["cheap", "none"])("%s: bramka, bez rekomendacji", (tier) => {
    subscription = { aiTier: tier, fullAccess: false, loading: false };
    render(<AiRecommendationsPage />);
    expect(screen.queryByTestId("daily-recommendations")).toBeNull();
    expect(screen.queryByTestId("weekly-recommendations")).toBeNull();
    expect(screen.queryByText("Analiza trendów")).toBeNull();
  });

  it("jedno źródło warunku: tylko full pokazuje rekomendacje", () => {
    expect(canShowAiRecommendations("full")).toBe(true);
    expect(canShowAiRecommendations("cheap")).toBe(false);
    expect(canShowAiRecommendations("none")).toBe(false);
    const dashboard = readFileSync("src/app/dashboard/today-client.tsx", "utf8");
    expect(dashboard).toContain("canShowAiRecommendations(aiTier)");
    expect(dashboard).not.toContain('aiTier === "full"');
  });

  it("układ od 375 px: bez stałych szerokości i poziomego przewijania", () => {
    const { container } = render(<AiRecommendationsPage />);
    const html = container.innerHTML;
    expect(html).not.toMatch(/\bw-\[\d+px\]|\bmin-w-\[\d+px\]|\bwhitespace-nowrap/);
    expect(container.querySelector(".container")?.className).toContain("p-4");
  });
});
