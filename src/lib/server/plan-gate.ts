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
 * `forSalon(salonId).raw`, w której trasa dodaje albo przywraca osobę
 * (przekroczony limit czekania na blokadę → `employeeSlotBusyResponse`).
 * Zejście na plan z limitem (zakup Basic, zmiana planu przez administratora):
 * `staffOverPlanLimit` + `employeeLimitExceededForPlanResponse`; zmiana planu
 * przez administratora bierze przed liczeniem tę samą blokadę
 * (`lockEmployeeSlots`), więc nie przeplata się z dodaniem osoby.
 *
 * Fail-closed przy włączonym `PLAN_TIERS_ENFORCED`: błąd odczytu subskrypcji
 * daje zakres `basic` (odmowę), nigdy `pro`. Przy wyłączonym przełączniku
 * zakres to `pro` także wtedy (zachowanie sprzed planów); zapis zamyka tryb
 * tylko do odczytu (`unavailable` → `read_only`), sprawdzany przed zakresem.
 */
import { NextResponse } from "next/server";
import { and, count, eq, ne, notInArray, sql } from "drizzle-orm";
import { NON_PROVIDER_ROLES } from "@/lib/employee-roles";
import { logger } from "@/lib/logger";
import {
  EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE,
  EMPLOYEE_LIMIT_REACHED_CODE,
  EMPLOYEE_SLOT_BUSY_CODE,
  EMPLOYEE_LIMIT_REACHED_MESSAGE,
  PLAN_FEATURE_PRO_ONLY_MESSAGE,
  PLAN_TIERS_ENFORCED,
  PLAN_UPGRADE_REQUIRED_CODE,
  employeeLimitExceededForPlanMessage,
  employeeLimitFor,
  parsePlanScope,
  planAllows,
  planScopeFor,
  type PlanFeature,
  type PlanScope,
} from "@/lib/plan-access";
import { SALON_READ_ONLY_CODE, salonReadOnlyMessage, type SalonReadOnlyBody, type SalonWriteAudience } from "@/lib/salon-read-only";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { employees } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import { readSalonAccessInTx } from "@/lib/server/salon-access-tx";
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
 * `SET LOCAL lock_timeout` transakcji, która czeka na blokadę limitu osób.
 * Drugie żądanie tego salonu czeka najwyżej tyle, potem 503 z prośbą
 * o ponowienie (`employeeSlotBusyResponse`) zamiast trzymać połączenie z puli.
 * Obowiązuje do końca transakcji wołającego, także przy jego zapisie.
 */
export const EMPLOYEE_SLOT_LOCK_TIMEOUT = "5s";

/** Treść 503 `EMPLOYEE_SLOT_BUSY`. */
export type EmployeeSlotBusyBody = {
  success: false;
  code: typeof EMPLOYEE_SLOT_BUSY_CODE;
  error: string;
};

/** Treść 409 `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN`. */
export type EmployeeLimitExceededForPlanBody = {
  success: false;
  code: typeof EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE;
  staff: number;
  limit: number;
  error: string;
};

/** Liczba osób przyjmujących klientów ponad limit planu docelowego. */
export type StaffOverPlanLimit = { staff: number; limit: number };

/** Opcje liczenia osób: `excludeEmployeeId` — osoba, którą trasa właśnie zmienia (reaktywacja, zmiana roli). */
export type BookableStaffCountOptions = { excludeEmployeeId?: string };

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
 *
 * `excludeEmployeeId`: liczy pozostałe osoby, bez tej, którą trasa zmienia —
 * ponowna reaktywacja osoby już aktywnej nie zajmuje drugiego miejsca.
 */
export async function countBookableStaff(
  tx: DbTx,
  salonId: string,
  options: BookableStaffCountOptions = {}
): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(employees)
    .where(
      and(
        eq(employees.salonId, salonId),
        eq(employees.isActive, true),
        notInArray(employees.role, [...NON_PROVIDER_ROLES]),
        options.excludeEmployeeId ? ne(employees.id, options.excludeEmployeeId) : undefined
      )
    );
  return Number(row?.value ?? 0);
}

