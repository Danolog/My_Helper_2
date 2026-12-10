import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { clients, employees, serviceCategories, services, serviceVariants } from "@/lib/schema";
import { bookableRoleCondition } from "@/lib/server/bookable-staff";
import { forSalon } from "@/lib/server/repository";
import { isValidUuid } from "@/lib/validations";

/**
 * Przynależność identyfikatorów z body do salonu (P1, przegląd bezpieczeństwa).
 *
 * Trasy przyjmują `clientId` / `employeeId` / `serviceId` / `categoryId`
 * z żądania. Bez sprawdzenia, że rekord należy do salonu wizyty, można było
 * podpiąć cudzego klienta (wyciek danych w GET wizyty, SMS do obcej osoby),
 * zablokować kalendarz pracownika innego salonu albo podpiąć cudzą usługę.
 *
 * Każde podane id musi istnieć W TYM salonie — zapytanie jest zawężone do
 * `salonId` (jawne eq + kontekst RLS przez forSalon). Rekord innego salonu,
 * nieistniejący i o złym formacie dają TEN SAM błąd 400: odpowiedź nie
 * zdradza, czy identyfikator istnieje gdzie indziej. Który ref odpadł,
 * trafia wyłącznie do logu serwera.
 */

export interface SalonRefs {
  clientId?: string | null | undefined;
  employeeId?: string | null | undefined;
  serviceId?: string | null | undefined;
  categoryId?: string | null | undefined;
  /**
   * Wariant usługi (#67): musi należeć do `serviceId` z tych samych refs,
   * a ta usługa — do salonu. Wariant bez usługi = odmowa.
   */
  variantId?: string | null | undefined;
  /**
   * `employeeId` to wykonawca wizyty (rezerwacja z panelu i online, pakiet,
   * zadatki): osoba z rolą nieprzyjmującą klientów (recepcja) daje ten sam
   * 400 co obcy pracownik — przy włączonym przełączniku planów
   * (`@/lib/server/bookable-staff`). Bez flagi (np. galeria) rola bez znaczenia.
   */
  employeeMustTakeBookings?: boolean | undefined;
}

/** Jedyny komunikat błędu — celowo niezdradzający, który ref i dlaczego. */
export const SALON_REF_ERROR = "Nieprawidlowe dane dla tego salonu";

const TABLES = {
  clientId: clients,
  employeeId: employees,
  serviceId: services,
  categoryId: serviceCategories,
} as const;

type RefKey = keyof typeof TABLES;

/**
 * Zwraca `null`, gdy wszystkie podane id należą do salonu; w przeciwnym razie
 * gotową odpowiedź 400. Puste wartości (`undefined`, `null`, `""`) są
 * pomijane — o tym, czy pole jest wymagane, decyduje schemat trasy.
 */
export async function assertSalonRefs(
  salonId: string,
  refs: SalonRefs
): Promise<NextResponse | null> {
  const provided = (Object.keys(TABLES) as RefKey[])
    .map((key) => [key, refs[key]] as const)
    .filter((entry): entry is readonly [RefKey, string] => typeof entry[1] === "string" && entry[1] !== "");

  const variantId = typeof refs.variantId === "string" && refs.variantId !== "" ? refs.variantId : null;

  if (provided.length === 0 && !variantId) return null;

  const reject = (key: RefKey | "variantId", reason: "format" | "not_in_salon") => {
    logger.warn("[salon-refs] Rejected reference outside the salon", { salonId, ref: key, reason });
    return NextResponse.json({ success: false, error: SALON_REF_ERROR }, { status: 400 });
  };

  // Zły format odrzucamy przed bazą (inaczej uuid cast = 500 z Postgresa).
  for (const [key, id] of provided) {
    if (!isValidUuid(id)) return reject(key, "format");
  }
  if (variantId && !isValidUuid(variantId)) return reject("variantId", "format");
  const serviceId = typeof refs.serviceId === "string" && refs.serviceId !== "" ? refs.serviceId : null;
  if (variantId && !serviceId) return reject("variantId", "not_in_salon");

  const missing = await forSalon(salonId).raw(async (tx) => {
    for (const [key, id] of provided) {
      const table = TABLES[key];
      const roleCondition =
        key === "employeeId" && refs.employeeMustTakeBookings ? bookableRoleCondition() : undefined;
      const rows = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, id), eq(table.salonId, salonId), roleCondition))
        .limit(1);
      if (rows.length === 0) return key;
    }
    if (variantId && serviceId) {
      const rows = await tx
        .select({ id: serviceVariants.id })
        .from(serviceVariants)
        .innerJoin(services, eq(services.id, serviceVariants.serviceId))
        .where(
          and(
            eq(serviceVariants.id, variantId),
            eq(serviceVariants.serviceId, serviceId),
            eq(services.salonId, salonId)
          )
        )
        .limit(1);
      if (rows.length === 0) return "variantId" as const;
    }
    return null;
  });

  return missing ? reject(missing, "not_in_salon") : null;
}
