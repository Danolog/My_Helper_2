"use client";

import {
  BarChart3,
  FileText,
} from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { Button } from "@/components/ui/button";
import type { ComparisonData } from "../_types";

interface YearlyComparisonHeaderProps {
  comparisonData: ComparisonData | null;
  onExportPDF: () => void;
}

export function YearlyComparisonHeader({
  comparisonData,
  onExportPDF,
}: YearlyComparisonHeaderProps) {
  return (
    <>
      <BackLink {...BACK_TARGETS.reports} className="mb-2" />
      <div className="flex items-center gap-4 mb-6">
        <div className="flex-1">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-chart-4" />
            Porównanie roczne
          </h1>
          <p className="text-muted-foreground text-sm">
            Porównaj metryki salonu rok do roku
          </p>
        </div>
        <Button
          variant="outline"
          onClick={onExportPDF}
          disabled={!comparisonData}
        >
          <FileText className="h-4 w-4 mr-2" />
          Eksport PDF
        </Button>
      </div>
    </>
  );
}
