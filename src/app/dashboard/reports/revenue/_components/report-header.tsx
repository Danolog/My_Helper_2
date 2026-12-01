"use client";

import {
  Download,
  DollarSign,
  FileText,
  FileSpreadsheet,
} from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { Button } from "@/components/ui/button";
import type { ReportData } from "../_types";

interface ReportHeaderProps {
  reportData: ReportData | null;
  onExportPDF: () => void;
  onExportExcel: () => void;
  onExportCSV: () => void;
}

export function ReportHeader({
  reportData,
  onExportPDF,
  onExportExcel,
  onExportCSV,
}: ReportHeaderProps) {
  const exportDisabled =
    !reportData || reportData.summary.totalAppointments === 0;

  return (
    <>
      <BackLink {...BACK_TARGETS.reports} className="mb-2" />
      <div className="flex items-center gap-4 mb-6">
        <div className="flex-1">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <DollarSign className="h-6 w-6 text-success" />
            Raport przychodów
          </h1>
          <p className="text-muted-foreground text-sm">
            Analiza przychodów salonu w wybranym okresie
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={onExportPDF}
            disabled={exportDisabled}
          >
            <FileText className="h-4 w-4 mr-2" />
            Eksport PDF
          </Button>
          <Button
            variant="outline"
            onClick={onExportExcel}
            disabled={exportDisabled}
          >
            <FileSpreadsheet className="h-4 w-4 mr-2" />
            Eksport Excel
          </Button>
          <Button
            variant="outline"
            onClick={onExportCSV}
            disabled={exportDisabled}
          >
            <Download className="h-4 w-4 mr-2" />
            Eksport CSV
          </Button>
        </div>
      </div>
    </>
  );
}
