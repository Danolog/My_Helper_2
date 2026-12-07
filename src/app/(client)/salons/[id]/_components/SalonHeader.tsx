"use client";

import { Heart, MapPin, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isModuleFrozen } from "@/lib/features";
import { formatSalonLocality } from "@/lib/salon-city";
import {
  HEADING_FONT_CLASS,
  formatRating,
  getIndustryLabel,
  salonMonogram,
} from "../_lib/salon-profile";
import type { SalonDetail } from "../_types";

interface SalonHeaderProps {
  salon: SalonDetail;
  isFavorite: boolean;
  favoriteLoading: boolean;
  onToggleFavorite: () => void;
}

/**
 * Nagłówek wizytówki: okładka, znak z monogramem, nazwa, branża, adres, ocena.
 * Salon nie ma dziś zdjęcia okładki ani logo w danych katalogu, więc okładka
 * jest w kolorze motywu z monogramem (README makiet 3.1, „Salon bez zdjęć”).
 */
export function SalonHeader({
  salon,
  isFavorite,
  favoriteLoading,
  onToggleFavorite,
}: SalonHeaderProps) {
  const industry = getIndustryLabel(salon.industryType);
  const monogram = salonMonogram(salon.name);
  // „Dzielnica, Miasto” przy adresie; miasto pomijane, gdy adres już je zawiera.
  const locality = formatSalonLocality(salon.city, salon.district, salon.address);
  const place = [salon.address, locality].filter(Boolean).join(" · ");

  return (
    <header data-testid="salon-header">
      <div
        aria-hidden="true"
        className="relative h-40 overflow-hidden rounded-none bg-secondary sm:rounded-[20px] md:h-56"
      >
        <span
          className={`${HEADING_FONT_CLASS} absolute -bottom-8 right-6 select-none text-[10rem] leading-none text-secondary-foreground/15 md:text-[14rem]`}
        >
          {monogram}
        </span>
      </div>

      <div className="relative -mt-10 flex flex-col gap-3 px-4 sm:flex-row sm:items-end sm:gap-5 sm:px-6">
        <div
          aria-hidden="true"
          className={`${HEADING_FONT_CLASS} grid size-20 shrink-0 place-items-center rounded-full border-4 border-background bg-card text-3xl text-primary md:size-24 md:text-4xl`}
        >
          {monogram}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className={`${HEADING_FONT_CLASS} text-3xl leading-tight md:text-4xl`}>
              {salon.name}
            </h1>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              {industry && <span>{industry}</span>}
              {place && (
                <span className="inline-flex items-center gap-1" data-testid="salon-place">
                  <MapPin className="size-4" aria-hidden="true" />
                  {place}
                </span>
              )}
              {salon.averageRating !== null && salon.averageRating > 0 && (
                <span className="inline-flex items-center gap-1" data-testid="salon-rating">
                  <Star className="size-4 fill-current text-primary" aria-hidden="true" />
                  <span className="sr-only">Ocena</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {formatRating(salon.averageRating)}
                  </span>
                </span>
              )}
            </p>
          </div>

          {/* Ulubione zamrożone (`favoriteSalons`) — bez przycisku. */}
          {!isModuleFrozen("favoriteSalons") && (
            <Button
              variant={isFavorite ? "secondary" : "outline"}
              size="sm"
              onClick={onToggleFavorite}
              disabled={favoriteLoading}
              aria-pressed={isFavorite}
              className="self-start sm:self-auto"
            >
              <Heart className={isFavorite ? "fill-current" : ""} aria-hidden="true" />
              {isFavorite ? "W ulubionych" : "Dodaj do ulubionych"}
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
