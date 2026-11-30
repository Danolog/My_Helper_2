"use client";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { DateRangeFilter } from "@/components/reports/date-range-filter";
import { ReportSkeleton } from "@/components/skeletons";
import { PayrollFilters } from "./_components/PayrollFilters";
import { PayrollHeader } from "./_components/PayrollHeader";
import { PayrollSummary } from "./_components/PayrollSummary";
import { PayrollTable } from "./_components/PayrollTable";
import { usePayrollData } from "./_hooks/use-payroll-data";

export default function EmployeePayrollReportPage() {
  return (
    <ModuleGate module="reportsAdvanced">
      <EmployeePayrollReportPageInner />
    </ModuleGate>
  );
}

function EmployeePayrollReportPageInner() {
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
    expandedEmployee,
    toggleEmployeeExpand,
    fetchReport,
    handleExport,
    handleExportPDF,
  } = usePayrollData();

  return (
    <div className="container mx-auto p-6">
      <PayrollHeader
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

      <PayrollFilters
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
      {reportData && !loading && (
        <>
          <PayrollSummary reportData={reportData} />
          <PayrollTable
            reportData={reportData}
            expandedEmployee={expandedEmployee}
            onToggleExpand={toggleEmployeeExpand}
          />
        </>
      )}
    </div>
  );
}