/**
 * `SET LOCAL lock_timeout` dla zmian zespołu salonu (`EMPLOYEE_SLOT_LOCK_TIMEOUT`).
 * PUT osoby ustawia go przed `SELECT … FOR UPDATE` wiersza, żeby także
 * czekanie na wiersz kończyło się 503, a nie trzymało połączenia z puli.
 */
export async function setEmployeeSlotLockTimeout(tx: DbTx): Promise<void> {
  await tx.execute(sql.raw(`set local lock_timeout = '${EMPLOYEE_SLOT_LOCK_TIMEOUT}'`));
}

/**
 * Blokada limitu osób salonu do końca transakcji wołającego
 * (`pg_advisory_xact_lock(EMPLOYEE_SLOT_LOCK_NAMESPACE, hashtext(salonId))`).
 * Bez `lock_timeout`: ustawia go wołający (`requireEmployeeSlot`, a zmiana
 * planu przez administratora — w `withSalonSubscriptionLock`).
 *
 * Kolejność blokad jest jedna: najpierw subskrypcja salonu (zmiana planu),
 * potem osoby. Trasy pracowników nie biorą blokady subskrypcji, a zakres planu
 * czytają zwykłym odczytem (bez blokady) w swojej transakcji, więc zakleszczenia nie ma.
 */
