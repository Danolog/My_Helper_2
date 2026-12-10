/**
 * Bramka planu salonu po stronie serwera (Basic albo Pro). Reguła zakresu:
 * `planScopeFor` w `@/lib/plan-access`. Zakres liczymy przy każdym żądaniu
 * z bieżącej subskrypcji, bez kopii w bazie: zakup Pro działa od następnego
 * żądania.
 *
 * Funkcje planu (magazyn, rabaty, raporty zaawansowane):
 *
 *   const planRefusal = await requirePlanFeature(salonId, "inventory");
 *   if (planRefusal) return planRefusal;
 *
 * Publiczna trasa bez sesji, której odpowiedź nie może zdradzać planu salonu
 * (np. sprawdzenie promocji z portalu klienta), pyta `salonHasPlanFeature`
 * i bez funkcji odpowiada tak, jak salon bez danych tej funkcji.
 *
 * Trasa zapisu, która ma już bramkę trybu tylko do odczytu, woła zamiast obu
 * bramek `requireWritablePlanFeature` — jeden odczyt subskrypcji zamiast dwóch;
 * tryb tylko do odczytu ma pierwszeństwo, bo jego komunikat jest ważniejszy.
 * Trasa zapisu, która nie odmawia z powodu planu, tylko pomija krok zależny od
 * planu (zakończenie wizyty bez zużycia materiałów), woła
 * `requireWritableSalonPlanScope`: odmowa trybu albo zakres, z jednego odczytu.
 *
 * Limit osób przyjmujących klientów: `requireEmployeeSlot` w transakcji
 * `forSalon(salonId).raw`, w której trasa dodaje albo przywraca osobę.
 *
 * Fail-closed przy włączonym `PLAN_TIERS_ENFORCED`: błąd odczytu subskrypcji
 * daje zakres `basic` (odmowę), nigdy `pro`. Przy wyłączonym przełączniku
 * zakres to `pro` także wtedy (zachowanie sprzed planów); zapis zamyka tryb
 * tylko do odczytu (`unavailable` → `read_only`), sprawdzany przed zakresem.
 */
import { NextResponse } from "next/server";
import { and, count, eq, notInArray, sql } from "drizzle-orm";
import { NON_PROVIDER_ROLES } from "@/lib/employee-roles";
import { logger } from "@/lib/logger";
import {
  EMPLOYEE_LIMIT_REACHED_CODE,
  EMPLOYEE_LIMIT_REACHED_MESSAGE,
  PLAN_FEATURE_PRO_ONLY_MESSAGE,
  PLAN_TIERS_ENFORCED,
  PLAN_UPGRADE_REQUIRED_CODE,
  employeeLimitFor,
  planAllows,
  planScopeFor,
  type PlanFeature,
  type PlanScope,
} from "@/lib/plan-access";
import { SALON_READ_ONLY_CODE, salonReadOnlyMessage, type SalonReadOnlyBody, type SalonWriteAudience } from "@/lib/salon-read-only";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { employees } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import { SALON_ACCESS_UNAVAILABLE, type SalonAccess } from "@/lib/subscription-predicates";

/** Stan dostępu salonu i zakres planu z jednego odczytu subskrypcji. */
export type SalonPlanAccess = { access: SalonAccess; scope: PlanScope };

/** Treść 403 `PLAN_UPGRADE_REQUIRED` z bramki planu. */
export type PlanUpgradeRequiredBody = {
  success: false;
  code: typeof PLAN_UPGRADE_REQUIRED_CODE;
  feature: PlanFeature;
  error: string;
};

/** Treść 403 `EMPLOYEE_LIMIT_REACHED`. */
export type EmployeeLimitReachedBody = {
  success: false;
  code: typeof EMPLOYEE_LIMIT_REACHED_CODE;
  limit: number;
  error: string;
};

/**
 * Przestrzeń blokady `pg_advisory_xact_lock(<przestrzeń>, hashtext(salonId))`
 * przy liczeniu osób. Inna niż przestrzenie subskrypcji (730_101–730_103),
 * rezerwacji BLIK (730_201) i bonów (730_301, 730_302), żeby dodawanie osób
 * nie czekało na zakup planu, rezerwację ani bon.
 */
