"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Service } from "../_types";

export const UNASSIGNED_SERVICE_MESSAGE =
  "Tej usługi nikt nie wykonuje — klientki nie mogą jej zarezerwować";

/** Kotwica sekcji „Przypisani pracownicy” na ekranie usługi. */
export const EMPLOYEE_ASSIGNMENT_ANCHOR = "przypisani-pracownicy";

/** Link do przypisania pracowników danej usługi. */
export function employeeAssignmentHref(serviceId: string): string {
  return `/dashboard/services/${serviceId}#${EMPLOYEE_ASSIGNMENT_ANCHOR}`;
}

/**
 * Aktywna usługa bez żadnego aktywnego przypisanego pracownika — rezerwacja
 * online jej nie pokaże. Brak licznika (starsza odpowiedź API) nie ostrzega,
 * żeby nie straszyć salonu bez pewności. Nieaktywnej usługi i tak nie da się
 * zarezerwować, więc ostrzeżenie nic by tu nie wyjaśniało.
 */
export function isServiceUnstaffed(
  service: Pick<Service, "isActive" | "assignedEmployeeCount">,
): boolean {
  return service.isActive && service.assignedEmployeeCount === 0;
}

interface UnassignedServiceWarningProps {
  /** Dokąd prowadzi link; bez niego ostrzeżenie jest samym tekstem. */
  href?: string;
  linkLabel?: string;
  className?: string;
  testId?: string;
}

export function UnassignedServiceWarning({
  href,
  linkLabel = "Przypisz pracownika",
  className,
  testId = "unassigned-service-warning",
}: UnassignedServiceWarningProps) {
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning",
        className,
      )}
      data-testid={testId}
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <p>
        {UNASSIGNED_SERVICE_MESSAGE}
        {href && (
          <>
            {" "}
            <Link
              href={href}
              // Karta usługi na telefonie sama jest klikalna — link nie może
              // wywołać dodatkowo jej nawigacji.
              onClick={(event) => event.stopPropagation()}
              className="font-semibold underline underline-offset-2"
            >
              {linkLabel}
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
