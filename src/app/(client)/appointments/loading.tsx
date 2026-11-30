import { PageSkeleton } from "@/components/skeletons";

/** Szkielet „Moich wizyt”, zanim segment trasy się wczyta. */
export default function ClientAppointmentsLoading() {
  return <PageSkeleton variant="list" label="Ładowanie wizyt…" />;
}