export const EMPLOYEE_SLOT_LOCK_NAMESPACE = 730_401;

/**
 * Stan dostępu i zakres planu salonu z jednego odczytu (`readSalonWriteAccess`).
 * Nie rzuca: błąd odczytu → `unavailable`, zakres wg `planScopeFor`
 * (`basic` przy włączonym przełączniku).
 */
export async function getSalonPlanAccess(salonId: string): Promise<SalonPlanAccess> {
  let access: SalonAccess;
  try {
    access = await readSalonWriteAccess(salonId);
  } catch (error) {
    // readSalonWriteAccess nie rzuca z założenia; obrona na wypadek zmiany.
    logger.error("Error reading salon plan scope", { error, salonId });
    access = { ...SALON_ACCESS_UNAVAILABLE };
  }
  return { access, scope: planScopeFor(access, PLAN_TIERS_ENFORCED) };
}

/** Zakres planu salonu (`getSalonPlanAccess`). Nie rzuca; błąd odczytu → `basic` przy włączonym przełączniku. */
export async function getSalonPlanScope(salonId: string): Promise<PlanScope> {
  return (await getSalonPlanAccess(salonId)).scope;
}

/**
 * Odmowa dla już policzonego zakresu: `null`, gdy zakres daje funkcję,
 * inaczej 403 `PLAN_UPGRADE_REQUIRED` z nazwą funkcji.
 */
export function planFeatureRefusal(
  scope: PlanScope,
  feature: PlanFeature
): NextResponse<PlanUpgradeRequiredBody> | null {
  if (planAllows(scope, feature)) return null;
  return NextResponse.json(
    { success: false, code: PLAN_UPGRADE_REQUIRED_CODE, feature, error: PLAN_FEATURE_PRO_ONLY_MESSAGE },
    { status: 403 }
  );
}

/**
 * `null`, gdy plan salonu daje funkcję; inaczej 403 `PLAN_UPGRADE_REQUIRED`.
 * Dla tras odczytu i tras bez bramki trybu tylko do odczytu.
 */
export async function requirePlanFeature(
  salonId: string,
  feature: PlanFeature
): Promise<NextResponse<PlanUpgradeRequiredBody> | null> {
  const { access, scope } = await getSalonPlanAccess(salonId);
  const refusal = planFeatureRefusal(scope, feature);
  if (refusal) logger.info("Salon request refused: plan feature", { salonId, feature, state: access.state });
  return refusal;
}

/** 403 `SALON_READ_ONLY` dla salonu bez pełnego dostępu (ta sama treść co `requireWritableSalon`); `null` przy pełnym dostępie. */
function readOnlyRefusal(
  salonId: string,
  access: SalonAccess,
  audience: SalonWriteAudience
): NextResponse<SalonReadOnlyBody> | null {
  if (access.mode === "full") return null;
  logger.info("Salon write refused: read-only access", { salonId, state: access.state, audience });
  return NextResponse.json(
    { success: false, code: SALON_READ_ONLY_CODE, error: salonReadOnlyMessage(access.state, audience) },
    { status: 403 }
  );
}

/** Wynik `requireWritableSalonPlanScope`: odmowa trybu tylko do odczytu albo zakres planu. */
export type WritableSalonPlanScope =
  | { refusal: NextResponse<SalonReadOnlyBody>; scope: null }
  | { refusal: null; scope: PlanScope };

/**
 * Bramka trasy zapisu, która działa w każdym planie i tylko pomija krok zależny
 * od planu: z jednego odczytu subskrypcji odmowa trybu tylko do odczytu (403
 * `SALON_READ_ONLY`, ta sama treść co `requireWritableSalon`) albo zakres planu
 * dla `planAllows`. Drugi odczyt (`requireWritableSalon` + `getSalonPlanScope`)
 * mógłby się nie udać tylko w połowie: salon Pro kończyłby wtedy wizytę po cichu
 * bez kroku planu.
 */
