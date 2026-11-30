import { Bone, clampCount, LoadingRegion } from "./loading-region";

interface FormSkeletonProps {
  fields?: number | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

/** Same kształty formularza: etykieta nad polem. */
export function FormBones({ fields }: { fields?: number | undefined }) {
  const count = clampCount(fields, 4);
  return (
    <div className="space-y-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} data-skeleton-row className="space-y-2">
          <Bone className="h-4 w-24" />
          <Bone className="h-10 w-full rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** Formularz wczytywany z serwera (np. edycja pracownika w oknie). */
export function FormSkeleton({ fields, label, className }: FormSkeletonProps) {
  return (
    <LoadingRegion label={label} className={className}>
      <FormBones fields={fields} />
    </LoadingRegion>
  );
}
