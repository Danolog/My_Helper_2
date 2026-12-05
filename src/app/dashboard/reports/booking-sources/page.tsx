"use client";

import { useCallback, useEffect, useState } from "react";
import { Globe, Link2, Tag } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useSalonId } from "@/hooks/use-salon-id";
import { BOOKING_SOURCE_PARAM } from "@/lib/booking-source";
import type { BookingSourceRow } from "@/lib/reports/booking-sources";

interface ReportData {
  summary: {
    onlineBookings: number;
    withSource: number;
    withoutSource: number;
  };
  bySource: BookingSourceRow[];
}

/** Domyślny okres: ostatnie 30 dni (jak raport przychodów). */
const DEFAULT_RANGE_DAYS = 30;

function toDateString(date: Date): string {
  return date.toISOString().split("T")[0] ?? "";
}

/**
 * „Skąd przyszły rezerwacje”: liczba rezerwacji online wg źródła z linku
 * (`?zrodlo=…`) w wybranym okresie. Raport podstawowy (BASIC_REPORT_SLUGS).
 */
export default function BookingSourcesReportPage() {
  const { salonId, loading: salonLoading } = useSalonId();
  const [reportData, setReportData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [dateFrom, setDateFrom] = useState(() => {
    const from = new Date();
    from.setDate(from.getDate() - DEFAULT_RANGE_DAYS);
    return toDateString(from);
  });
  const [dateTo, setDateTo] = useState(() => toDateString(new Date()));

  const fetchReport = useCallback(
    async (signal?: AbortSignal) => {
      if (!salonId) return;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ salonId });
        if (dateFrom) params.append("dateFrom", dateFrom);
        if (dateTo) params.append("dateTo", dateTo);

        const res = await fetch(`/api/reports/booking-sources?${params.toString()}`, signal ? { signal } : {});
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error("report");
        }
        setReportData(json.data);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        setError("Nie udało się załadować raportu. Spróbuj ponownie później.");
      } finally {
        setLoading(false);
      }
    },
    [salonId, dateFrom, dateTo],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchReport(controller.signal);
    return () => controller.abort();
  }, [fetchReport]);

  return (
    <div className="container mx-auto p-6">
      <BackLink {...BACK_TARGETS.reports} className="mb-2" />
      <div className="mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Globe className="h-6 w-6 text-info" aria-hidden="true" />
          Skąd przyszły rezerwacje
        </h1>
        <p className="text-muted-foreground text-sm">
          Rezerwacje online złożone w wybranym okresie, według linku, z którego przyszła klientka
        </p>
      </div>

      <DateRangeFilter
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        onApply={() => fetchReport()}
        loading={loading}
      />

      {error && (
        <div
          role="alert"
          className="bg-destructive/10 border border-destructive/30 text-destructive p-4 rounded-lg mb-6"
        >
          {error}
        </div>
      )}

      {(salonLoading || loading) && <ReportSkeleton />}

      {reportData && !loading && !salonLoading && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <SummaryCard title="Rezerwacje online" value={reportData.summary.onlineBookings} />
            <SummaryCard title="Ze znanym źródłem" value={reportData.summary.withSource} />
            <SummaryCard title="Bez oznaczenia źródła" value={reportData.summary.withoutSource} />
          </div>

          <Card className="mb-6">
            <CardHeader>
              <CardTitle className="text-lg">Rezerwacje według źródła</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="booking-sources-table">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th scope="col" className="py-2 pr-4 font-medium">Źródło</th>
                      <th scope="col" className="py-2 pr-4 font-medium">Dopisek do linku</th>
                      <th scope="col" className="py-2 pr-4 font-medium text-right">Rezerwacje</th>
                      <th scope="col" className="py-2 font-medium text-right">Udział</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.bySource.map((row) => (
                      <tr key={row.source} className="border-b last:border-0">
                        <td className="py-2 pr-4">{row.label}</td>
                        <td className="py-2 pr-4 text-muted-foreground">
                          {row.source === "none" ? (
                            "—"
                          ) : (
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              ?{BOOKING_SOURCE_PARAM}={row.source}
                            </code>
                          )}
                        </td>
                        <td className="py-2 pr-4 text-right tabular-nums">{row.count}</td>
                        <td className="py-2 text-right tabular-nums">{row.share}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Link2 className="h-5 w-5" aria-hidden="true" />
                Jak oznaczyć link
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>
                Dopisz do linku rezerwacji dopisek z tabeli, na przykład w opisie profilu na Instagramie:{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                  …/s/twoj-salon?{BOOKING_SOURCE_PARAM}=instagram
                </code>
                . Każda rezerwacja z takiego linku policzy się w tym źródle.
              </p>
              <p className="flex items-start gap-2">
                <Tag className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                Liczymy tylko rezerwacje złożone przez klientki online. Wizyty dodane w panelu salonu nie wchodzą do raportu.
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function SummaryCard({ title, value }: { title: string; value: number }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}
