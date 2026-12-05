import { notFound } from "next/navigation";
import { SlotAnnouncementsScreen } from "@/components/slot-announcements/slot-announcements-screen";
import { isSlotAnnouncementsOn } from "@/lib/features";
import { getSalonContext } from "@/lib/salon-context";

/**
 * „Ogłoś okienko” (`/dashboard/okienka`). Za flagą `SLOT_ANNOUNCEMENTS`:
 * wyłączona = 404, jak strona, której nie ma. Czytana przy każdym żądaniu.
 * Własna bramka (konto bez salonu → 404), bo layout panelu nie chroni
 * payloadu strony serwerowej; dane czyta trasa `/api/slot-announcements`.
 */
export const dynamic = "force-dynamic";

export default async function SlotAnnouncementsPage() {
  if (!isSlotAnnouncementsOn()) notFound();
  const ctx = await getSalonContext();
  if (!ctx) notFound();
  return <SlotAnnouncementsScreen />;
}
