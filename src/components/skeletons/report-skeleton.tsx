import { CardGridBones } from "./card-grid-skeleton";
import { LoadingRegion } from "./loading-region";
import { TableBones } from "./table-skeleton";

interface ReportSkeletonProps {
  /** Kafelki podsumowania nad tabelą. */
  summaryCards?: number | undefined;
  rows?: number | undefined;
  columns?: number | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

/** Raport w trakcie generowania: kafelki podsumowania i tabela wyników. */
export function ReportSkeleton({
  summaryCards = 3,
  rows = 5,
  columns = 4,
  label = "Generowanie raportu…",
  className,
}: ReportSkeletonProps) {
  return (
    <LoadingRegion label={label} className={className}>
      <div className="space-y-6">
        <CardGridBones cards={summaryCards} size="compact" gridClassName="grid gap-4 md:grid-cols-3" />
        <TableBones rows={rows} columns={columns} />
      </div>
    </LoadingRegion>
  );
}
