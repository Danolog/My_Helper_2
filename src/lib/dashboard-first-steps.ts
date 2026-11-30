/**
 * Pierwsze kroki nowego salonu na ekranie „Dziś” (zadanie 3.4).
 *
 * Kroki są wyliczane wyłącznie z danych, które salon już ma (usługi,
 * pracownicy, grafik, wizyty) — bez osobnej tabeli „postępu”. Dzięki temu
 * krok sam znika, gdy właścicielka zrobi go inną drogą (np. doda usługę
 * z listy usług, a nie z pulpitu).
 */

export type FirstStepId = "services" | "employees" | "schedule" | "booking";

export interface FirstStep {
  id: FirstStepId;
  title: string;
  /** Jedno zdanie: co już jest albo co zrobić. */
  description: string;
  /** Strona, na której krok się wykonuje. */
  href: string;
  /** Tekst przycisku kroku. */
  actionLabel: string;
  done: boolean;
}

export interface FirstStepsInput {
  servicesCount: number;
  /** Aktywni pracownicy salonu (id pierwszego prowadzi do jego grafiku). */
  employeeIds: readonly string[];
  /** Wpisy grafiku pracy aktywnych pracowników (wszystkie dni tygodnia). */
  scheduleEntriesCount: number;
  /** Czy salon ma choć jedną wizytę (ostatnie 30 dni, dziś albo w przyszłości). */
  hasAnyAppointment: boolean;
}

export interface FirstStepsProgress {
  steps: FirstStep[];
  doneCount: number;
  totalCount: number;
  /** Nowy salon = co najmniej jeden krok niezrobiony. */
  isNewSalon: boolean;
}

/** Polska odmiana liczebnika: 1 usługa, 2–4 usługi, 5+ usług (także 12–14). */
export function pluralPl(count: number, one: string, few: string, many: string): string {
  if (count === 1) return one;
  const lastDigit = count % 10;
  const lastTwoDigits = count % 100;
  if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return few;
  return many;
}

const EMPLOYEES_PAGE = "/dashboard/employees";

function scheduleHref(employeeIds: readonly string[]): string {
  const firstEmployeeId = employeeIds[0];
  // Grafik ustawia się per pracownik; bez pracownika nie ma czego ustawiać,
  // więc link prowadzi na listę pracowników.
  return firstEmployeeId
    ? `${EMPLOYEES_PAGE}/${encodeURIComponent(firstEmployeeId)}/schedule`
    : EMPLOYEES_PAGE;
}

export function computeFirstSteps(input: FirstStepsInput): FirstStepsProgress {
  const servicesCount = Math.max(0, input.servicesCount);
  const employeesCount = input.employeeIds.length;
  const hasSchedule = input.scheduleEntriesCount > 0;

  const steps: FirstStep[] = [
    {
      id: "services",
      title: "Dodaj usługi z cenami",
      description:
        servicesCount > 0
          ? `Masz ${servicesCount} ${pluralPl(servicesCount, "usługę", "usługi", "usług")} w cenniku.`
          : "Klientka wybiera usługę przy rezerwacji — bez cennika nie umówi się online.",
      href: "/dashboard/services",
      actionLabel: "Dodaj usługi",
      done: servicesCount > 0,
    },
    {
      id: "employees",
      title: "Dodaj osoby, które przyjmują klientki",
      description:
        employeesCount > 0
          ? `W zespole ${pluralPl(employeesCount, "jest", "są", "jest")} ${employeesCount} ${pluralPl(employeesCount, "osoba", "osoby", "osób")}.`
          : "Także siebie, jeśli sama przyjmujesz klientki.",
      href: EMPLOYEES_PAGE,
      actionLabel: "Dodaj pracownika",
      done: employeesCount > 0,
    },
    {
      id: "schedule",
      title: "Ustaw godziny pracy",
      description: hasSchedule
        ? "Grafik jest ustawiony — rezerwacje trafią tylko w godziny pracy."
        : "Bez grafiku nie widać wolnych terminów do rezerwacji.",
      href: scheduleHref(input.employeeIds),
      actionLabel: "Ustaw grafik",
      done: hasSchedule,
    },
    {
      id: "booking",
      title: "Wyślij klientkom link do rezerwacji",
      description: input.hasAnyAppointment
        ? "Pierwsza wizyta jest już w kalendarzu."
        : "Skopiuj link albo wydrukuj plakat z kodem QR przy lustrze.",
      href: "/dashboard/settings/booking-link",
      actionLabel: "Udostępnij link",
      done: input.hasAnyAppointment,
    },
  ];

  const doneCount = steps.filter((step) => step.done).length;
  return {
    steps,
    doneCount,
    totalCount: steps.length,
    isNewSalon: doneCount < steps.length,
  };
}
