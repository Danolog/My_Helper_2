"use client";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { ProfitabilityChart } from "./_components/ProfitabilityChart";
import { ProfitabilityFilters } from "./_components/ProfitabilityFilters";
import { ProfitabilityHeader } from "./_components/ProfitabilityHeader";
import { ProfitabilityTable } from "./_components/ProfitabilityTable";
import { useProfitabilityData } from "./_hooks/use-profitability-data";

export default function ServiceProfitabilityPage() {
  return (
    <ModuleGate module="reportsAdvanced">
      <ServiceProfitabilityPageInner />
    </ModuleGate>
  );
}

function ServiceProfitabilityPageInner() {
  const {
    reportData,
    loading,
    salonLoading,
    error,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    activeTab,
    setActiveTab,
    fetchReport,
    handleExportCSV,
    handleExportPDF,
  } = useProfitabilityData();

  return (
    <div className="container mx-auto p-6">
      <ProfitabilityHeader
        reportData={reportData}
        onExportPDF={handleExportPDF}
        onExportCSV={handleExportCSV}
      />

      {/* Date range filter */}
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
          <ProfitabilityFilters
            activeTab={activeTab}
            onTabChange={setActiveTab}
          />

          {activeTab === "summary" && (
            <ProfitabilityChart reportData={reportData} />
          )}

          {activeTab === "details" && (
            <ProfitabilityTable reportData={reportData} />
          )}
        </>
      )}
    </div>
  );
}
