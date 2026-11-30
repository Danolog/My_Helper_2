"use client";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { DetailsTab } from "./_components/details-tab";
import { ProductSummaryTab } from "./_components/product-summary-tab";
import { ReportHeader } from "./_components/report-header";
import { SecondaryStats } from "./_components/secondary-stats";
import { SummaryCards } from "./_components/summary-cards";
import { TabNavigation } from "./_components/tab-navigation";
import { useMaterialsData } from "./_hooks/use-materials-data";

export default function MaterialsProfitLossPage() {
  return (
    <ModuleGate module="reportsAdvanced">
      <MaterialsProfitLossPageInner />
    </ModuleGate>
  );
}

function MaterialsProfitLossPageInner() {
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
  } = useMaterialsData();

  return (
    <div className="container mx-auto p-6">
      <ReportHeader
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

      {/* Error state */}
      {error && (
        <div className="bg-destructive/10 border border-destructive/30 text-destructive p-4 rounded-lg mb-6">
          {error}
        </div>
      )}

      {/* Loading state */}
      {(salonLoading || loading) && (
        <ReportSkeleton />
      )}

      {/* Report content */}
      {reportData && !loading && (
        <>
          <SummaryCards totals={reportData.totals} />
          <SecondaryStats totals={reportData.totals} />

          <TabNavigation activeTab={activeTab} onTabChange={setActiveTab} />

          {activeTab === "summary" && (
            <ProductSummaryTab
              summary={reportData.summary}
              totals={reportData.totals}
            />
          )}

          {activeTab === "details" && (
            <DetailsTab
              details={reportData.details}
              totals={reportData.totals}
            />
          )}
        </>
      )}
    </div>
  );
}
