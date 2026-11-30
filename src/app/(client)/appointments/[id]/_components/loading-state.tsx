"use client";

import { PageSkeleton } from "@/components/skeletons";

export function LoadingState() {
  return (
    <PageSkeleton variant="detail" label="Ładowanie wizyty…" />
  );
}
