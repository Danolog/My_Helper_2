"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";

const LABELS: Record<string, string> = {
  dashboard: "Dziś",
  calendar: "Kalendarz",
  clients: "Klienci",
  import: "Przenieś klientki",
  services: "Usługi",
  employees: "Pracownicy",
  gallery: "Galeria",
  products: "Magazyn",
  promotions: "Promocje",
  reports: "Raporty",
  revenue: "Przychody",
  cancellations: "Anulacje",
  "employee-occupancy": "Obciążenie pracowników",
  "employee-payroll": "Wynagrodzenia",
  "employee-popularity": "Popularność pracowników",
  materials: "Materiały",
  "materials-profitloss": "Rentowność materiałów",
  "monthly-comparison": "Porównanie miesięcy",
  "yearly-comparison": "Porównanie lat",
  "service-profitability": "Rentowność usług",
  "services-popularity": "Popularność usług",
  "ai-assistant": "Asystent AI",
  "ai-recommendations": "Rekomendacje AI",
  "content-generator": "Generator treści",
  subscription: "Subskrypcja",
  settings: "Ustawienia",
  booking: "Rezerwacja",
  appointments: "Wizyty",
  invoices: "Faktury",
  payments: "Płatności",
  notifications: "Powiadomienia",
  schedule: "Grafik",
  newsletters: "Newslettery",
  business: "Biznes",
  trends: "Trendy",
  loyalty: "Lojalność",
  salon: "Salon",
  "promo-codes": "Kody promocyjne",
  finance: "Prowizje",
  reviews: "Opinie",
  "waiting-list": "Lista oczekujących",
  results: "Wyniki",
};

/**
 * Sekcje, których strony nie leżą pod adresem rodzica w menu: okruszek
 * rodzica wchodzi przed nie, żeby powrót prowadził tam, skąd się wchodzi
 * (usługi i pracownicy są kafelkami huba „Ustawienia”).
 */
const SECTION_PARENTS: Record<string, { href: string; label: string }> = {
  services: { href: "/dashboard/settings", label: "Ustawienia" },
  employees: { href: "/dashboard/settings", label: "Ustawienia" },
};

function isUuid(segment: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment);
}

export function DashboardBreadcrumbs() {
  const pathname = usePathname();

  const segments = pathname.split("/").filter(Boolean);
  // Skip if we're on exact /dashboard
  if (segments.length <= 1) return null;

  const crumbs = segments.flatMap((segment, index) => {
    const href = "/" + segments.slice(0, index + 1).join("/");
    const label = isUuid(segment)
      ? "Szczegóły"
      : LABELS[segment] || segment;
    const isLast = index === segments.length - 1;
    const crumb = { href, label, isLast };
    // Rodzic tylko dla sekcji tuż pod /dashboard, nie dla zagnieżdżonych
    // segmentów o tej samej nazwie (np. /dashboard/reports/…/services).
    const parent = index === 1 ? SECTION_PARENTS[segment] : undefined;

    return parent ? [{ ...parent, isLast: false }, crumb] : [crumb];
  });

  return (
    <nav
      aria-label="Ścieżka nawigacji"
      className="flex items-center gap-1 px-4 md:px-6 py-2 text-sm text-muted-foreground border-b bg-background/50"
    >
      {crumbs.map((crumb, i) => (
        <span key={crumb.href} className="flex items-center gap-1">
          {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
          {crumb.isLast ? (
            <span className="font-medium text-foreground truncate max-w-[200px]">
              {crumb.label}
            </span>
          ) : (
            <Link
              href={crumb.href}
              className="hover:text-foreground transition-colors truncate max-w-[200px]"
            >
              {crumb.label}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}
