"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { CommandPalette } from "@/components/dashboard/command-palette";
import { DashboardBottomNav } from "@/components/dashboard/dashboard-bottom-nav";
import { DashboardBreadcrumbs } from "@/components/dashboard/dashboard-breadcrumbs";
import { DashboardMobileHeader, DashboardSidebar } from "@/components/dashboard/dashboard-sidebar";
import { isWizardPath } from "@/lib/onboarding/wizard-gate";

/**
 * Powłoka panelu salonu: pasek boczny, nagłówek na telefonie, paski
 * informacyjne (`banners` z layoutu — serwer), okruszki, dolna nawigacja
 * i paleta poleceń. Kreator 4.0 (`/dashboard/start`, D3) dostaje samą treść
 * bez nawigacji panelu: jednorazowa kolumna, w której jedyną drogą wyjścia
 * jest „Przejdę do panelu”. Salon demo i tryb tylko do odczytu kreator
 * pokazuje sam, więc paski informacyjne też są ukryte.
 */
export function DashboardChrome({ banners, children }: { banners?: ReactNode; children: ReactNode }) {
  const pathname = usePathname();

  if (isWizardPath(pathname)) {
    return <div className="min-h-screen">{children}</div>;
  }

  return (
    <div className="flex min-h-screen">
      <DashboardSidebar />
      <div className="flex-1 flex flex-col overflow-auto pb-20 md:pb-0">
        <DashboardMobileHeader />
        {banners}
        <DashboardBreadcrumbs />
        {children}
      </div>
      <DashboardBottomNav />
      <CommandPalette />
    </div>
  );
}
