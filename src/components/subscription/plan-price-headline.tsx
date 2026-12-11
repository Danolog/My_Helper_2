import {
  PRICE_NET_FOOTNOTE,
  PRICE_VAT_FOOTNOTE,
  planNetStarText,
  pilotPriceBreakdown,
  pilotPriceMonthly,
  pilotRegularPriceText,
  planPriceBreakdown,
  planPriceMonthly,
} from "@/lib/plan-price";
import { cn } from "@/lib/utils";

/**
 * Cena planu w interfejsie: jedyne miejsce, w którym składamy cenę miesięczną.
 *
 * Cennik i karty planów (decyzja 08.12): cena netto z gwiazdką,
 * „49 zł* / miesiąc” (PlanNetPriceHeadline), a na dole cennika lub karty
 * przypis „* Ceny netto. Do ceny doliczamy 23% VAT.” (PlanNetPriceFootnote).
 *
 * Zakup (okno z polem zgody na regulamin): kwota brutto, którą pobierze
 * płatność, np. „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”
 * (PlanPriceHeadline). Dopisek z netto i stawką VAT stoi obok mniejszym
 * drukiem i jest zwykłym tekstem, więc czytnik ekranu czyta go razem z kwotą.
 *
 * Które pliki pokazują którą cenę, pilnuje marketing-truth.test.ts.
 */
interface PlanNetPriceHeadlineProps {
  /** Cena netto planu w złotych, np. "49.00" albo 49; nieprawidłowa rzuca wyjątek (netGrosze). */
  price: string | number;
  className?: string;
  "data-testid"?: string;
  /** Id przypisu (PlanNetPriceFootnote id=...): cena z gwiazdką wskazuje go przez aria-describedby. */
  footnoteId?: string;
}

export function PlanNetPriceHeadline({
  price,
  className,
  "data-testid": testId = "plan-price",
  footnoteId,
}: PlanNetPriceHeadlineProps) {
  return (
    <span className={className} data-testid={testId} aria-describedby={footnoteId}>
      {planNetStarText(price)}
      <span className="text-xs font-normal text-muted-foreground" data-testid={`${testId}-period`}>
        {" / miesiąc"}
      </span>
    </span>
  );
}

/** Przypis „* Ceny netto. Do ceny doliczamy 23% VAT.” małym drukiem, na dole cennika lub karty planu. */
export function PlanNetPriceFootnote({ className, id }: PlanPriceFootnoteProps) {
  return (
    <p
      id={id}
      className={cn("text-xs text-muted-foreground", className)}
      data-testid="plan-price-footnote"
    >
      {PRICE_NET_FOOTNOTE}
    </p>
  );
}

interface PlanPriceHeadlineProps {
  /** Cena netto planu w złotych, np. "49.00" albo 49; nieprawidłowa rzuca wyjątek (netGrosze). */
  price: string | number;
  className?: string;
  "data-testid"?: string;
}

export function PlanPriceHeadline({
  price,
  className,
  "data-testid": testId = "plan-price-gross",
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

/**
 * Kwota w oknie zakupu z rabatem pilotażowym (teksty prawne pilotażu, §3.2):
 * kwota główna po rabacie, np. „30,14 zł/miesiąc”, a obok mniejszym drukiem
 * „brutto (24,50 zł netto + 23% VAT) przez pierwsze 6 miesięcznych opłat,
 * z rabatem pilotażowym 50%. Od 7. opłaty: 60,27 zł/miesiąc brutto (49 zł
 * netto + 23% VAT).” Cały tekst równy `pilotPriceHeadline`.
 */
export function PilotPlanPriceHeadline({
  price,
  className,
  "data-testid": testId = "plan-price-pilot",
}: PlanPriceHeadlineProps) {
  return (
    <span className={className} data-testid={testId}>
      {pilotPriceMonthly(price)}
      <span className="text-xs font-normal text-muted-foreground" data-testid={`${testId}-breakdown`}>
        {" "}
        {pilotPriceBreakdown(price)} {pilotRegularPriceText(price)}
      </span>
    </span>
  );
}

interface PlanPriceFootnoteProps {
  className?: string;
  /** Unikalny id (useId w miejscu użycia), do którego odsyła aria-describedby ceny z gwiazdką. */
  id?: string;
}

/** Przypis „Ceny brutto, zawierają 23% VAT.” małym drukiem, w oknie zakupu z kwotami brutto. */
export function PlanPriceFootnote({ className }: PlanPriceFootnoteProps) {
  return (
    <p
      className={cn("text-xs text-muted-foreground", className)}
      data-testid="plan-price-gross-footnote"
    >
      {PRICE_VAT_FOOTNOTE}
    </p>
  );
}
