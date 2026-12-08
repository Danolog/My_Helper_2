"use client";

import Image from "next/image";
import { shouldBypassImageOptimizer } from "@/lib/visit-photos/public-copy-url";
import Link from "next/link";
import { HEADING_FONT_CLASS } from "../_lib/salon-profile";
import type { GalleryPhoto } from "../gallery/_hooks/use-gallery-data";

/** Ile zdjęć pokazuje wizytówka; reszta jest w pełnej galerii. */
export const GALLERY_PREVIEW_LIMIT = 4;

interface SalonGalleryProps {
  salonId: string;
  photos: GalleryPhoto[];
}

/** Zdjęcie do podglądu: efekt („po”), a gdy go brak — zdjęcie „przed”. */
function previewUrl(photo: GalleryPhoto): string | null {
  return photo.afterPhotoUrl ?? photo.beforePhotoUrl;
}

export function SalonGallery({ salonId, photos }: SalonGalleryProps) {
  const preview = photos
    .filter((photo) => previewUrl(photo) !== null)
    .slice(0, GALLERY_PREVIEW_LIMIT);

  return (
    <section aria-labelledby="salon-zdjecia" data-testid="salon-gallery">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 id="salon-zdjecia" className={`${HEADING_FONT_CLASS} text-2xl`}>
          Zdjęcia
        </h2>
        <Link
          href={`/salons/${salonId}/gallery`}
          className="text-sm font-semibold text-primary underline-offset-4 hover:underline"
          data-testid="gallery-link"
        >
          Zobacz pełną galerię
        </Link>
      </div>

      {preview.length === 0 ? (
        <p className="text-sm text-muted-foreground">Salon nie dodał jeszcze zdjęć.</p>
      ) : (
        // Telefon: przewijany pas zdjęć; komputer: siatka 4 kolumn.
        <ul className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-4 sm:mx-0 sm:grid sm:grid-cols-4 sm:overflow-visible sm:px-0">
          {preview.map((photo) => (
            <li
              key={photo.id}
              className="relative aspect-[4/3] w-[72%] shrink-0 snap-start overflow-hidden rounded-[14px] bg-muted sm:aspect-square sm:w-auto"
            >
              <Image
                src={previewUrl(photo) ?? ""}
                unoptimized={shouldBypassImageOptimizer(previewUrl(photo))}
                alt={photo.description || photo.serviceName || "Zdjęcie z salonu"}
                fill
                sizes="(min-width: 640px) 25vw, 72vw"
                className="object-cover"
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
