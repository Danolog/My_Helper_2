import Link from "next/link";
import { redirect } from "next/navigation";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import { DashboardChrome } from "@/components/dashboard/dashboard-chrome";
import { DashboardReadOnlyBanner } from "@/components/dashboard/dashboard-trial-banner";
import { ModulesProvider } from "@/components/dashboard/modules-provider";
import { RoleProvider } from "@/components/dashboard/role-provider";
import { DemoSalonBanner } from "@/components/demo-salon-banner";
import { SalonSetupScreen } from "@/components/onboarding/salon-setup-screen";
import { isDemoSalon } from "@/lib/demo-salon";
import { DEFAULT_MODULES, clientHomePath, isOnboardingWizardOn } from "@/lib/features";
import { SETUP_SCREEN_COPY } from "@/lib/onboarding/wizard-copy";
import { getSalonContext } from "@/lib/salon-context";
import { isClientImportEnabled } from "@/lib/server/client-import-flag";
import { getSalonModules } from "@/lib/server/modules";
import { requireDashboardAccess } from "@/lib/session";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Faza 3 — do dashboardu wchodzi wlasciciel ORAZ aktywny pracownik/recepcja
  // z podpietym kontem. Konto bez salonu i bez powiazania widzi wylacznie
  // zakladanie salonu (bez paska bocznego i bez podstrony): po potwierdzeniu
  // e-maila wlasciciel loguje sie bez salonu i tu go zaklada. Przekierowanie
  // na /salons zostawialo go bez drogi do salonu.
  const { session, allowed, role } = await requireDashboardAccess();

  // Ta gałąź nie przerywa odpowiedzi, więc wynik serwerowej podstrony i tak
  // trafia do payloadu RSC: każda podstrona panelu musi być kliencka albo mieć
  // własną bramkę (pilnuje __tests__/app/dashboard-pages-guard.test.ts).
  if (!allowed) {
    const user = session?.user;
    if (!user) redirect("/login");
    // Ekran 1 kreatora 4.0. Do komponentu klienckiego nic z sesji (ani token,
    // ani e-mail czy imię konta): nazwę salonu wpisuje właściciel, a trasa
    // zakładania salonu bierze konto z sesji po stronie serwera. Flaga
    // kreatora liczona tu, na serwerze — przeglądarka zmiennej nie widzi.
    return (
      <main>
        <SalonSetupScreen wizardOn={isOnboardingWizardOn()} />
        <p className="pb-8 text-center text-sm text-muted-foreground">
          <Link
            href={clientHomePath()}
            className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
          >
            {SETUP_SCREEN_COPY.clientPortalLink}
          </Link>
        </p>
      </main>
    );
  }

  // Feature flags salonu (Faza 2) — rozwiązane raz na request, dostępne
  // w komponentach klienckich przez useModules(). salonId z getSalonContext
  // (nie getUserSalonId): pracownik/recepcja nie jest wlascicielem, a ma
  // widziec moduly SWOJEGO salonu. Brak salonu = domyślny chudy interfejs.
  const ctx = await getSalonContext();
  const modules = ctx ? await getSalonModules(ctx.salonId) : DEFAULT_MODULES;
  // Flaga importu klientek liczona na serwerze (czyta zmienną serwera, która
  // nie może trafić do przeglądarki); interfejs dostaje tylko true/false.
  const clientImportEnabled = isClientImportEnabled();

  return (
    <RoleProvider role={role ?? "owner"}>
      <ModulesProvider modules={modules}>
        <ClientImportFlagProvider enabled={clientImportEnabled}>
          {/* Nawigacja panelu poza kreatorem (/dashboard/start bez niej — D3). */}
          <DashboardChrome
            banners={
              <>
                {/* Salon demo: dane zmyślone, wysyłki do klientów wyłączone. */}
                {ctx && isDemoSalon(ctx.salonId) && <DemoSalonBanner variant="panel" />}
                {/* Okres próbny po terminie / subskrypcja nieaktywna: panel tylko do odczytu (D2). */}
                {ctx && <DashboardReadOnlyBanner className="mx-4 mt-4 md:mx-6" />}
              </>
            }
          >
            {children}
          </DashboardChrome>
        </ClientImportFlagProvider>
      </ModulesProvider>
    </RoleProvider>
  );
}
