"use client";

import dynamic from "next/dynamic";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { PopularityFilters } from "./_components/PopularityFilters";
import { PopularityHeader } from "./_components/PopularityHeader";
import { usePopularityData } from "./_hooks/use-popularity-data";

const PopularityChart = dynamic(
  () => import("./_components/PopularityChart").then((m) => m.PopularityChart),
);
const PopularityTable = dynamic(
  () => import("./_components/PopularityTable").then((m) => m.PopularityTable),
);

export default function EmployeePopularityReportPage() {
  const {
    reportData,
    loading,
    salonLoading,
    error,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    fetchReport,
    handleExportCSV,
    handleExportPDF,
    maxBookings,
  } = usePopularityData();

  return (
    <div className="container mx-auto p-6">
      <PopularityHeader
        reportData={reportData}
        onExportPDF={handleExportPDF}
        onExportCSV={handleExportCSV}
      />

      <DateRangeFilter
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        onApply={fetchReport}
        loading={loading}
      />

      {/* Error */}
      {error && (
        <div className="bg-destructive/10 border border-destructive/30 text-destructive p-4 rounded-lg mb-6">
          {error}
        </div>
      )}

      {/* Loading */}
      {(salonLoading || loading) && (
        <ReportSkeleton />
      )}

      {/* Report content */}
      {reportData && !loading && (
        <>
          <PopularityFilters reportData={reportData} />

          <PopularityChart
            employees={reportData.employees}
            maxBookings={maxBookings}
          />

          <PopularityTable reportData={reportData} />
        </>
      )}
    </div>
  );
}