export async function lockEmployeeSlots(tx: DbTx, salonId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(EMPLOYEE_SLOT_LOCK_NAMESPACE))}, hashtext(${salonId}))`
  );
}

/**
 * Zakres planu salonu odczytany w transakcji wołającego (`readSalonAccessInTx`,
 * punkt zapisu — błąd odczytu nie psuje transakcji). Nie rzuca: błąd odczytu
 * → `basic` przy włączonym przełączniku (fail-closed).
 */
async function planScopeInTx(tx: DbTx, salonId: string): Promise<PlanScope> {
  let access: SalonAccess;
  try {
    access = await readSalonAccessInTx(tx, salonId);
  } catch (error) {
    // readSalonAccessInTx nie rzuca z założenia; obrona na wypadek zmiany.
    logger.error("Error reading salon plan scope in transaction", { error, salonId });
    access = { ...SALON_ACCESS_UNAVAILABLE };
  }
  return planScopeFor(access, PLAN_TIERS_ENFORCED);
}

/**
 * Miejsce na kolejną osobę przyjmującą klientów: `null`, gdy przełącznik
 * planów jest wyłączony, plan salonu nie ma limitu albo limit nie jest
 * osiągnięty; inaczej 403 `EMPLOYEE_LIMIT_REACHED`.
 *
 * Woła ją trasa tylko wtedy, gdy przybywa osoba przyjmująca klientów
 * (dodanie, przywrócenie, zmiana roli z recepcji). Dodanie recepcji limitu
 * nie dotyczy.
 *
 * Przy włączonym przełączniku ustawia `lock_timeout` transakcji i bierze
 * blokadę salonu (`lockEmployeeSlots`) — także na Pro i w okresie próbnym —
 * i dopiero pod nią czyta zakres planu i liczy osoby. Dwa równoległe dodania
 * nie przekroczą limitu (wołający zapisuje osobę w tej samej transakcji,
 * blokada trwa do jej końca), a zmiana planu na Basic przez administratora
 * (ta sama blokada) nie wciśnie się między odczyt zakresu Pro a zapis.
 * Blokada zajęta dłużej niż limit czekania → błąd Postgresa 55P03 do
 * wołającego (transakcja się wycofuje); trasa rozpoznaje go
 * `isRetryableLockFailure` i odpowiada `employeeSlotBusyResponse`.
 * `lock_timeout` obowiązuje do końca transakcji, więc 55P03 z innej blokady
 * (np. wiersza przy zapisie) też kończy się tym samym 503 — wynik dla salonu
 * poprawny (nic nie zapisano), choć log mówi o blokadzie limitu.
 *
 * Zakres planu czyta `readSalonAccessInTx` po zdobyciu blokady, w tej samej
 * transakcji (to samo połączenie): pod blokadą żądanie nie sięga po drugie
 * połączenie z puli, więc kilka równoległych zmian zespołu nie zajmie całej
 * puli, czekając na siebie nawzajem. Odczyt w READ COMMITTED po zdobyciu
 * blokady widzi zatwierdzoną zmianę planu przez administratora (zmiana planu
 * jest już zatwierdzona albo czeka na tę blokadę). Błąd odczytu → `basic`
 * (fail-closed).
 *
 * `excludeEmployeeId`: przy reaktywacji i zmianie roli liczy pozostałe osoby
 * (zmieniana osoba zajmie zwolnione miejsce, a nie drugie).
 */
export async function requireEmployeeSlot(
  tx: DbTx,
  salonId: string,
  options: BookableStaffCountOptions = {}
): Promise<NextResponse<EmployeeLimitReachedBody> | null> {
  if (!PLAN_TIERS_ENFORCED) return null;

  await setEmployeeSlotLockTimeout(tx);
  await lockEmployeeSlots(tx, salonId);
  const limit = employeeLimitFor(await planScopeInTx(tx, salonId));
  if (limit === null) return null;

  const staff = await countBookableStaff(tx, salonId, options);
  if (staff < limit) return null;

  logger.info("Employee refused: plan employee limit reached", { salonId, staff, limit });
  return NextResponse.json(
    { success: false, code: EMPLOYEE_LIMIT_REACHED_CODE, limit, error: EMPLOYEE_LIMIT_REACHED_MESSAGE },
    { status: 403 }
  );
}

/** Po ilu sekundach ponowić zmianę zespołu po 503 `EMPLOYEE_SLOT_BUSY` (nagłówek `Retry-After`). */
export const EMPLOYEE_SLOT_RETRY_AFTER_SECONDS = 5;

/** 503 `EMPLOYEE_SLOT_BUSY`: inna zmiana zespołu salonu trzymała blokadę dłużej niż limit czekania; nic nie zapisano. */
export function employeeSlotBusyResponse(): NextResponse<EmployeeSlotBusyBody> {
  return NextResponse.json(
    {
      success: false,
      code: EMPLOYEE_SLOT_BUSY_CODE,
      error: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę.",
    },
    { status: 503, headers: { "Retry-After": String(EMPLOYEE_SLOT_RETRY_AFTER_SECONDS) } }
  );
}

/**
 * Limit osób planu o danym slugu, gdy przełącznik planów jest włączony;
 * `null` — bez limitu (Pro albo przełącznik wyłączony). Nieznany slug → limit
 * Basic. Trasa może po nim pominąć transakcję liczenia, gdy limitu nie ma.
 */
export function planEmployeeLimit(planSlug: string): number | null {
  if (!PLAN_TIERS_ENFORCED) return null;
  return employeeLimitFor(parsePlanScope(planSlug));
}

/**
 * Czy salon zmieści się w limicie osób planu docelowego (`targetPlanSlug`:
 * slug kupowanego albo ustawianego planu; nieznany → limit Basic). `null`,
 * gdy przełącznik planów jest wyłączony, plan nie ma limitu albo osób jest
 * najwyżej tyle, ile limit; inaczej liczba osób i limit.
 *
 * Bez blokady: zmiana planu przez administratora bierze przed liczeniem
 * `lockEmployeeSlots`; zakup Basic liczy osoby bez blokady (okno płatności
 * zamyka ostrzeżenie przy aktywacji w `confirmSubscriptionCheckout`).
 * Biegnie w transakcji wołającego (`forSalon(salonId).raw`).
 */
export async function staffOverPlanLimit(
  tx: DbTx,
  salonId: string,
  targetPlanSlug: string
): Promise<StaffOverPlanLimit | null> {
  const limit = planEmployeeLimit(targetPlanSlug);
  if (limit === null) return null;
  const staff = await countBookableStaff(tx, salonId);
  return staff > limit ? { staff, limit } : null;
}

/**
 * 409 `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` z liczbą osób i limitem.
 * `nothingCharged`: zakup planu dopisuje, że nic nie zostało pobrane.
 */
export function employeeLimitExceededForPlanResponse(
  over: StaffOverPlanLimit,
  options: { nothingCharged?: boolean } = {}
): NextResponse<EmployeeLimitExceededForPlanBody> {
  const message = employeeLimitExceededForPlanMessage(over.staff);
  return NextResponse.json(
    {
      success: false,
      code: EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE,
      staff: over.staff,
      limit: over.limit,
      error: options.nothingCharged ? `${message} Nic nie zostało pobrane.` : message,
    },
    { status: 409 }
  );
}
