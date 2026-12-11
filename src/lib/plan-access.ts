/**
 * Zakres planu salonu (Basic albo Pro) i funkcje, które plan daje. Jedna
 * reguła dla bramek serwera (`src/lib/server/plan-gate.ts`) i dla pól
 * `planScope` / `employeeLimit` w `GET /api/subscriptions/current` (strona
 * planu) oraz zakresu, który layout panelu liczy na serwerze dla każdej roli
 * (`PlanScopeProvider`). Interfejs nie liczy zakresu sam.
 *
 * Moduł bez importów (jak `plan-catalog.ts`): bezpieczny dla klienta i serwera.
 *
 * Reguła zakresu (`planScopeFor`):
 * - przełącznik `PLAN_TIERS_ENFORCED` wyłączony → `pro` w każdym stanie, także
 *   tylko do odczytu i przy błędzie odczytu — zachowanie sprzed planów
 *   (zapis w trybie tylko do odczytu nadal blokuje bramka trybu, nie zakres);
 * - bez pełnego dostępu (tylko do odczytu, błąd odczytu subskrypcji) → `basic`;
 * - salon pilotażowy (`pilot`) → `pro` (jawnie, niezależnie od reguły okresu próbnego);
 * - okres próbny (stan `trialing`) → `pro`, niezależnie od planu wiersza
 *   (okres próbny i beta mają zakres Pro; limity AI liczy osobno plan wiersza);
 * - plan `pro` przy pełnym dostępie (`active`, `past_due` w okresie łaski,
 *   `canceled` przed końcem okresu) → `pro`;
 * - każdy inny plan, także nieznany slug → `basic` (deny by default).
 */

/** Zakres funkcji salonu. */
export type PlanScope = "basic" | "pro";

/** Funkcje zależne od planu. */
export type PlanFeature = "inventory" | "promotions" | "reportsAdvanced" | "unlimitedEmployees";

/** Wszystkie funkcje zależne od planu (testy, strażniki, listy funkcji). */
export const PLAN_FEATURE_KEYS: readonly PlanFeature[] = [
  "inventory",
  "promotions",
  "reportsAdvanced",
  "unlimitedEmployees",
];

/**
 * Przełącznik wdrożenia planów według wielkości salonu. Przy `false` każdy
 * salon ma zakres Pro (w każdym stanie dostępu), więc bramki planu w trasach
 * nie zmieniają zachowania: przełącznik jest jedyną krawędzią zmiany.
 * Włączony razem z listami funkcji (`plan-features.ts`), regulaminem płatnym
 * (pkt 12.5, 12.6, 12.10) i pomocą, w jednym wdrożeniu: inaczej
 * obiecywalibyśmy coś innego, niż dajemy. Zgodność przełącznika z regulaminem
 * pilnuje `__tests__/lib/plan-tiers-terms.test.ts`; wyłączenie wymaga
 * jednoczesnej zmiany regulaminu (nowa wersja i akceptacja).
 */
export const PLAN_TIERS_ENFORCED: boolean = true;

/** Najwyżej tyle osób przyjmujących klientów ma salon w planie Basic. */
export const BASIC_EMPLOYEE_LIMIT = 2;

/** Kod 403, gdy funkcja wymaga planu Pro (ten sam co w bramce AI; rozpoznaje go interfejs). */
export const PLAN_UPGRADE_REQUIRED_CODE = "PLAN_UPGRADE_REQUIRED";

/** Kod 403, gdy salon w planie Basic ma już komplet osób przyjmujących klientów. */
export const EMPLOYEE_LIMIT_REACHED_CODE = "EMPLOYEE_LIMIT_REACHED";

/**
 * Kod 409, gdy salon przechodzi na plan z limitem osób (zakup Basic, zmiana
 * planu przez administratora), a ma więcej osób przyjmujących klientów.
 */
export const EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE = "EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN";

/** Kod 503, gdy inna zmiana zespołu salonu trzymała blokadę limitu osób dłużej niż limit czekania; nic nie zapisano. */
export const EMPLOYEE_SLOT_BUSY_CODE = "EMPLOYEE_SLOT_BUSY";

/** Kod 400, gdy żądanie przypisuje usługi osobie, która nie przyjmuje klientów (recepcja). */
export const NON_PROVIDER_SERVICES_CODE = "NON_PROVIDER_SERVICES";

/**
 * Tekst odmowy zejścia na Basic przy zbyt wielu osobach: 409
 * `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` z serwera (zakup, zmiana planu przez
 * administratora) i zablokowany wybór Basic w zakupie planu w panelu — jeden
 * tekst tej samej odmowy. `staff`: liczba osób przyjmujących klientów albo
 * `null`, gdy panel zna tylko kod odmowy.
 */