export async function requireWritableSalonPlanScope(
  salonId: string,
  audience: SalonWriteAudience = "staff"
): Promise<WritableSalonPlanScope> {
  const { access, scope } = await getSalonPlanAccess(salonId);
  const refusal = readOnlyRefusal(salonId, access, audience);
  return refusal ? { refusal, scope: null } : { refusal: null, scope };
}

/**
 * Czy plan salonu daje funkcję. Dla publicznych tras, które bez funkcji
 * odpowiadają neutralnie (jak salon bez jej danych) zamiast 403 — anonim nie
 * pozna planu salonu. Bez wpisu w logu: wołają ją anonimowe żądania.
 * Fail-closed jak `requirePlanFeature` (błąd odczytu przy włączonym
 * przełączniku → `false`).
 */
export async function salonHasPlanFeature(salonId: string, feature: PlanFeature): Promise<boolean> {
  const { scope } = await getSalonPlanAccess(salonId);
  return planAllows(scope, feature);
}

/**
 * Bramka trasy zapisu z jednego odczytu subskrypcji: najpierw tryb tylko do
 * odczytu (403 `SALON_READ_ONLY`, ta sama treść co `requireWritableSalon`),
 * potem plan (403 `PLAN_UPGRADE_REQUIRED`). `null` — zapis może iść dalej.
 */
export async function requireWritablePlanFeature(
  salonId: string,
  feature: PlanFeature,
  audience: SalonWriteAudience = "staff"
): Promise<NextResponse<SalonReadOnlyBody | PlanUpgradeRequiredBody> | null> {
  const { access, scope } = await getSalonPlanAccess(salonId);
  const readOnly = readOnlyRefusal(salonId, access, audience);
  if (readOnly) return readOnly;
  const refusal = planFeatureRefusal(scope, feature);
  if (refusal) logger.info("Salon request refused: plan feature", { salonId, feature, state: access.state });
  return refusal;
}

/**
 * Liczba osób przyjmujących klientów w salonie: aktywne wiersze `employees`
 * z rolą inną niż recepcja (`NON_PROVIDER_ROLES`). Właściciel z wierszem
 * w Pracownikach (rola `owner`) się liczy. Grafik nie ma znaczenia: osoba
 * aktywna bez grafiku nadal jest w kalendarzu i w formularzu wizyty.
 * Biegnie w transakcji wołającego (`forSalon(salonId).raw`, RLS salonu).
 */
export async function countBookableStaff(tx: DbTx, salonId: string): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(employees)
    .where(
      and(
        eq(employees.salonId, salonId),
        eq(employees.isActive, true),
        notInArray(employees.role, [...NON_PROVIDER_ROLES])
      )
    );
  return Number(row?.value ?? 0);
}

/**
 * Miejsce na kolejną osobę przyjmującą klientów: `null`, gdy zakres nie ma
 * limitu albo limit nie jest osiągnięty; inaczej 403 `EMPLOYEE_LIMIT_REACHED`.
 *
 * Woła ją trasa tylko wtedy, gdy przybywa osoba przyjmująca klientów
 * (dodanie, przywrócenie, zmiana roli z recepcji). Dodanie recepcji limitu
 * nie dotyczy.
 *
 * Przy limicie bierze `pg_advisory_xact_lock` salonu przed liczeniem, więc
 * dwa równoległe dodania nie przekroczą limitu: wołający zapisuje osobę
 * w tej samej transakcji, a blokada trwa do jej końca.
 */
export async function requireEmployeeSlot(
  tx: DbTx,
  salonId: string,
  scope: PlanScope
): Promise<NextResponse<EmployeeLimitReachedBody> | null> {
  const limit = employeeLimitFor(scope);
  if (limit === null) return null;

  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(EMPLOYEE_SLOT_LOCK_NAMESPACE))}, hashtext(${salonId}))`
  );
  const staff = await countBookableStaff(tx, salonId);
  if (staff < limit) return null;

  logger.info("Employee refused: plan employee limit reached", { salonId, staff, limit });
  return NextResponse.json(
    { success: false, code: EMPLOYEE_LIMIT_REACHED_CODE, limit, error: EMPLOYEE_LIMIT_REACHED_MESSAGE },
    { status: 403 }
  );
}
