"use client";

import Link from "next/link";
import { ArrowRight, Truck } from "lucide-react";
import { useClientImportEnabled } from "@/components/dashboard/client-import-flag-provider";
import { BOOKING_CARD_ANCHOR } from "@/components/dashboard/dashboard-booking-card";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** Ile dni od założenia salonu kafelek jest na ekranie „Dziś”. */
export const MOVING_PERIOD_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Czy salon jest w okresie przeprowadzki: mniej niż `MOVING_PERIOD_DAYS` dni
 * od założenia. Brak albo nieczytelna data → false (kafelka nie pokazujemy
 * „na ślepo”). Data z przyszłości (zegar serwera przed zegarem urządzenia)
 * liczy się jako świeży salon.
 */
export function isMovingPeriod(createdAt: string | null | undefined, now: Date): boolean {
  if (!createdAt) return false;
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) return false;
  return now.getTime() - created < MOVING_PERIOD_DAYS * DAY_MS;
}

const STEPS = [
  { label: "Przenieś klientki", href: "/dashboard/clients/import" },
  { label: "Pobierz wizytówkę z kodem QR", href: `#${BOOKING_CARD_ANCHOR}` },
  { label: "Zaproś klientki", href: "/dashboard/clients/import#zaproszenia" },
] as const;

const STEP_LINK_CLASS =
  "flex min-h-11 items-center gap-3 rounded-md px-2 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Kafelek „Przeprowadzka” na ekranie „Dziś” (spec „Przeprowadzka salonu
 * w tydzień”, sekcja 3, wejście): przez 14 dni od założenia salonu, tylko
 * dla właścicielki i tylko przy włączonej fladze importu (wartość z layoutu
 * przez `ClientImportFlagProvider`, jak `ClientImportEntry`). Trzy kroki
 * z linkami; bez nazwy salonu i bez danych klientek. W trybie tylko do
 * odczytu kafelka nie ma: dwa z trzech kroków kończą się komunikatem o blokadzie.
 */
export function DashboardMovingCard({
  createdAt,
  readOnly = false,
}: {
  createdAt: string | null | undefined;
  readOnly?: boolean;
}) {
  const role = useSalonRole();
  const enabled = useClientImportEnabled();
  if (readOnly || role !== "owner" || !enabled || !isMovingPeriod(createdAt, new Date())) return null;

  return (
    <Card className="mb-6" data-testid="dashboard-moving-card">
      <CardHeader>
        <div className="flex items-center gap-3">
          <Truck className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <CardTitle className="text-lg">Przeprowadzka</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-1">
          {STEPS.map((step, index) => {
            const content = (
              <>
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">{step.label}</span>
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </>
            );
            return (
              <li key={step.href}>
                {step.href.startsWith("#") ? (
                  <a href={step.href} className={STEP_LINK_CLASS}>
                    {content}
                  </a>
                ) : (
                  <Link href={step.href} className={STEP_LINK_CLASS}>
                    {content}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
