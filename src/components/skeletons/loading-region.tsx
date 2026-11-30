import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Tekst dla czytników ekranu, gdy szkielet nie dostał własnej etykiety. */
export const DEFAULT_LOADING_LABEL = "Ładowanie…";

interface LoadingRegionProps {
  /** Co się ładuje, np. „Ładowanie klientów…”. Słyszą to tylko czytniki ekranu. */
  label?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Kontener każdego szkieletu: `aria-busy` mówi technologiom asystującym, że
 * treść jeszcze się ładuje, a ukryty tekst w `role="status"` zostaje odczytany.
 * Same kształty są `aria-hidden` — szare prostokąty nic nie znaczą dla czytnika.
 */
export function LoadingRegion({ label = DEFAULT_LOADING_LABEL, className, children }: LoadingRegionProps) {
  return (
    <div role="status" aria-busy="true" data-slot="loading-skeleton" className={className}>
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

/** Bezpieczna liczba powtórzeń: co najmniej 1, liczba całkowita. */
export function clampCount(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

/**
 * Pojedynczy kształt szkieletu. Kolor z tokenu `bg-muted` (bez nowych kolorów),
 * żeby szkielety poszły za zmianą tokenów motywu.
 */
export function Bone({ className }: { className?: string | undefined }) {
  return <Skeleton className={cn("bg-muted", className)} />;
}
