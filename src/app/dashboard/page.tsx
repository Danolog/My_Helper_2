import { redirect } from "next/navigation";
import { isOnboardingWizardOn, isOwnerMarketingConsentOn, isSlotAnnouncementsOn } from "@/lib/features";
import { wizardPathWithEntry } from "@/lib/onboarding/wizard-gate";
import { shouldOpenWizardFor } from "@/lib/onboarding/wizard-gate-server";
import { getSalonContext } from "@/lib/salon-context";
import { requireDashboardAccess } from "@/lib/session";
import TodayClient from "./today-client";

/**
 * Ekran „Dziś” panelu (`/dashboard`). Komponent serwerowy tylko dla bramki
 * kreatora 4.0 (spec 1.1, sekcja 4, D2): właścicielka salonu bez usług przy
 * włączonej fladze `ONBOARDING_WIZARD` trafia na `/dashboard/start`
 * (warunki: `shouldOpenWizard`). Treść ekranu jest kliencka — `today-client.tsx`.
 *
 * Konto bez salonu (`allowed: false`): layout panelu pokazuje ekran 1
 * zamiast podstrony, więc strona nic nie renderuje.
 */
export default async function DashboardPage() {
  const { allowed, role } = await requireDashboardAccess();
  if (!allowed) return null;

  const wizardOn = isOnboardingWizardOn();
  // Kontekst salonu (zapytanie do bazy) tylko wtedy, gdy przekierowanie jest możliwe.
  if (wizardOn && role === "owner" && (await shouldOpenWizardFor(await getSalonContext()))) {
    // Miejsce wejścia dla zdarzenia `wizard_started` (powłoka zdejmuje parametr z adresu).
    redirect(wizardPathWithEntry("przekierowanie"));
  }

  return (
    <TodayClient
      wizardOn={wizardOn}
      slotAnnouncementsOn={isSlotAnnouncementsOn()}
      marketingConsentOn={isOwnerMarketingConsentOn()}
    />
  );
}
