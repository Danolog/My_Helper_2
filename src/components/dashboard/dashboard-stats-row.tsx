"use client";

import Link from "next/link";
import { XCircle, TrendingUp, ArrowRight } from "lucide-react";
import { useModules } from "@/components/dashboard/modules-provider";
import { usePlanScope } from "@/components/dashboard/plan-scope-provider";
import { CardGridBones, CardGridSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isRouteEnabledForModules } from "@/lib/features";
import type { StatsProps } from "./dashboard-types";

const CANCELLATIONS_REPORT_HREF = "/dashboard/reports/cancellations";

export function DashboardStatsRow({ stats, statsLoading, statsError }: StatsProps) {
  // Raport anulacji jest raportem zaawansowanym: odnośnik przez filtr planu (jak menu).
  const showCancellationsReport = isRouteEnabledForModules(CANCELLATIONS_REPORT_HREF, useModules(), usePlanScope());
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
      {/* Last 30 Days Statistics (Feature #31) */}
      <Card data-testid="last-30-days-stats">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <TrendingUp className="h-5 w-5 text-primary" />
            Statystyki - ostatnie 30 dni
          </CardTitle>
        </CardHeader>
        <CardContent>
          {statsLoading ? (
            <CardGridSkeleton
              cards={6}
              size="compact"
              gridClassName="grid grid-cols-2 sm:grid-cols-3 gap-4"
              label="Ładowanie pulpitu…"
            />
          ) : statsError ? (
            <p className="text-sm text-destructive py-4">{statsError}</p>
          ) : stats ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold text-primary">
                  {stats.last30Days.totalAppointments}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Wszystkich wizyt</div>
              </div>
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold text-success">
                  {stats.last30Days.completedAppointments}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Zrealizowanych</div>
              </div>
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold text-success">
                  {stats.last30Days.revenue.toFixed(0)} zł
                </div>
                <div className="text-xs text-muted-foreground mt-1">Przychód</div>
              </div>
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold">
                  {stats.last30Days.avgPerDay}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Śr. wizyt/dzień</div>
              </div>
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold text-info">
                  {stats.last30Days.newClients}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Nowych klientów</div>
              </div>
              <div className="text-center p-3 rounded-lg bg-muted/50">
                <div className="text-2xl font-bold text-destructive">
                  {stats.last30Days.cancelledAppointments}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Anulowanych</div>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Cancellation Statistics (Feature #30) */}
      <Card data-testid="cancellation-stats">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <XCircle className="h-5 w-5 text-destructive" />
            Statystyki anulacji - ten miesiąc
          </CardTitle>
        </CardHeader>
        <CardContent>
          {statsLoading ? (
            <CardGridBones cards={4} size="compact" gridClassName="grid grid-cols-2 gap-4" />
          ) : statsError ? (
            <p className="text-sm text-destructive py-4">{statsError}</p>
          ) : stats ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="text-center p-3 rounded-lg bg-muted/50">
                  <div className="text-2xl font-bold">
                    {stats.cancellationStats.totalThisMonth}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Wizyt ogółem</div>
                </div>
                <div className="text-center p-3 rounded-lg bg-muted/50">
                  <div className="text-2xl font-bold text-destructive">
                    {stats.cancellationStats.cancelledThisMonth}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Anulowanych</div>
                </div>
                <div className="text-center p-3 rounded-lg bg-muted/50">
                  <div className="text-2xl font-bold text-warning">
                    {stats.cancellationStats.noShowThisMonth}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Nieobecności</div>
                </div>
                <div className="text-center p-3 rounded-lg bg-muted/50">
                  <div className={`text-2xl font-bold ${
                    stats.cancellationStats.cancellationRate > 10
                      ? "text-destructive"
                      : stats.cancellationStats.cancellationRate > 5
                        ? "text-warning"
                        : "text-success"
                  }`}>
                    {stats.cancellationStats.cancellationRate}%
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Wskaźnik anulacji</div>
                </div>
              </div>
              {showCancellationsReport && (
                <div className="text-center">
                  <Button variant="outline" size="sm" asChild>
                    <Link href={CANCELLATIONS_REPORT_HREF}>
                      Szczegółowy raport
                      <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
