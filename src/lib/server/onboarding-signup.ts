/**
 * Zapisy kreatora zakładania salonu (spec kreatora 1.1, sekcja 7; migracja 0026):
 * źródło rejestracji, zgoda marketingowa właściciela, zdarzenia pomiaru.
 *
 * - Zapisy przy zakładaniu salonu (`recordSignupInTx`) biegną w transakcji
 *   `POST /api/register-subscription` (surowe `tx` trasy, rola właściciela
 *   bazy — salon dopiero powstaje), razem z salonem, triala i akceptacją
 *   dokumentów: błąd zapisu cofa całość.
 * - Zdarzenia z sesji (`recordOnboardingEvent`) i `first_online_booking`
 *   idą przez `forSalon` (kontekst RLS salonu).
 *
 * Salon demonstracyjny nie zapisuje zdarzeń (`isDemoSalon`).
 */
import { eq } from "drizzle-orm";
import { isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import type { OnboardingEventRow } from "@/lib/onboarding/events";
import {
  REGISTRATION_PARAM_KEYS,
  isValidRegistrationParam,
  registrationSourceKind,
  type RegistrationSource,
} from "@/lib/registration-params";
import { toErrorIdentity } from "@/lib/safe-error";
import { onboardingEvents, ownerMarketingConsents, salonSignupSources, salons } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";

/** Wiersz `salon_signup_sources` bez salonu; `null` = brak źródła (brak wiersza). */
export function signupSourceValues(source: RegistrationSource | null | undefined) {
  if (!source) return null;
  const pick = (key: (typeof REGISTRATION_PARAM_KEYS)[number]) => {
    const value = source[key];
    return isValidRegistrationParam(value) ? value : null;
  };
  const values = {
    ref: pick("ref"),
    utmSource: pick("utm_source"),
    utmMedium: pick("utm_medium"),
    utmCampaign: pick("utm_campaign"),
    code: pick("code"),
  };
  if (Object.values(values).every((value) => value === null)) return null;
  // Flaga ręcznego wpisu ma sens tylko przy zapisanym kodzie.
  return { ...values, codeEnteredManually: values.code !== null && source.codeEnteredManually === true };
}

export interface SignupRecordInput {
  salonId: string;
  userId: string;
  /** Salon powstał w tej transakcji (nie istniał wcześniej): źródło i `salon_created`. */
  salonCreated: boolean;
  /** Źródło z ekranu zakładania salonu (po schemacie trasy). */
  source: RegistrationSource | null | undefined;
  /** Wersja treści zgody z rejestru; `null` = bez zgody (pole niezaznaczone albo flaga wyłączona). */
  marketingConsentVersion: string | null;
}

/**
 * Źródło, zgoda i `salon_created` w transakcji zakładania salonu.
 * Źródło i zdarzenie tylko dla salonu założonego w tej transakcji; zgoda —
 * przy każdym starcie triala z zaznaczonym polem. Powtórny zapis zgody tego
 * samego konta i drugie `salon_created` → `ON CONFLICT DO NOTHING`
 * (indeksy unikalne częściowe z migracji 0026).
 */
export async function recordSignupInTx(tx: DbTx, input: SignupRecordInput): Promise<void> {
  const { salonId, userId, salonCreated, source, marketingConsentVersion } = input;

  if (salonCreated) {
    const sourceValues = signupSourceValues(source);
    if (sourceValues) {
      await tx.insert(salonSignupSources).values({ salonId, ...sourceValues });
    }
    const kind = registrationSourceKind(
      sourceValues && {
        ref: sourceValues.ref ?? undefined,
        utm_source: sourceValues.utmSource ?? undefined,
        utm_medium: sourceValues.utmMedium ?? undefined,
        utm_campaign: sourceValues.utmCampaign ?? undefined,
        code: sourceValues.code ?? undefined,
      }
    );
    await tx
      .insert(onboardingEvents)
      .values({ salonId, name: "salon_created", props: { has_source: kind !== "brak", source_kind: kind } })
      .onConflictDoNothing();
  }

  if (marketingConsentVersion !== null) {
    await tx
      .insert(ownerMarketingConsents)
      .values({ salonId, userId, consentTextVersion: marketingConsentVersion, source: "create_salon" })
      .onConflictDoNothing();
  }
}

/**
 * Zdarzenie z kreatora (trasa `POST /api/onboarding/events`), salon z sesji.
 * Salon demo → nic (`false`). Błąd bazy przechodzi do trasy (500).
 */
export async function recordOnboardingEvent(salonId: string, row: OnboardingEventRow): Promise<boolean> {
  if (isDemoSalon(salonId)) return false;
  await forSalon(salonId).raw((tx) => tx.insert(onboardingEvents).values({ salonId, ...row }));
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `first_online_booking` po zatwierdzeniu rezerwacji online (gość i portal
 * klienta). `salonId` z zapisanej wizyty, nie z parametru żądania. Najwyżej
 * raz na salon (`ON CONFLICT DO NOTHING`). Nigdy nie rzuca: błąd pomiaru
 * jest logowany i nie zmienia odpowiedzi rezerwacji.
 */
export async function recordFirstOnlineBooking(salonId: string): Promise<void> {
  if (!salonId || isDemoSalon(salonId)) return;
  try {
    await forSalon(salonId).raw(async (tx) => {
      const [salon] = await tx
        .select({ createdAt: salons.createdAt })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1);
      if (!salon) return;
      const days = Math.max(0, Math.floor((Date.now() - salon.createdAt.getTime()) / DAY_MS));
      await tx
        .insert(onboardingEvents)
        .values({ salonId, name: "first_online_booking", props: { days_since_created: days } })
        .onConflictDoNothing();
    });
  } catch (error) {
    logger.warn("[Onboarding events] first_online_booking not recorded", { salonId, ...toErrorIdentity(error) });
  }
}
