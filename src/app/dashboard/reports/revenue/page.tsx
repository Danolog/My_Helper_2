"use client";

import dynamic from "next/dynamic";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { EmployeeFilterCard } from "./_components/employee-filter-card";
import { ReportHeader } from "./_components/report-header";
import { SummaryCards } from "./_components/summary-cards";
import { TabNavigation } from "./_components/tab-navigation";
import { useRevenueData } from "./_hooks/use-revenue-data";

const ServiceBreakdownTab = dynamic(
  () => import("./_components/service-breakdown-tab").then((m) => m.ServiceBreakdownTab),
);
const EmployeeBreakdownTab = dynamic(
  () => import("./_components/employee-breakdown-tab").then((m) => m.EmployeeBreakdownTab),
);
const TrendTab = dynamic(
  () => import("./_components/trend-tab").then((m) => m.TrendTab),
);

export default function RevenueReportPage() {
  const {
    reportData,
    loading,
    salonLoading,
    error,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    selectedEmployeeIds,
    setSelectedEmployeeIds,
    activeTab,
    setActiveTab,
    fetchReport,
    handleExport,
    handleExportPDF,
  } = useRevenueData();

  return (
    <div className="container mx-auto p-6">
      <ReportHeader
        reportData={reportData}
        onExportPDF={handleExportPDF}
        onExportExcel={() => handleExport("xlsx")}
        onExportCSV={() => handleExport("csv")}
      />

      <DateRangeFilter
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        onApply={fetchReport}
        loading={loading}
      />

      <EmployeeFilterCard
        selectedEmployeeIds={selectedEmployeeIds}
        onSelectionChange={setSelectedEmployeeIds}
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
      {reportData && !loading && !salonLoading && (
        <>
          <SummaryCards reportData={reportData} />
          <TabNavigation activeTab={activeTab} onTabChange={setActiveTab} />

          {activeTab === "service" && (
            <ServiceBreakdownTab reportData={reportData} />
          )}
          {activeTab === "employee" && (
            <EmployeeBreakdownTab reportData={reportData} />
          )}
          {activeTab === "trend" && (
            <TrendTab reportData={reportData} />
          )}
        </>
      )}
    </div>
  );
}
