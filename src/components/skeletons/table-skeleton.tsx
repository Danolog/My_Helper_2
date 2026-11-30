import { Bone, clampCount, LoadingRegion } from "./loading-region";

interface TableBonesProps {
  rows?: number | undefined;
  columns?: number | undefined;
}

interface TableSkeletonProps extends TableBonesProps {
  label?: string | undefined;
  className?: string | undefined;
}

/** Same kształty tabeli: wiersz nagłówka i wiersze danych. */
export function TableBones({ rows, columns }: TableBonesProps) {
  const rowCount = clampCount(rows, 5);
  const columnCount = clampCount(columns, 4);
  // Kolumny jako siatka o równych szerokościach — kształt zbliżony do <table>,
  // bez zależności od szerokości prawdziwych kolumn.
  const gridStyle = { gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` };
  const cells = Array.from({ length: columnCount }, (_, c) => c);

  return (
    <div className="border rounded-lg overflow-hidden">
      <div className="grid gap-4 px-4 py-3 border-b" style={gridStyle}>
        {cells.map((c) => (
          <Bone key={c} className="h-4 w-2/3" />
        ))}
      </div>
      {Array.from({ length: rowCount }, (_, r) => (
        <div key={r} data-skeleton-row className="grid gap-4 px-4 py-3 border-b last:border-b-0" style={gridStyle}>
          {cells.map((c) => (
            <Bone key={c} className={c === 0 ? "h-4 w-4/5" : "h-4 w-1/2"} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Tabela danych (faktury, raporty, kalendarz w układzie siatki). */
export function TableSkeleton({ rows, columns, label, className }: TableSkeletonProps) {
  return (
    <LoadingRegion label={label} className={className}>
      <TableBones rows={rows} columns={columns} />
    </LoadingRegion>
  );
}
