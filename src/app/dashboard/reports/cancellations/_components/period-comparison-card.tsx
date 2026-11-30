"use client";

import { TrendingUp, TrendingDown, Minus, Scale } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReportData } from "../_types";

interface PeriodComparisonCardProps {
  reportData: ReportData;
}

export function PeriodComparisonCard({
  reportData,
}: PeriodComparisonCardProps) {
  const { comparison } = reportData;
  if (!comparison) return null;

  const deltaNetLost = parseFloat(comparison.deltas.netLostRevenue);

  return (
    <Card className="mb-6 border-info/30 bg-info/5">
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <Scale className="h-5 w-5 text-info" />
          Porównanie okresów
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Current period */}
          <div>
            <p className="text-sm text-muted-foreground mb-1">Bieżący okres</p>
            <p className="text-sm font-medium">
              {reportData.filters.dateFrom} - {reportData.filters.dateTo}
            </p>
            <p className="text-lg font-bold text-destructive mt-1">
              {parseFloat(reportData.summary.netLostRevenue).toFixed(2)} zł
            </p>
            <p className="text-xs text-muted-foreground">
              {reportData.summary.cancellationCount} anulacji (
              {reportData.summary.cancellationRate}%)
            </p>
          </div>

          {/* Comparison period */}
          <div>
            <p className="text-sm text-muted-foreground mb-1">
              Okres porównawczy
            </p>
            <p className="text-sm font-medium">
              {comparison.period.dateFrom} - {comparison.period.dateTo}
            </p>
            <p className="text-lg font-bold text-destructive mt-1">
              {parseFloat(comparison.summary.netLostRevenue).toFixed(2)} zł
            </p>
            <p className="text-xs text-muted-foreground">
              {comparison.summary.cancellationCount} anulacji (
              {comparison.summary.cancellationRate}%)
            </p>
          </div>

          {/* Delta */}
          <div>
            <p className="text-sm text-muted-foreground mb-1">Zmiana</p>
            <div className="flex items-center gap-2 mt-1">
              {deltaNetLost > 0 ? (
                <TrendingUp className="h-5 w-5 text-destructive" />
              ) : deltaNetLost < 0 ? (
                <TrendingDown className="h-5 w-5 text-success" />
              ) : (
                <Minus className="h-5 w-5 text-muted-foreground" />
              )}
              <span
                className={`text-lg font-bold ${
                  deltaNetLost > 0
                    ? "text-destructive"
                    : deltaNetLost < 0
                      ? "text-success"
                      : "text-muted-foreground"
                }`}
              >
                {deltaNetLost > 0 ? "+" : ""}
                {deltaNetLost.toFixed(2)} zł
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {comparison.deltas.netLostRevenuePercent}% zmiana utraconego
              przychodu
            </p>
            <p className="text-xs text-muted-foreground">
              {parseFloat(comparison.deltas.cancellationRate) > 0 ? "+" : ""}
              {comparison.deltas.cancellationRate} pp zmiana wskaźnika anulacji
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
