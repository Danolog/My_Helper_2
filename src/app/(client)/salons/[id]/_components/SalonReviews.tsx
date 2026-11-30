"use client";

import { Star } from "lucide-react";
import { HEADING_FONT_CLASS, formatRating } from "../_lib/salon-profile";

interface SalonReviewsProps {
  averageRating: number | null;
}

/**
 * Opinie: średnia ocena z katalogu (/api/salons/[id]). Treści opinii nie ma w
 * żadnym publicznym endpoincie, a moduł opinii jest zamrożony (`reviews`) —
 * wtedy średnia przychodzi jako null i sekcja się nie pokazuje.
 */
export function SalonReviews({ averageRating }: SalonReviewsProps) {
  if (averageRating === null || averageRating <= 0) return null;

  return (
    <section aria-labelledby="salon-opinie" data-testid="salon-reviews">
      <h2 id="salon-opinie" className={`${HEADING_FONT_CLASS} mb-3 text-2xl`}>
        Opinie
      </h2>
      <div className="flex items-center gap-3 rounded-2xl border bg-card px-5 py-4">
        <Star className="size-6 fill-current text-primary" aria-hidden="true" />
        <p>
          <span className={`${HEADING_FONT_CLASS} text-2xl tabular-nums`}>{formatRating(averageRating)}</span>
          <span className="text-muted-foreground"> / 5 — średnia ocen klientów salonu</span>
        </p>
      </div>
    </section>
  );
}
