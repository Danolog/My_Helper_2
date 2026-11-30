import { cn } from "@/lib/utils";
import { Bone, clampCount, LoadingRegion } from "./loading-region";

const DEFAULT_GRID = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3";

interface CardGridBonesProps {
  cards?: number | undefined;
  /** Klasy siatki, gdy domyślne 1/2/3 kolumny nie pasują do ekranu. */
  gridClassName?: string | undefined;
  /** Wysokość karty: `compact` dla kafelków liczb, `media` dla kart ze zdjęciem. */
  size?: "compact" | "default" | "media" | undefined;
}

interface CardGridSkeletonProps extends CardGridBonesProps {
  label?: string | undefined;
  className?: string | undefined;
}

/** Same kształty siatki kart. */
export function CardGridBones({ cards, gridClassName, size = "default" }: CardGridBonesProps) {
  const count = clampCount(cards, 6);
  return (
    <div className={gridClassName ?? DEFAULT_GRID}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} data-skeleton-row className="p-4 border rounded-lg space-y-3">
          {size === "media" && <Bone className="h-40 w-full rounded-md" />}
          {size === "compact" ? (
            <>
              <Bone className="h-7 w-12 mx-auto" />
              <Bone className="h-3 w-20 mx-auto" />
            </>
          ) : (
            <>
              <Bone className="h-5 w-3/5" />
              <Bone className="h-4 w-4/5" />
              <Bone className="h-4 w-2/5" />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** Siatka kart (salony, produkty, galeria, kafelki statystyk). */
export function CardGridSkeleton({ cards, gridClassName, size, label, className }: CardGridSkeletonProps) {
  return (
    <LoadingRegion label={label} className={cn(className)}>
      <CardGridBones cards={cards} gridClassName={gridClassName} size={size} />
    </LoadingRegion>
  );
}
