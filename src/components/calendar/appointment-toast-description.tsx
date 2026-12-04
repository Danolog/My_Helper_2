import Link from "next/link";
import type { ReactNode } from "react";
import type { Appointment } from "@/types/calendar";

/** Etykieta odnośnika do szczegółów wizyty w okienku (toast) kalendarza. */
export const APPOINTMENT_DETAILS_LINK_LABEL = "Szczegóły wizyty";

/**
 * Stałe id okienka wizyty: kolejne stuknięcie wizyty podmienia otwarte okienko
 * zamiast dokładać następne. Okienko nie zamyka się samo, więc bez stałego id
 * stos rósłby z każdym stuknięciem, a przyciski starszych okienek dotyczyłyby
 * innych wizyt niż ostatnio stuknięta.
 *
 * Sonner przy istniejącym id SCALA dane ({...stare, ...nowe}), nie zastępuje:
 * wywołujący wpisują `action` i `cancel` zawsze jawnie (undefined, gdy bez
 * przycisku), inaczej zostałby przycisk poprzedniej wizyty.
 */
export const APPOINTMENT_TOAST_ID = "calendar-appointment";

/**
 * Kto przychodzi na wizytę, do opisu okienka. Rezerwacja online gościa nie ma
 * kartoteki klienta (clientId pusty), ale niesie imię z formularza. Kartoteka
 * ma pierwszeństwo; imię z samych spacji to brak imienia.
 */
export function appointmentClientInfo(appointment: Pick<Appointment, "client" | "guestName">): string {
  const { client } = appointment;
  if (client) return `Klient: ${client.firstName} ${client.lastName}`;
  const guestName = appointment.guestName?.trim();
  return guestName ? `Klient: ${guestName} (gość)` : "Brak przypisanego klienta";
}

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
