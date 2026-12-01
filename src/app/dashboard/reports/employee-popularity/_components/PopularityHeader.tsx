"use client";

import { Download, Trophy, FileText } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { Button } from "@/components/ui/button";
import type { ReportData } from "../_types";

interface PopularityHeaderProps {
  reportData: ReportData | null;
  onExportPDF: () => void;
  onExportCSV: () => void;
}

export function PopularityHeader({
  reportData,
  onExportPDF,
  onExportCSV,
}: PopularityHeaderProps) {
  const exportDisabled = !reportData || reportData.summary.totalBookings === 0;

  return (
    <>
      <BackLink {...BACK_TARGETS.reports} className="mb-2" />
      <div className="flex items-center gap-4 mb-6">
        <div className="flex-1">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Trophy className="h-6 w-6 text-warning" />
            Ranking popularności pracowników
          </h1>
          <p className="text-muted-foreground text-sm">
            Najczęściej wybierani pracownicy z retencją klientów i ocenami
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
