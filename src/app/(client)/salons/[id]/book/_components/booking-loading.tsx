"use client";

import { PageSkeleton } from "@/components/skeletons";

export function BookingLoading() {
  return (
    <PageSkeleton variant="grid" label="Ładowanie rezerwacji…" />
  );
}
