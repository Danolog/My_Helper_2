import { CardGridSkeleton } from "@/components/skeletons";

/** Szkielet listy salonów, zanim segment trasy się wczyta. */
export default function SalonsLoading() {
  return (
    <div className="container mx-auto p-6">
      <CardGridSkeleton size="media" label="Ładowanie salonów…" />
    </div>
  );
}
