"use client";

import {
  DollarSign,
  XCircle,
  Replace,
  AlertTriangle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReportData } from "../_types";

interface LostRevenueTabProps {
  reportData: ReportData;
}

export function LostRevenueTab({ reportData }: LostRevenueTabProps) {
  const { summary, byService } = reportData;

  if (summary.cancellationCount === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <DollarSign className="h-5 w-5 text-destructive" />
            Analiza utraconego przychodu
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-center py-8 text-muted-foreground">
            <DollarSign className="h-12 w-12 mx-auto mb-2 opacity-50" />
            <p>Brak anulowanych wizyt w wybranym okresie</p>
            <p className="text-sm mt-1">
              Nie utracono przychodu — świetny wynik!
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const grossLost = parseFloat(summary.grossLostRevenue);
  const netLost = parseFloat(summary.netLostRevenue);
  const replaced = parseFloat(summary.replacedRevenue);

  const netPercent = grossLost > 0 ? (netLost / grossLost) * 100 : 0;
  const replacedPercent = grossLost > 0 ? (replaced / grossLost) * 100 : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <DollarSign className="h-5 w-5 text-destructive" />
          Analiza utraconego przychodu
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-6">
          {/* Revenue breakdown visual */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-lg border bg-destructive/10 border-destructive/30">
              <div className="flex items-center gap-2 text-sm text-destructive font-medium mb-1">
                <XCircle className="h-4 w-4" />
                Całkowita wartość anulacji
              </div>
              <div className="text-2xl font-bold text-destructive">
                {grossLost.toFixed(2)} zł
              </div>
              <p className="text-xs text-destructive mt-1">
                Na podstawie cen usług ({summary.cancellationCount} wizyt)
              </p>
            </div>
            <div className="p-4 rounded-lg border bg-success/10 border-success/30">
              <div className="flex items-center gap-2 text-sm text-success font-medium mb-1">
                <Replace className="h-4 w-4" />
                Odzyskane przez zastępstwa
              </div>
              <div className="text-2xl font-bold text-success">
                -{replaced.toFixed(2)} zł
              </div>
              <p className="text-xs text-success mt-1">
                {summary.replacedCount} wizyt zastąpionych nowymi rezerwacjami
              </p>
            </div>
            <div className="p-4 rounded-lg border-2 bg-warning/10 border-warning/40">
              <div className="flex items-center gap-2 text-sm text-warning font-medium mb-1">
                <AlertTriangle className="h-4 w-4" />
                Rzeczywista strata
              </div>
              <div className="text-2xl font-bold text-warning">
                {netLost.toFixed(2)} zł
              </div>
              <p className="text-xs text-warning mt-1">
                Wartość niewypełnionych terminów
              </p>
            </div>
          </div>

          {/* Revenue bar */}
          <div>
            <p className="text-sm font-medium mb-2">
              Podział utraconego przychodu
            </p>
            <div className="w-full bg-muted rounded-lg h-10 relative overflow-hidden">
              {grossLost > 0 && (
                <>
                  {/* Net lost (orange) */}
                  <div
                    className="bg-warning h-10 absolute top-0 left-0 flex items-center justify-center"
                    style={{ width: `${netPercent}%` }}
                  >
                    {netPercent > 15 && (
                      <span className="text-xs text-warning-foreground font-medium">
                        {netLost.toFixed(0)} zł
                      </span>
                    )}
                  </div>
                  {/* Replaced (green) */}
                  <div
                    className="bg-success h-10 absolute top-0 flex items-center justify-center"
                    style={{
                      left: `${netPercent}%`,
                      width: `${replacedPercent}%`,
                    }}
                  >
                    {replacedPercent > 15 && (
                      <span className="text-xs text-success-foreground font-medium">
                        {replaced.toFixed(0)} zł
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
            <div className="flex items-center gap-6 mt-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 rounded bg-warning" />
                Rzeczywista strata ({netPercent.toFixed(0)}%)
              </div>
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 rounded bg-success" />
                Odzyskane ({replacedPercent.toFixed(0)}%)
              </div>
            </div>
          </div>

          {/* Per-service lost revenue */}
          {byService.length > 0 && (
            <div>
              <p className="text-sm font-medium mb-2">
                Utracony przychód wg usługi
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left py-2 px-2 font-medium">
                        Usługa
                      </th>
                      <th className="text-right py-2 px-2 font-medium">
                        Anulowane
                      </th>
                      <th className="text-right py-2 px-2 font-medium">
                        Całkowita wartość
                      </th>
                      <th className="text-right py-2 px-2 font-medium">
                        Odzyskane
                      </th>
                      <th className="text-right py-2 px-2 font-medium">
                        Strata netto
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {byService
                      .filter(
                        (svc) => parseFloat(svc.grossLostRevenue) > 0,
                      )
                      .sort(
                        (a, b) =>
                          parseFloat(b.netLostRevenue) -
                          parseFloat(a.netLostRevenue),
                      )
                      .map((svc) => (
                        <tr
                          key={svc.serviceId}
                          className="border-b hover:bg-muted/50"
                        >
                          <td className="py-2 px-2 font-medium">
                            {svc.serviceName}
                          </td>
                          <td className="py-2 px-2 text-right">
                            {svc.cancelled + svc.noShow}
                          </td>
                          <td className="py-2 px-2 text-right text-destructive">
                            {parseFloat(svc.grossLostRevenue).toFixed(2)} zł
                          </td>
                          <td className="py-2 px-2 text-right text-success">
                            {parseFloat(svc.replacedRevenue) > 0
                              ? `-${parseFloat(svc.replacedRevenue).toFixed(2)} zł`
                              : "-"}
                          </td>
                          <td className="py-2 px-2 text-right font-bold text-warning">
                            {parseFloat(svc.netLostRevenue).toFixed(2)} zł
                          </td>
                        </tr>
                      ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 font-bold">
                      <td className="py-2 px-2">RAZEM</td>
                      <td className="py-2 px-2 text-right">
                        {summary.cancellationCount}
                      </td>
                      <td className="py-2 px-2 text-right text-destructive">
                        {grossLost.toFixed(2)} zł
                      </td>
                      <td className="py-2 px-2 text-right text-success">
                        {replaced > 0
                          ? `-${replaced.toFixed(2)} zł`
                          : "-"}
                      </td>
                      <td className="py-2 px-2 text-right text-warning">
                        {netLost.toFixed(2)} zł
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
