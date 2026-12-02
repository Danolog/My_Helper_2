/**
 * Wspólny komponent ceny planu: „49 zł/miesiąc*” z gwiazdką tylko dla oka
 * i słowem „netto” dla czytnika ekranu, oraz przypis „*ceny netto”.
 * Bez stawki VAT i kwoty brutto.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { PLANS } from "@/lib/constants";
import { priceFor } from "@/lib/plan-price";

/** Tekst widoczny na ekranie: bez elementów sr-only. */
function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

/** Tekst dla czytnika ekranu: bez elementów aria-hidden. */
function screenReaderText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return clone.textContent ?? "";
}

describe("PlanPriceHeadline", () => {
  it('cena "49.00": na ekranie „49 zł/miesiąc*”', () => {
    render(<PlanPriceHeadline price="49.00" />);
    expect(visibleText(screen.getByTestId("plan-price"))).toBe("49 zł/miesiąc*");
  });

  it("gwiazdka jest aria-hidden, a czytnik dostaje „netto”", () => {
    render(<PlanPriceHeadline price="49.00" />);
    const price = screen.getByTestId("plan-price");

    const star = price.querySelector('[aria-hidden="true"]');
    expect(star?.textContent).toBe("*");
    expect(screenReaderText(price)).toBe("49 zł/miesiąc netto");
  });

  it("cena Pro z kodu (priceFor) też ma gwiazdkę i „netto”", () => {
    render(<PlanPriceHeadline price={priceFor("pro", "149.00")} />);
    const price = screen.getByTestId("plan-price");

    expect(visibleText(price)).toBe(`${PLANS.pro.priceMonthly} zł/miesiąc*`);
    expect(screenReaderText(price)).toContain("netto");
  });

  it("bez stawki VAT, kwoty brutto i „PLN”", () => {
    render(<PlanPriceHeadline price={49} />);
    expect(screen.getByTestId("plan-price").textContent).not.toMatch(/VAT|brutto|PLN|%/);
  });

  it("własny data-testid i className", () => {
    render(<PlanPriceHeadline price="79.00" data-testid="plan-price-pro" className="text-3xl" />);
    expect(screen.getByTestId("plan-price-pro")).toHaveClass("text-3xl");
  });

  it('nieprawidłowa cena ("49,00") rzuca wyjątek jak netGrosze', () => {
    expect(() => render(<PlanPriceHeadline price="49,00" />)).toThrow();
  });
});

describe("PlanPriceFootnote", () => {
  it("przypis „*ceny netto” małym drukiem w kolorze z tokenu", () => {
    render(<PlanPriceFootnote className="mt-2" />);
    const footnote = screen.getByTestId("plan-price-footnote");

    expect(footnote).toHaveTextContent(/^\*ceny netto$/);
    expect(footnote).toHaveClass("text-xs", "text-muted-foreground", "mt-2");
    expect(footnote.textContent).not.toMatch(/VAT|brutto|%/);
  });
});
