/**
 * Wspólny komponent ceny planu.
 * Cennik i karty planów: PlanNetPriceHeadline „49 zł* / miesiąc” i przypis
 * PlanNetPriceFootnote „* Ceny netto. Do ceny doliczamy 23% VAT.”.
 * Okno zakupu: PlanPriceHeadline z kwotą brutto („60,27 zł/miesiąc”)
 * i dopiskiem „brutto (49 zł netto + 23% VAT)” oraz przypis o cenach brutto.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import {
  PlanNetPriceFootnote,
  PlanNetPriceHeadline,
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { PLANS } from "@/lib/constants";
import { formatZl, planPriceHeadline, priceFor } from "@/lib/plan-price";

describe("PlanNetPriceHeadline", () => {
  it('cena PLANS.basic: „49 zł* / miesiąc”, bez kwoty brutto', () => {
    render(<PlanNetPriceHeadline price={PLANS.basic.priceMonthly} />);
    const price = screen.getByTestId("plan-price");
    expect(price.textContent).toBe(`${PLANS.basic.priceMonthly} zł* / miesiąc`);
    expect(price.textContent).not.toMatch(/brutto|60,27/);
  });

  it('cena PLANS.pro "79.00": „79 zł* / miesiąc”', () => {
    render(<PlanNetPriceHeadline price={PLANS.pro.priceMonthly.toFixed(2)} />);
    expect(screen.getByTestId("plan-price").textContent).toBe(`${PLANS.pro.priceMonthly} zł* / miesiąc`);
  });

  it("kwota z gwiazdką jako główny tekst, okres w mniejszym elemencie", () => {
    render(<PlanNetPriceHeadline price="49.50" />);
    const price = screen.getByTestId("plan-price");
    const period = screen.getByTestId("plan-price-period");
    expect(price.textContent?.startsWith("49,50 zł*")).toBe(true);
    expect(period.textContent).toBe(" / miesiąc");
    expect(period).toHaveClass("text-xs", "font-normal");
  });

  it("bez „PLN”", () => {
    render(<PlanNetPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price").textContent).not.toMatch(/PLN/);
  });

  it("własny data-testid i className", () => {
    render(<PlanNetPriceHeadline price={79} data-testid="plan-price-pro" className="text-3xl" />);
    expect(screen.getByTestId("plan-price-pro")).toHaveClass("text-3xl");
    expect(screen.getByTestId("plan-price-pro-period")).toBeInTheDocument();
  });

  it('nieprawidłowa cena ("49,00") rzuca wyjątek jak netGrosze', () => {
    expect(() => render(<PlanNetPriceHeadline price="49,00" />)).toThrow();
  });
});

describe("PlanNetPriceHeadline + PlanNetPriceFootnote: aria-describedby", () => {
  it("aria-describedby ceny wskazuje element przypisu o tym id", () => {
    render(
      <>
        <PlanNetPriceHeadline price={49} footnoteId="przypis-ceny" />
        <PlanNetPriceFootnote id="przypis-ceny" />
      </>
    );
    const describedBy = screen.getByTestId("plan-price").getAttribute("aria-describedby");
    expect(describedBy).toBe("przypis-ceny");
    expect(document.getElementById(describedBy ?? "")).toBe(screen.getByTestId("plan-price-footnote"));
  });

  it("bez footnoteId cena nie ma aria-describedby", () => {
    render(<PlanNetPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price")).not.toHaveAttribute("aria-describedby");
  });
});

describe("PlanNetPriceFootnote", () => {
  it("przypis „* Ceny netto. Do ceny doliczamy 23% VAT.” małym drukiem w kolorze z tokenu", () => {
    render(<PlanNetPriceFootnote className="mt-2" />);
    const footnote = screen.getByTestId("plan-price-footnote");

    expect(footnote.textContent).toBe("* Ceny netto. Do ceny doliczamy 23% VAT.");
    expect(footnote).toHaveClass("text-xs", "text-muted-foreground", "mt-2");
  });
});

describe("PlanPriceHeadline (okno zakupu, brutto)", () => {
  it('cena "49.00": „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”', () => {
    render(<PlanPriceHeadline price="49.00" />);
    expect(screen.getByTestId("plan-price-gross").textContent).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
  });

  it('cena "79.00": „97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)”', () => {
    render(<PlanPriceHeadline price="79.00" />);
    expect(screen.getByTestId("plan-price-gross").textContent).toBe("97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)");
  });

  it("tekst komponentu = planPriceHeadline()", () => {
    render(<PlanPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price-gross").textContent).toBe(planPriceHeadline(49));
  });

  it("dopisek z netto i VAT w osobnym, mniejszym elemencie; kwota brutto przed nim", () => {
    render(<PlanPriceHeadline price="49.00" />);
    const price = screen.getByTestId("plan-price-gross");
    const breakdown = screen.getByTestId("plan-price-gross-breakdown");

    expect(breakdown.textContent).toBe(" brutto (49 zł netto + 23% VAT)");
    expect(breakdown).toHaveClass("text-xs", "font-normal");
    expect(price.textContent?.startsWith("60,27 zł/miesiąc")).toBe(true);
    expect(breakdown).not.toHaveAttribute("aria-hidden");
  });

  it("cena Pro z kodu (priceFor): brutto z PLANS.pro.priceMonthlyGrossGrosze i netto", () => {
    render(<PlanPriceHeadline price={priceFor("pro", "149.00")} />);
    const text = screen.getByTestId("plan-price-gross").textContent ?? "";

    expect(text.startsWith(`${formatZl(PLANS.pro.priceMonthlyGrossGrosze)}/miesiąc`)).toBe(true);
    expect(text).toContain(`(${PLANS.pro.priceMonthly} zł netto + 23% VAT)`);
  });

  it("bez „PLN” i bez gwiazdki", () => {
    render(<PlanPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price-gross").textContent).not.toMatch(/PLN|\*/);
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
    const footnote = screen.getByTestId("plan-price-gross-footnote");

    expect(footnote.textContent).toBe("Ceny brutto, zawierają 23% VAT.");
    expect(footnote).toHaveClass("text-xs", "text-muted-foreground", "mt-2");
  });
});
