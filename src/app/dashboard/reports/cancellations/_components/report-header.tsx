"use client";

import { Download, TrendingDown, FileText } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { Button } from "@/components/ui/button";
import type { ReportData } from "../_types";

interface ReportHeaderProps {
  reportData: ReportData | null;
  onExportPDF: () => void;
  onExportCSV: () => void;
}

export function ReportHeader({
  reportData,
  onExportPDF,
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
            <TrendingDown className="h-6 w-6 text-destructive" />
            Utracony przychód z anulacji
          </h1>
          <p className="text-muted-foreground text-sm">
            Analiza utraconego przychodu z anulowanych wizyt z uwzględnieniem
            zastępstw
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
