import Link from "next/link";
import type { ReactNode } from "react";

/** Etykieta odnośnika do szczegółów wizyty w okienku (toast) kalendarza. */
export const APPOINTMENT_DETAILS_LINK_LABEL = "Szczegóły wizyty";

/** Szczegóły wizyty w panelu salonu (m.in. karta „SMS z telefonu salonu”). */
export function appointmentDetailsHref(appointmentId: string): string {
  return `/dashboard/appointments/${appointmentId}`;
}

/**
 * Opis okienka wizyty z kalendarza: tekst i odnośnik do szczegółów wizyty.
 *
 * Odnośnik w opisie, nie przycisk: toast sonnera ma tylko dwa przyciski
 * (action i cancel), a zajmują je „Zakończ wizytę” i „Nie przyszedł”.
 * `<Link>` przechodzi routerem Next (bez przeładowania strony) i jest zwykłym
 * odnośnikiem (nowa karta, czytnik ekranu). `onNavigate` zamyka okienko:
 * Toaster siedzi w układzie głównym i zostałby na stronie szczegółów.
 */
export function appointmentToastDescription(
  text: string,
  appointmentId: string,
  onNavigate: () => void
): ReactNode {
  return (
    <span className="flex flex-col gap-1">
      <span>{text}</span>
      <Link
        href={appointmentDetailsHref(appointmentId)}
        onClick={onNavigate}
        className="w-fit font-medium underline underline-offset-2"
        data-testid="calendar-toast-details-link"
      >
        {APPOINTMENT_DETAILS_LINK_LABEL}
      </Link>
    </span>
  );
}
