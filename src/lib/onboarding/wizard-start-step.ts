/**
 * Kreator 4.0 — krok, od którego `/dashboard/start` zaczyna (spec 1.1,
 * sekcja 4 „Przerwanie”, uwaga Mili): liczony z danych API przy wejściu.
 *
 * - salon bez grafiku (brak wykonawcy albo wykonawca bez godzin) → ekran 2;
 * - grafik jest, usług brak → ekran 3;
 * - grafik i usługi są → ekran 4 („Gotowe”);
 * - odświeżenie strony na „Gotowe” zostaje na „Gotowe” (znacznik w adresie,
 *   `?krok=gotowe`), także gdy godziny pominięto. Bez usług znacznik nie
 *   działa — „Gotowe” wymaga zapisanych usług.
 */
import { pickWizardProvider, type WizardEmployee, type WorkScheduleRow } from "@/lib/onboarding/wizard-hours";

export type WizardShellStep = 2 | 3 | 4;

/** Parametr adresu ekranu „Gotowe” (`?krok=gotowe`). */
export const WIZARD_STEP_PARAM = "krok";
export const WIZARD_READY_PARAM_VALUE = "gotowe";

export interface WizardStartFacts {
  /** Wykonawca z co najmniej jednym dniem grafiku. */
  hasSchedule: boolean;
  /** Salon ma co najmniej jedną usługę. */
  hasServices: boolean;
}

/** Ekran startowy z faktów; `resumeReady` — adres ma znacznik „Gotowe”. */
export function wizardStartStep(facts: WizardStartFacts, resumeReady = false): WizardShellStep {
  if (resumeReady && facts.hasServices) return 4;
  if (!facts.hasSchedule) return 2;
  if (!facts.hasServices) return 3;
  return 4;
}

/** Czy adres (`location.search`) ma znacznik ekranu „Gotowe”. */
export function hasReadyMarker(search: string): boolean {
  return new URLSearchParams(search).get(WIZARD_STEP_PARAM) === WIZARD_READY_PARAM_VALUE;
}

async function readData(res: Response, label: string): Promise<unknown[]> {
  if (!res.ok) throw new Error(`${label} ${res.status}`);
  const body = (await res.json()) as { data?: unknown } | null;
  return Array.isArray(body?.data) ? body.data : [];
}

/**
 * Fakty z API: `GET /api/employees` i `GET /api/services` równolegle, potem
 * grafik wykonawcy (`GET /api/work-schedules?employeeId=`) — ten sam wybór
 * wykonawcy co ekran 2 (`pickWizardProvider`, recepcja się nie liczy).
 * Odpowiedź inna niż 2xx → błąd (powłoka zaczyna wtedy od ekranu 2).
 */
export async function loadWizardStartFacts(
  accountUserId: string | null,
  signal?: AbortSignal
): Promise<WizardStartFacts> {
  const init = signal ? { signal } : undefined;
  const [employeesRes, servicesRes] = await Promise.all([
    fetch("/api/employees", init),
    fetch("/api/services", init),
  ]);
  const employees = (await readData(employeesRes, "employees")) as WizardEmployee[];
  const services = await readData(servicesRes, "services");

  const provider = pickWizardProvider(employees, accountUserId);
  let hasSchedule = false;
  if (provider) {
    const scheduleRes = await fetch(`/api/work-schedules?employeeId=${encodeURIComponent(provider.id)}`, init);
    const rows = (await readData(scheduleRes, "work-schedules")) as WorkScheduleRow[];
    hasSchedule = rows.length > 0;
  }
  return { hasSchedule, hasServices: services.length > 0 };
}