export function employeeLimitExceededForPlanMessage(staff: number | null): string {
  const now = staff === null ? "a w salonie jest ich więcej" : `a w salonie jest ich teraz ${staff}`;
  return `Plan Basic obejmuje najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby przyjmujące klientów, ${now}. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach.`;
}

/** Komunikat 403 `PLAN_UPGRADE_REQUIRED` dla funkcji planu Pro. */
export const PLAN_FEATURE_PRO_ONLY_MESSAGE = "Ta funkcja jest w planie Pro.";

/** Komunikat 403 `EMPLOYEE_LIMIT_REACHED`. */
export const EMPLOYEE_LIMIT_REACHED_MESSAGE =
  `Plan Basic obejmuje najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby przyjmujące klientów. Aby dodać kolejną, przejdź na plan Pro albo dezaktywuj jedną z obecnych osób.`;

/**
 * Funkcje każdego zakresu. Basic nie ma żadnej z funkcji zależnych od planu;
 * nowa funkcja trafia tylko do Pro, dopóki ktoś świadomie nie dopisze jej do Basic.
 */
const FEATURES_BY_SCOPE: Readonly<Record<PlanScope, readonly PlanFeature[]>> = {
  basic: [],
  pro: PLAN_FEATURE_KEYS,
};

/** Czy zakres daje funkcję. Zakres spoza listy (np. napis z sieci) → `false`. */
export function planAllows(scope: PlanScope, feature: PlanFeature): boolean {
  const features: readonly PlanFeature[] | undefined = Object.prototype.hasOwnProperty.call(FEATURES_BY_SCOPE, scope)
    ? FEATURES_BY_SCOPE[scope]
    : undefined;
  return features?.includes(feature) ?? false;
}

/**
 * Stan dostępu salonu potrzebny do zakresu: pola `SalonAccess`
 * (`@/lib/subscription-predicates`), opisane tu bez importu.
 */
export type PlanAccessInput = {
  mode: string;
  state: string;
  planSlug: string | null;
  pilot: boolean;
};

/**
 * Zakres planu ze stanu dostępu salonu (reguła w opisie modułu).
 *
 * `enforced` domyślnie bierze `PLAN_TIERS_ENFORCED`. Kod serwera podaje go
 * jawnie (`planScopeFor(access, PLAN_TIERS_ENFORCED)`), żeby test mógł
 * podmienić przełącznik atrapą modułu i sprawdzić bramki w stanie po wdrożeniu.
 */
export function planScopeFor(access: PlanAccessInput, enforced: boolean = PLAN_TIERS_ENFORCED): PlanScope {
  if (!enforced) return "pro";
  if (access.mode !== "full") return "basic";
  // Dziś nadmiarowe (pilot jest zawsze w okresie próbnym), ale celowe: pilotaż
  // ma dawać Pro przez tę jedną regułę, także gdy okres próbny dostanie kiedyś
  // zakres Basic (wymóg recenzji #865: pilotaż tylko przez PlanAccessInput).
  if (access.pilot) return "pro";
  if (access.state === "trialing") return "pro";
  return access.planSlug === "pro" ? "pro" : "basic";
}

/**
 * Plan, którego limity AI dostaje salon (`aiAccessFor` → `requireProAI` →
 * `checkAIBudget`). Salon pilotażowy z zakresem Pro dostaje AI planu Pro;
 * inaczej plan wiersza. Pilotaż wchodzi tu przez wynik `planScopeFor`, a nie
 * przez własny warunek: bez pełnego dostępu zakres jest `basic`, więc pilot
 * w trybie tylko do odczytu nie dostaje pełnego AI.
 */
export function aiPlanSlugFor(access: PlanAccessInput): string | null {
  // Przełącznik planów jawnie włączony: wyłączony daje `pro` także bez pełnego
  // dostępu, a pełne AI wymaga pełnego dostępu niezależnie od przełącznika.
  if (access.pilot && planScopeFor(access, true) === "pro") return "pro";
  return access.planSlug;
}

/** Limit osób przyjmujących klientów w zakresie; `null` = bez limitu. */
export function employeeLimitFor(scope: PlanScope): number | null {
  return planAllows(scope, "unlimitedEmployees") ? null : BASIC_EMPLOYEE_LIMIT;
}

/** Zakres z napisu (np. pole odpowiedzi API). Inna wartość → `basic` (fail-closed). */
export function parsePlanScope(value: unknown): PlanScope {
  return value === "pro" ? "pro" : "basic";
}
