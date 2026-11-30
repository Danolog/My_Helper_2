import { cn } from "@/lib/utils";
import { CardGridBones } from "./card-grid-skeleton";
import { ListBones } from "./list-skeleton";
import { Bone, LoadingRegion } from "./loading-region";
import { PageHeaderSkeleton } from "./page-header-skeleton";
import { TableBones } from "./table-skeleton";

export type PageSkeletonVariant = "list" | "table" | "grid" | "detail" | "dashboard";

interface PageSkeletonProps {
  /** Kształt treści pod nagłówkiem — dobierz do tego, co strona pokaże po załadowaniu. */
  variant?: PageSkeletonVariant | undefined;
  /** Przycisk główny w nagłówku (np. „Dodaj usługę”). */
  withAction?: boolean | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

/** Karta szczegółów: blok z kółkiem i opisem oraz pary „etykieta — wartość”. */
function DetailBones() {
  return (
    <div className="space-y-6">
      <div className="p-6 border rounded-lg space-y-4">
        <div className="flex items-center gap-4">
          <Bone className="h-16 w-16 rounded-full shrink-0" />
          <div className="flex-1 space-y-2">
            <Bone className="h-5 w-48 max-w-full" />
            <Bone className="h-4 w-64 max-w-full" />
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="space-y-2">
              <Bone className="h-4 w-20" />
              <Bone className="h-4 w-32" />
            </div>
          ))}
        </div>
      </div>
      <ListBones rows={3} withAvatar={false} />
    </div>
  );
}

function DashboardBones() {
  return (
    <div className="space-y-6">
      <CardGridBones cards={3} size="compact" gridClassName="grid gap-4 md:grid-cols-3" />
      <ListBones rows={4} />
    </div>
  );
}

function PageBody({ variant }: { variant: PageSkeletonVariant }) {
  switch (variant) {
    case "table":
      return <TableBones />;
    case "grid":
      return <CardGridBones />;
    case "detail":
      return <DetailBones />;
    case "dashboard":
      return <DashboardBones />;
    case "list":
    default:
      return <ListBones />;
  }
}

/**
 * Cała strona w trakcie ładowania (sesja, salon, pierwsze dane): nagłówek plus
 * treść w kształcie docelowej strony. Zastępuje pełnoekranowy spinner.
 */
export function PageSkeleton({ variant = "list", withAction = false, label, className }: PageSkeletonProps) {
  return (
    <LoadingRegion label={label} className={cn("container mx-auto px-4 py-8", className)}>
      <PageHeaderSkeleton withAction={withAction} />
      <div data-skeleton-variant={variant}>
        <PageBody variant={variant} />
      </div>
    </LoadingRegion>
  );
}
