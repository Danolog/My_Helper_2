"use client";

import Link from "next/link";
import {
  BarChart3,
  DollarSign,
  Package,
  TrendingUp,
  Users,
  Scissors,
  Percent,
  XCircle,
  CalendarRange,
  CalendarDays,
  Wallet,
  Globe,
} from "lucide-react";
import { BACK_TARGETS } from "@/components/dashboard/back-link";
import { useModuleEnabled } from "@/components/dashboard/modules-provider";
import { usePlanFeatureState } from "@/components/dashboard/plan-scope-provider";
import { RoleGate } from "@/components/dashboard/role-gate";
import { PageShell } from "@/components/layout/page-shell";
import { PlanProCard } from "@/components/subscription/plan-feature-gate";
import { BASIC_REPORT_SLUGS } from "@/lib/features";

const REPORT_GROUPS = [
  {
    title: "Finansowe",
    items: [
      {
        label: "Przychody",
        description: "Analiza przychodów salonu w wybranym okresie",
        href: "/dashboard/reports/revenue",
        icon: DollarSign,
      },
      {
        label: "Materiały",
        description: "Zużycie materiałów i kosztów produktów",
        href: "/dashboard/reports/materials",
        icon: Package,
      },
      {
        label: "Rentowność usług",
        description: "Analiza zyskowności poszczególnych usług",
        href: "/dashboard/reports/service-profitability",
        icon: TrendingUp,
      },
      {
        label: "Zysk/Strata materiałów",
        description: "Porównanie kosztów materiałów z przychodami",
        href: "/dashboard/reports/materials-profitloss",
        icon: BarChart3,
      },
    ],
  },
  {
    title: "Pracownicy",
    items: [
      {
        label: "Obciążenie pracowników",
        description: "Analiza obłożenia i wydajności zespołu",
        href: "/dashboard/reports/employee-occupancy",
        icon: Users,
      },
      {
        label: "Popularność pracowników",
        description: "Ranking pracowników wg liczby wizyt",
        href: "/dashboard/reports/employee-popularity",
        icon: Users,
      },
      {
        label: "Wynagrodzenia",
        description: "Raport wynagrodzeń i prowizji pracowników",
        href: "/dashboard/reports/employee-payroll",
        icon: Wallet,
      },
    ],
  },
  {
    title: "Marketing",
    items: [
      {
        label: "Skąd przyszły rezerwacje",
        description: "Rezerwacje online według linku, z którego przyszła klientka",
        href: "/dashboard/reports/booking-sources",
        icon: Globe,
      },
      {
        label: "Popularność usług",
        description: "Ranking najczęściej rezerwowanych usług",
        href: "/dashboard/reports/services-popularity",
        icon: Scissors,
      },
      {
        label: "Efektywność promocji",
        description: "Analiza skuteczności kampanii promocyjnych",
        href: "/dashboard/reports/promotions",
        icon: Percent,
      },
      {
        label: "Anulacje",
        description: "Statystyki odwołań i anulowanych wizyt",
        href: "/dashboard/reports/cancellations",
        icon: XCircle,
      },
    ],
  },
  {
    title: "Porównania",
    items: [
      {
        label: "Porównanie miesięczne",
        description: "Zestawienie wyników miesiąc do miesiąca",
        href: "/dashboard/reports/monthly-comparison",
        icon: CalendarRange,
      },
      {
        label: "Porównanie roczne",
        description: "Zestawienie wyników rok do roku",
        href: "/dashboard/reports/yearly-comparison",
        icon: CalendarDays,
      },
    ],
  },
];

export default function ReportsHubPage() {
  return (
    <RoleGate allow={["owner"]}>
      <ReportsHubPageInner />
    </RoleGate>
  );
}

function ReportsHubPageInner() {
  // Raporty zaawansowane: plan daje funkcję ORAZ moduł jest włączony. Na Basic
  // zamiast nich karta „Dostępne w planie Pro” (ukrycie dopiero przy znanym planie).
  const advancedPlanState = usePlanFeatureState("reportsAdvanced");
  const advancedProOnly = advancedPlanState === "pro-only";
  const reportsAdvanced = useModuleEnabled("reportsAdvanced") && !advancedProOnly;
  const groups = reportsAdvanced
    ? REPORT_GROUPS
    : REPORT_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          BASIC_REPORT_SLUGS.includes(item.href.split("/").pop() ?? ""),
        ),
      })).filter((group) => group.items.length > 0);

  return (
    <PageShell
      title="Raporty"
      description="Analizuj wyniki salonu i podejmuj lepsze decyzje"
      icon={BarChart3}
      backHref={BACK_TARGETS.results.href}
      backLabel={BACK_TARGETS.results.label}
      width="wide"
    >
      <div className="space-y-8">
        {groups.map((group) => (
          <div key={group.title}>
            <h2 className="text-lg font-semibold mb-4">{group.title}</h2>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="p-5 border rounded-lg space-y-2 hover:bg-accent/50 transition-colors group"
                  >
                    <div className="flex items-center gap-3">
                      <Icon className="h-5 w-5 text-primary shrink-0" />
                      <h3 className="font-medium group-hover:text-primary transition-colors">
                        {item.label}
                      </h3>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {item.description}
                    </p>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
        {advancedProOnly && <PlanProCard feature="reportsAdvanced" variant="inline" />}
      </div>
    </PageShell>
  );
}
