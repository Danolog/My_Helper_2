/**
 * Wspólny komponent ceny planu: kwota brutto jako główna („60,27 zł/miesiąc”)
 * i dopisek „brutto (49 zł netto + 23% VAT)” obok, oraz przypis o cenach brutto.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { PLANS } from "@/lib/constants";
import { formatZl, planPriceHeadline, priceFor } from "@/lib/plan-price";

describe("PlanPriceHeadline", () => {
  it('cena "49.00": „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”', () => {
    render(<PlanPriceHeadline price="49.00" />);
    expect(screen.getByTestId("plan-price").textContent).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
  });

  it('cena "79.00": „97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)”', () => {
    render(<PlanPriceHeadline price="79.00" />);
    expect(screen.getByTestId("plan-price").textContent).toBe("97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)");
  });

  it("tekst komponentu = planPriceHeadline()", () => {
    render(<PlanPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price").textContent).toBe(planPriceHeadline(49));
  });

  it("dopisek z netto i VAT w osobnym, mniejszym elemencie; kwota brutto przed nim", () => {
    render(<PlanPriceHeadline price="49.00" />);
    const price = screen.getByTestId("plan-price");
    const breakdown = screen.getByTestId("plan-price-breakdown");

    expect(breakdown.textContent).toBe(" brutto (49 zł netto + 23% VAT)");
    expect(breakdown).toHaveClass("text-xs", "font-normal");
    expect(price.textContent?.startsWith("60,27 zł/miesiąc")).toBe(true);
    expect(breakdown).not.toHaveAttribute("aria-hidden");
  });

  it("cena Pro z kodu (priceFor): brutto z PLANS.pro.priceMonthlyGrossGrosze i netto", () => {
    render(<PlanPriceHeadline price={priceFor("pro", "149.00")} />);
    const text = screen.getByTestId("plan-price").textContent ?? "";

    expect(text.startsWith(`${formatZl(PLANS.pro.priceMonthlyGrossGrosze)}/miesiąc`)).toBe(true);
    expect(text).toContain(`(${PLANS.pro.priceMonthly} zł netto + 23% VAT)`);
  });

  it("bez „PLN” i bez gwiazdki", () => {
    render(<PlanPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price").textContent).not.toMatch(/PLN|\*/);
  });

  it("własny data-testid i className; dopisek dziedziczy testid", () => {
    render(<PlanPriceHeadline price="79.00" data-testid="plan-price-pro" className="text-3xl" />);
    expect(screen.getByTestId("plan-price-pro")).toHaveClass("text-3xl");
    expect(screen.getByTestId("plan-price-pro-breakdown")).toBeInTheDocument();
  });

  it('nieprawidłowa cena ("49,00") rzuca wyjątek jak netGrosze', () => {
    expect(() => render(<PlanPriceHeadline price="49,00" />)).toThrow();
  });
});

describe("PlanPriceFootnote", () => {
  it("przypis „Ceny brutto, zawierają 23% VAT.” małym drukiem w kolorze z tokenu", () => {
    render(<PlanPriceFootnote className="mt-2" />);
    const footnote = screen.getByTestId("plan-price-footnote");

    expect(footnote.textContent).toBe("Ceny brutto, zawierają 23% VAT.");
    expect(footnote).toHaveClass("text-xs", "text-muted-foreground", "mt-2");
  });
});
