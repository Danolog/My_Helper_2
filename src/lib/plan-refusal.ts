/**
 * Odmowy planu w odpowiedziach API, czytane przez interfejs panelu: kody,
 * teksty i rozpoznanie odmowy. Moduł bez zależności serwerowych (jak
 * `@/lib/plan-access`), bezpieczny dla przeglądarki.
 *
 * Kody odmów i tekst odmowy zejścia na Basic są w jednym miejscu,
 * `@/lib/plan-access` (tam też `EMPLOYEE_SLOT_BUSY`,
 * `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` i `employeeLimitExceededForPlanMessage`);
 * ten moduł ich nie kopiuje, tylko rozpoznaje odmowy w odpowiedziach.
 */
import {
  EMPLOYEE_LIMIT_REACHED_CODE,
  EMPLOYEE_LIMIT_REACHED_MESSAGE,
  EMPLOYEE_SLOT_BUSY_CODE,
  PLAN_UPGRADE_REQUIRED_CODE,
} from "@/lib/plan-access";

/** Komunikat strony raportu zaawansowanego po 403 `PLAN_UPGRADE_REQUIRED`. */
export const REPORT_PRO_ONLY_MESSAGE = "Ten raport jest w planie Pro.";

/** Komunikat rezerwacji z panelu, gdy serwer odmówił kodu rabatowego z powodu planu. */
export const PROMO_CODE_PRO_ONLY_MESSAGE = "Kody rabatowe są w planie Pro.";

/** Odpowiedź API odmówiła funkcji, bo salon nie ma planu Pro. */
export class PlanUpgradeRequiredError extends Error {
  constructor() {
    super(PLAN_UPGRADE_REQUIRED_CODE);
    this.name = "PlanUpgradeRequiredError";
  }
}

/** Pole `code` z treści odpowiedzi albo null (brak pola, treść nie-JSON). */
function codeOf(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** Pole `error` z treści odpowiedzi, gdy jest niepustym tekstem. */
function errorTextOf(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const error = (body as { error?: unknown }).error;
  return typeof error === "string" && error.trim() !== "" ? error : null;
}

/** Czy odpowiedź (status i odczytana treść) to 403 `PLAN_UPGRADE_REQUIRED`. */
export function isPlanUpgradeRequired(status: number, body: unknown): boolean {
  return status === 403 && codeOf(body) === PLAN_UPGRADE_REQUIRED_CODE;
}

/**
 * Rzuca `PlanUpgradeRequiredError`, gdy odpowiedź to 403
 * `PLAN_UPGRADE_REQUIRED`. Czyta kopię treści, więc wołający może jeszcze
 * przeczytać odpowiedź. Inne odpowiedzi (także 403 z innym kodem) przechodzą.
 */
export async function throwIfPlanUpgradeRequired(res: Response): Promise<void> {
  if (res.status !== 403) return;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  if (codeOf(body) === PLAN_UPGRADE_REQUIRED_CODE) throw new PlanUpgradeRequiredError();
}

/**
 * Tekst błędu strony raportu: przy odmowie planu `REPORT_PRO_ONLY_MESSAGE`
 * (ponowienie nic nie zmieni), przy każdym innym błędzie `fallback`.
 */
export function reportErrorMessage(error: unknown, fallback: string): string {
  return error instanceof PlanUpgradeRequiredError ? REPORT_PRO_ONLY_MESSAGE : fallback;
}

/** Komunikat dla właściciela po odmowie zmiany w zespole. */
export type EmployeeChangeRefusal = {
  title: string;
  description: string;
  /** Pokaż odnośnik do planu Pro (odmowa z powodu limitu planu). */
  showPlanLink: boolean;
};

/**
 * Odmowa dodania, przywrócenia albo zmiany roli osoby z powodu planu:
 * 403 `EMPLOYEE_LIMIT_REACHED` (komplet osób w Basic) albo 503
 * `EMPLOYEE_SLOT_BUSY` (trwa inna zmiana w zespole). `null` dla każdej innej
 * odpowiedzi — wołający pokazuje wtedy zwykły błąd.
 */
export function employeeChangeRefusal(status: number, body: unknown): EmployeeChangeRefusal | null {
  const code = codeOf(body);
  if (status === 403 && code === EMPLOYEE_LIMIT_REACHED_CODE) {
    return {
      title: "Limit osób w planie Basic",
      description: errorTextOf(body) ?? EMPLOYEE_LIMIT_REACHED_MESSAGE,
      showPlanLink: true,
    };
  }
  if (status === 503 && code === EMPLOYEE_SLOT_BUSY_CODE) {
    return {
      title: "Spróbuj ponownie za chwilę",
      description: errorTextOf(body) ?? "Trwa inna zmiana w zespole salonu.",
      showPlanLink: false,
    };
  }
  return null;
}
