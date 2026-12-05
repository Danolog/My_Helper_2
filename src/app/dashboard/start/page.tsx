import { redirect } from "next/navigation";
import { RoleGate } from "@/components/dashboard/role-gate";
import { WizardStartShell, type WizardStartView } from "@/components/onboarding/wizard-shell";
import { isDemoSalon } from "@/lib/demo-salon";
import { isOnboardingWizardOn } from "@/lib/features";
import { readWizardSalonAccess } from "@/lib/onboarding/wizard-gate-server";
import { getSalonContext } from "@/lib/salon-context";
import { salonReadOnlyMessage } from "@/lib/salon-read-only";

/**
 * `/dashboard/start` — kreator zakładania salonu 4.0 (spec 1.1, ekrany 2
 * i 4; ekran 3 w PR-2). Flaga `ONBOARDING_WIZARD` wyłączona → `/dashboard`. Konto bez
 * salonu → `/dashboard` (layout pokazuje tam ekran 1). Tylko właściciel
 * (`RoleGate`); pracownik i recepcja widzą kartę braku uprawnień. Salon demo
 * i salon tylko do odczytu: komunikat zamiast formularzy. Powłoka bez paska
 * bocznego i dolnej nawigacji: `DashboardChrome` w layoucie.
 */
export default async function WizardStartPage() {
  if (!isOnboardingWizardOn()) redirect("/dashboard");
  const ctx = await getSalonContext();
  if (!ctx) redirect("/dashboard");

  // Treść kreatora tylko dla właściciela; inne role dostają z RoleGate samą kartę braku uprawnień.
  if (ctx.role !== "owner") return <RoleGate allow={["owner"]}>{null}</RoleGate>;

  let view: WizardStartView;
  if (isDemoSalon(ctx.salonId)) {
    view = { kind: "demo" };
  } else {
    const access = await readWizardSalonAccess(ctx.salonId);
    view =
      access.mode === "full"
        ? { kind: "steps", salonId: ctx.salonId }
        : { kind: "readOnly", message: salonReadOnlyMessage(access.state, "staff") };
  }

  return (
    <RoleGate allow={["owner"]}>
      <WizardStartShell view={view} />
    </RoleGate>
  );
}
