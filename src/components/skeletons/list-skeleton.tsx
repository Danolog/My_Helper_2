import { cn } from "@/lib/utils";
import { Bone, clampCount, LoadingRegion } from "./loading-region";

interface ListBonesProps {
  /** Liczba wierszy; wartości poniżej 1 dają jeden wiersz. */
  rows?: number | undefined;
  /** Kółko po lewej (awatar klienta, kolor pracownika). */
  withAvatar?: boolean | undefined;
}

interface ListSkeletonProps extends ListBonesProps {
  label?: string | undefined;
  className?: string | undefined;
}

/** Same kształty listy, do składania w większych szkieletach. */
export function ListBones({ rows, withAvatar = true }: ListBonesProps) {
  const count = clampCount(rows, 5);
  return (
    <div className="space-y-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} data-skeleton-row className="flex items-center gap-4 p-4 border rounded-lg">
          {withAvatar && <Bone className="h-10 w-10 rounded-full shrink-0" />}
          <div className="flex-1 space-y-2">
            <Bone className="h-4 w-2/5" />
            <Bone className="h-3 w-3/5" />
          </div>
          <Bone className="h-6 w-16 rounded-full shrink-0" />
        </div>
      ))}
    </div>
  );
}

/** Lista kart w jednej kolumnie (klienci, usługi, wizyty, lista oczekujących). */
export function ListSkeleton({ rows, withAvatar, label, className }: ListSkeletonProps) {
  return (
    <LoadingRegion label={label} className={cn(className)}>
      <ListBones rows={rows} withAvatar={withAvatar} />
    </LoadingRegion>
  );
}
