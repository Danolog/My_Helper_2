import { PRICE_NET_FOOTNOTE, planPriceMonthly } from "@/lib/plan-price";
import { cn } from "@/lib/utils";

/**
 * Cena planu w interfejsie: jedyne miejsce, w którym składamy „49 zł/miesiąc*”.
 *
 * Gwiazdka jest tylko dla oka (aria-hidden) i odsyła do PlanPriceFootnote.
 * Przypis stoi zwykle na dole karty, daleko od ceny, i w drzewie dostępności
 * nic ich nie łączy, więc czytnik ekranu zamiast gwiazdki dostaje słowo
 * „netto” (sr-only). Dzięki temu ani wzrokowo, ani czytnikiem cena nie pada
 * bez dopisku netto. Stawki VAT i kwoty brutto nie ma tu celowo (decyzja
 * z 01.12: na kartach tylko cena netto z gwiazdką).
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
      <span aria-hidden="true">*</span>
      <span className="sr-only"> netto</span>
    </span>
  );
}

interface PlanPriceFootnoteProps {
  className?: string;
}

/** Przypis „*ceny netto” małym drukiem, na dole karty lub sekcji z ceną. */
export function PlanPriceFootnote({ className }: PlanPriceFootnoteProps) {
  return (
    <p
      className={cn("text-xs text-muted-foreground", className)}
      data-testid="plan-price-footnote"
    >
      {PRICE_NET_FOOTNOTE}
    </p>
  );
}
