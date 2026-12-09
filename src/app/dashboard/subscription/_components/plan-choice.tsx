"use client";

import { useId } from "react";
import {
  PlanNetPriceFootnote,
  PlanNetPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { PLANS } from "@/lib/constants";
import { PLANS_ON_SALE, type PlanOnSale } from "@/lib/plan-catalog";
import { netGrosze } from "@/lib/plan-price";
import { cn } from "@/lib/utils";
import type { AllPlansMap } from "../_types";
import { PlanFeatureAiNote } from "./plan-feature-ai-note";

/** Nagłówek grupy wyboru planu (także jej dostępna nazwa). */
export const PLAN_CHOICE_LABEL = "Wybierz plan";

/** Zdanie przy planie bez prawidłowej ceny na liście planów: tego planu nie da się wtedy kupić. */
export const PLAN_CHOICE_PRICE_MISSING_TEXT = "cena chwilowo niedostępna";

/**
 * Cena z wiersza planu, albo null, gdy jej brak lub ma zły format. Komponenty
 * cen rzucają przy złej cenie, a wyjątek w renderze wywróciłby cały panel.
 */
export function validPriceOrNull(price: string | undefined): string | null {
  if (price === undefined) {
    return null;
  }
  try {
    netGrosze(price);
    return price;
  } catch {
    return null;
  }
}

/** Czy panel pokazuje wybór planu: tylko gdy w sprzedaży jest więcej niż jeden plan. */
export function hasPlanChoice(): boolean {
  return PLANS_ON_SALE.length > 1;
}

interface PlanChoiceProps {
  /** Nazwa grupy pól (każde miejsce zakupu w panelu ma własną). */
  name: string;
  allPlans: AllPlansMap;
  /** Poziom AI z serwera (aiTier): przy `none` wiersze AI listy funkcji mają dopisek, jak w karcie planu. */
  aiTier: AITier;
  value: PlanOnSale;
  onValueChange: (slug: PlanOnSale) => void;
  disabled?: boolean;
  /**
   * Id przypisu o cenach netto, który już stoi w otoczeniu (np. na dole karty
   * planu). Bez niego komponent pokazuje własny przypis pod listą.
   */
  footnoteId?: string | undefined;
  className?: string;
}

/**
 * Wybór planu przy zakupie w panelu (regulamin: „Przy zakupie salon wybiera
 * plan Basic albo Pro”): po jednej opcji na plan z PLANS_ON_SALE, z nazwą
 * i ceną netto z gwiazdką oraz listą funkcji planu (`allPlans[slug].features`,
 * opis pola radio; przy poziomie AI `none` wiersze AI z dopiskiem
 * `AI_DISABLED_MESSAGE`, ta sama reguła co karta planu). Grupa wskazuje przypis „netto + 23% VAT” przez
 * aria-describedby. Kwotę brutto wybranego planu pokazuje blok zakupu.
 * Zwykłe pola radio: strzałki zmieniają wybór, etykieta obejmuje nazwę i cenę.
 */
export function PlanChoice({
  name,
  allPlans,
  aiTier,
  value,
  onValueChange,
  disabled = false,
  footnoteId,
  className,
}: PlanChoiceProps) {
  const labelId = useId();
  const ownFootnoteId = useId();
  // Podstawa id nazwy i listy funkcji każdej opcji (sufiks = slug planu).
  const optionIdBase = useId();
  const describedBy = footnoteId ?? ownFootnoteId;

  return (
    <div className={cn("flex flex-col gap-2 text-left", className)}>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        className="flex flex-col gap-2"
        data-testid="plan-choice"
      >
        <p id={labelId} className="text-sm font-medium">
          {PLAN_CHOICE_LABEL}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {PLANS_ON_SALE.map((slug) => {
            const price = validPriceOrNull(allPlans[slug]?.priceMonthly);
            const planName = allPlans[slug]?.name ?? PLANS[slug].name;
            const features = allPlans[slug]?.features ?? [];
            const checked = slug === value;
            const nameId = `${optionIdBase}-${slug}-name`;
            const featuresId = `${optionIdBase}-${slug}-features`;
            return (
              <label
                key={slug}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border bg-background p-3 text-sm transition-colors",
                  checked ? "border-primary ring-1 ring-primary" : "hover:bg-muted/50",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={slug}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onValueChange(slug)}
                  // Nazwa opcji = plan i cena; lista funkcji jako opis, nie część nazwy.
                  aria-labelledby={nameId}
                  aria-describedby={features.length > 0 ? featuresId : undefined}
                  className="mt-0.5 h-4 w-4 accent-primary"
                />
                <span className="flex flex-col gap-1">
                  <span id={nameId} className="flex flex-col">
                    <span className="font-semibold">{planName}</span>
                    {price !== null ? (
                      <PlanNetPriceHeadline
                        price={price}
                        footnoteId={describedBy}
                        data-testid={`plan-choice-price-${slug}`}
                      />
                    ) : (
                      <span
                        className="text-xs text-muted-foreground"
                        data-testid={`plan-choice-price-missing-${slug}`}
                      >
                        {PLAN_CHOICE_PRICE_MISSING_TEXT}
                      </span>
                    )}
                  </span>
                  {/* Funkcje planu z listy planów (te same dane co karta planu): salon widzi, co daje każdy plan. */}
                  {features.length > 0 && (
                    <ul
                      id={featuresId}
                      className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground"
                      data-testid={`plan-choice-features-${slug}`}
                    >
                      {features.map((feature) => (
                        <li key={feature}>
                          {feature}
                          <PlanFeatureAiNote feature={feature} aiTier={aiTier} />
                        </li>
                      ))}
                    </ul>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </div>
      {footnoteId === undefined && <PlanNetPriceFootnote id={ownFootnoteId} />}
    </div>
  );
}
