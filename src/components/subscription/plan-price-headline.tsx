import {
  PRICE_VAT_FOOTNOTE,
  planPriceBreakdown,
  planPriceMonthly,
} from "@/lib/plan-price";
import { cn } from "@/lib/utils";

/**
 * Cena planu w interfejsie: jedyne miejsce, w którym składamy cenę miesięczną,
 * np. „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”. Kwota brutto jest
 * główna, a dopisek z netto i stawką VAT stoi obok mniejszym drukiem — ten sam
 * układ co karta odnowienia subskrypcji. Dopisek jest zwykłym tekstem, więc
 * czytnik ekranu czyta go razem z kwotą.
 *
 * Każdy plik z PlanPriceHeadline renderuje też PlanPriceFootnote albo jest
 * renderowany wewnątrz takiego pliku (pilnuje marketing-truth.test.ts).
 */
interface PlanPriceHeadlineProps {
  /** Cena netto planu w złotych, np. "49.00" albo 49; nieprawidłowa rzuca wyjątek (netGrosze). */
  price: string | number;
  className?: string;
  "data-testid"?: string;
}

export function PlanPriceHeadline({
  price,
  className,
  "data-testid": testId = "plan-price",
}: PlanPriceHeadlineProps) {
  return (
    <span className={className} data-testid={testId}>
      {planPriceMonthly(price)}
      <span className="text-xs font-normal text-muted-foreground" data-testid={`${testId}-breakdown`}>
        {" "}
        {planPriceBreakdown(price)}
      </span>
    </span>
  );
}

interface PlanPriceFootnoteProps {
  className?: string;
}

/** Przypis „Ceny brutto, zawierają 23% VAT.” małym drukiem, na dole karty lub sekcji z ceną. */
export function PlanPriceFootnote({ className }: PlanPriceFootnoteProps) {
  return (
    <p
      className={cn("text-xs text-muted-foreground", className)}
      data-testid="plan-price-footnote"
    >
      {PRICE_VAT_FOOTNOTE}
    </p>
  );
}
