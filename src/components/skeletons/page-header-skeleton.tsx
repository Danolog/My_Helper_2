import { cn } from "@/lib/utils";
import { Bone } from "./loading-region";

interface PageHeaderSkeletonProps {
  /** Miejsce na przycisk główny po prawej (np. „Dodaj klienta”). */
  withAction?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Nagłówek strony: tytuł, podtytuł i opcjonalny przycisk. To fragment — nie ma
 * własnego `aria-busy`, bo zawsze stoi wewnątrz `LoadingRegion` (np. w `PageSkeleton`).
 */
export function PageHeaderSkeleton({ withAction = false, className }: PageHeaderSkeletonProps) {
  return (
    <div className={cn("flex items-center justify-between gap-4 mb-6", className)} data-skeleton-part="page-header">
      <div className="space-y-2">
        <Bone className="h-8 w-48" />
        <Bone className="h-4 w-64 max-w-full" />
      </div>
      {withAction && <Bone className="h-10 w-36 rounded-lg shrink-0" />}
    </div>
  );
}
