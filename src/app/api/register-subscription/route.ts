import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { parseBody, registerSubscriptionSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE, salonGateDenial } from "@/lib/beta-access";
import { TRIAL_DAYS } from "@/lib/constants";
// ADR-001: ścieżka systemowa (salonId z danych subskrypcji/Stripe, nie z sesji) — świadomie surowe db
import { db } from "@/lib/db";
import { isEmailConfigured } from "@/lib/email";
import { isOwnerMarketingConsentOn } from "@/lib/features";
import {
  checkLegalAcceptance,
  recordLegalAcceptances,
  requiredLegalVersions,
  type LegalAcceptanceInput,
} from "@/lib/legal/acceptance";
import { logger } from "@/lib/logger";
import { isKnownOwnerMarketingConsentVersion } from "@/lib/onboarding/owner-marketing-consent";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { isSalonSlugConflict, slugFromSalonName } from "@/lib/salon-slug";
import { subscriptionPlans, salonSlugHistory, salonSubscriptions, salons } from "@/lib/schema";
import { recordSignupInTx } from "@/lib/server/onboarding-signup";
import { pickFreeSalonSlug } from "@/lib/server/system";
import {
  isSubscriptionLockFailure,
  lockSalonSubscriptions,
  setSubscriptionLockTimeout,
} from "@/lib/subscription-locks";
import { isUniqueViolation } from "@/lib/subscription-predicates";

type SubscriptionRow = typeof salonSubscriptions.$inferSelect;

/** Ile razy zakładanie salonu próbuje od nowa, gdy równoległa rejestracja zajęła ten sam adres. */
const SLUG_CONFLICT_MAX_ATTEMPTS = 3;

/**
 * Ponawia całą transakcję po konflikcie adresu salonu (23505 na salons_slug_uq
 * albo salon_slug_history_pkey):
 * kolejna próba czyta zajęte adresy od nowa i bierze następny sufiks. Inne
 * błędy i konflikt w ostatniej próbie przechodzą do wołającego.
 */
async function withSlugConflictRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= SLUG_CONFLICT_MAX_ATTEMPTS || !isSalonSlugConflict(error)) throw error;
      logger.info("[Register Subscription] Salon slug taken concurrently — retry", { attempt });
    }
  }
}

function alreadySubscribed() {
  // Bez zmiany planu: ta trasa nie pobiera płatności, więc podniesienie
  // planu tutaj = Pro za darmo. Zmiana planu wyłącznie przez Stripe.
  return NextResponse.json(
    {
      success: false,
      error: "Salon ma już subskrypcję. Zmiana planu odbywa się w ustawieniach subskrypcji.",
    },
    { status: 409 }
  );
}

/**
 * POST /api/register-subscription
 *
 * Start triala dla salonu ZALOGOWANEGO konta. Woła ją SalonSetupScreen w
 * panelu, gdy zalogowane konto nie ma salonu. Formularz rejestracji
 * (use-registration.ts) trasy nie woła: rejestracja zakłada samo konto.
 *
 * Body: { salonName, industryType?, phone?, address?, planSlug?, email?: string,
 * termsVersion?, dpaVersion?, acceptanceSource? }
 * — plan okresu próbnego ustawia SERWER: zawsze SOLD_PLAN_SLUG z
 * @/lib/plan-catalog (spec kreatora 1.1, B1). `planSlug` jest opcjonalny
 * i ignorowany (stara karta przeglądarki); spoza PLANS_ON_SALE → 400 z
 * walidacji jak dotąd, ale "pro" nie daje Pro. Branża, telefon i adres
 * (ekran 1 kreatora, C2) trafiają do tego samego INSERT salons w transakcji —
 * bez stanu pośredniego „salon jest, telefonu nie ma”; istniejący salon konta
 * (druga karta, 409) nie jest nadpisywany. `salonName` (po
 * przycięciu 2–80 znaków) to nazwa nowego salonu i źródło jego adresu
 * `/s/<slug>`; brak albo zła wartość → 400 z polskim komunikatem. Imię i
 * nazwisko konta nie trafia ani do nazwy, ani do adresu salonu. `email` jest
 * ignorowany: konto zawsze z sesji (authResult.user). Istniejącej
 * subskrypcji ta trasa nie zmienia (409) — zmiana planu tylko przez Stripe
 * (/api/subscriptions/checkout, /api/subscriptions/downgrade).
 *
 * T3b (recenzja §3 — niezmiennik „każdy salon ma dokładnie jeden wiersz” od
 * strony zapisu):
 *  - salon i subskrypcja w JEDNEJ transakcji — błąd zapisu subskrypcji nie
 *    zostawia salonu bez wiersza,
 *  - blokada salonu (`lockSalonSubscriptions`) przed odczytem jego wierszy,
 *    jak w confirm i webhooku; dwie równoległe rejestracje nie dają dwóch
 *    triali,
 *  - druga linia obrony: indeksy unikalne `salons_owner_id_uq` i
 *    `salon_subscriptions_salon_current_uq` → 23505 → 409,
 *  - tylko aktywny plan (`isActive`).
 *
 * Beta na zaproszenie (@/lib/beta-access, `salonGateDenial`): tylko konto, którego
 * e-mail z sesji jest na liście BETA_ALLOWED_OWNER_EMAILS i jest potwierdzony
 * (`emailVerified`), a serwer ma pocztę (`isEmailConfigured()`); inaczej 403
 * BETA_INVITE_ONLY bez zapytań do bazy. Pusta lista = nikt; brak poczty = nikt
 * (wyjątek: BETA_ALLOW_UNVERIFIED_OWNER=1 poza hostingiem, CI i dev). To jedyna produkcyjna ścieżka
 * zakładania salonu (poza seedem).
 *
 * Akceptacja regulaminu i umowy powierzenia (@/lib/legal/acceptance): po
 * publikacji dokumentów obie bieżące wersje są wymagane (inaczej 400
 * LEGAL_ACCEPTANCE_REQUIRED, bez zapytań do bazy), a dwa wpisy
 * `legal_acceptances` powstają w tej samej transakcji co salon i trial. Ta trasa
 * działa przed istnieniem salonu, więc zapis idzie surowym `db` jak reszta
 * transakcji (rola właściciela bazy), nie przez `forSalon`.
 *
 * Źródło rejestracji, zgoda marketingowa i zdarzenie `salon_created` (spec
 * kreatora 1.1, sekcja 7; `recordSignupInTx`) — w tej samej transakcji:
 *  - `source` (parametry z adresu i kod polecenia) odporne: śmieci → 200,
 *    salon jest, wiersza źródła nie ma; źródło i `salon_created` tylko dla
 *    salonu założonego w tym żądaniu;
 *  - zgoda tylko przy włączonej fladze `OWNER_MARKETING_CONSENT`,
 *    `marketingConsent: true` i numerze wersji treści z rejestru; flaga
 *    wyłączona albo nieznana wersja → zgoda pominięta, salon powstaje.
 */
export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Beta na zaproszenie: e-mail konta z sesji musi być na liście, serwer musi mieć
    // pocztę, a e-mail musi być potwierdzony, zanim trasa przeczyta treść żądania i
    // dotknie bazy. Ta sama odpowiedź dla każdego powodu odmowy; log ma tylko
    // userId i powód (list / mail / verified), bez e-maila i bez listy.
    const denial = salonGateDenial(authResult.user, isEmailConfigured());
    if (denial !== null) {
      logger.info("[Register Subscription] Beta gate denied — 403", {
        userId: authResult.user.id,
        reason: denial,
      });
      return NextResponse.json(
        { success: false, code: BETA_INVITE_ONLY_CODE, error: BETA_INVITE_ONLY_MESSAGE },
        { status: 403 }
      );
    }

    const rawBody = await request.json();
    const parsed = parseBody(registerSubscriptionSchema, rawBody);
    if (!parsed.ok) {
      const validationError = parsed.error;
      // Błąd nazwy salonu widzi właściciel w oknie zakładania salonu, więc
      // zamiast ogólnego „Validation failed” idzie polski komunikat pola.
      const salonNameError = validationError.details.salonName;
      return NextResponse.json(
        salonNameError ? { ...validationError, error: salonNameError } : validationError,
        { status: 400 }
      );
    }
    // `planSlug` z treści celowo pominięty: plan okresu próbnego ustawia serwer.
    const {
      salonName,
      industryType,
      phone,
      address,
      city,
      termsVersion,
      dpaVersion,
      acceptanceSource,
      source,
      marketingConsent,
      marketingConsentVersion,
    } = parsed.data satisfies LegalAcceptanceInput;
    const account = authResult.user;

    // Zgoda marketingowa: tylko za flagą, przy zaznaczonym polu i wersji treści
    // z rejestru (właściciel widział dokładnie ten tekst). Nieznana wersja nie
    // blokuje założenia salonu — zgoda po prostu nie powstaje.
    let consentVersion: string | null = null;
    if (isOwnerMarketingConsentOn() && marketingConsent === true) {
      if (isKnownOwnerMarketingConsentVersion(marketingConsentVersion)) {
        consentVersion = marketingConsentVersion;
      } else {
        logger.warn("[Register Subscription] Marketing consent with unknown text version — skipped", {
          userId: account.id,
        });
      }
    }

    // Akceptacja regulaminu i DPA przed jakimkolwiek zapytaniem: bez niej salon nie
    // powstaje. Dopóki dokumenty nie są opublikowane, akceptacja nie obowiązuje.
    const legal = checkLegalAcceptance(
      { termsVersion, dpaVersion, acceptanceSource },
      requiredLegalVersions()
    );
    if (!legal.ok) {
      return NextResponse.json(legal.body, { status: 400 });
    }

    // Plan okresu próbnego wyłącznie z serwera (SOLD_PLAN_SLUG), tylko aktywny.
    const [plan] = await db
      .select()
      .from(subscriptionPlans)
      .where(and(eq(subscriptionPlans.slug, SOLD_PLAN_SLUG), eq(subscriptionPlans.isActive, true)))
      .limit(1);

    if (!plan) {
      return NextResponse.json(
        { success: false, error: "Plan not found" },
        { status: 404 }
      );
    }

    // Walidacja zwraca nazwę, telefon i adres po przycięciu (puste → null).
    const name = salonName;
    let result: { exists: true } | { salonId: string; subscription: SubscriptionRow };
    try {
      result = await withSlugConflictRetry(async () => {
        // Krótki adres `/s/<slug>` z nazwy: pierwszy wolny z `base`, `base-2`…
        // Zajęte adresy należą do innych salonów, więc czyta je wyjście
        // systemowe (tylko kolumna slug). Wybór PRZED otwarciem transakcji:
        // wyjście bierze własne połączenie z tej samej puli, a wołane w otwartej
        // transakcji trzymałoby dwa naraz — kilka równoległych rejestracji
        // mogłoby zająć całą pulę i czekać na siebie nawzajem. Wynik nie jest
        // rezerwacją: wyścig o ten sam adres kończy się 23505 na salons_slug_uq
        // albo salon_slug_history_pkey, a ponowienie wybiera adres od nowa.
        // Dla istniejącego salonu konta adres zostaje niewykorzystany.
        const slug = await pickFreeSalonSlug(slugFromSalonName(name));
        return db.transaction(async (tx) => {
          await setSubscriptionLockTimeout(tx);

          // Salon konta z sesji (jeden na konto — salons_owner_id_uq).
          const [salon] = await tx
            .select({ id: salons.id })
            .from(salons)
            .where(eq(salons.ownerId, account.id))
            .limit(1);

          let salonId = salon?.id;
          const salonCreated = !salonId;
          if (!salonId) {
            const [newSalon] = await tx
              .insert(salons)
              .values({
                name,
                // Bez e-maila konta: `salons.email` to publiczny kontakt na wizytówce
                // salonu, a adres logowania właściciela jest prywatny. Właściciel
                // wpisuje kontakt sam w ustawieniach salonu.
                ownerId: account.id,
                slug,
                // Ekran 1 kreatora: w tym samym wierszu co nazwa (C2).
                phone: phone ?? null,
                address: address ?? null,
                // Miasto po normalizacji (src/lib/salon-city.ts) albo null.
                city: city ?? null,
                industryType: industryType ?? null,
              })
              .returning({ id: salons.id });
            if (!newSalon) throw new Error("Register subscription: salon insert returned no row");
            salonId = newSalon.id;
            // Adres bieżący w rejestrze adresów: klucz główny `slug` odrzuca adres,
            // który inny salon ma albo miał (także porzucony równolegle po
            // wyborze wyżej) — 23505 i ponowienie jak przy salons_slug_uq. Zapis
            // w tej samej transakcji co salon (surowe tx jak reszta transakcji).
            await tx.insert(salonSlugHistory).values({ slug, salonId });
          }

          await lockSalonSubscriptions(tx, salonId);

          // Dowolny wiersz (także canceled) = bez drugiego triala.
          const [existingSub] = await tx
            .select({ id: salonSubscriptions.id })
            .from(salonSubscriptions)
            .where(eq(salonSubscriptions.salonId, salonId))
            .limit(1);
          if (existingSub) return { exists: true } as const;

          const trialEnd = new Date();
          trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);

          const [subscription] = await tx
            .insert(salonSubscriptions)
            .values({
              salonId,
              planId: plan.id,
              status: "trialing",
              trialEndsAt: trialEnd,
              currentPeriodStart: new Date(),
              currentPeriodEnd: trialEnd,
            })
            .returning();
          if (!subscription) throw new Error("Register subscription: subscription insert returned no row");

          // Dowód akceptacji w tej samej transakcji co salon i trial: błąd zapisu cofa całość.
          if (legal.acceptance) {
            await recordLegalAcceptances(tx, { salonId, userId: account.id, acceptance: legal.acceptance });
          }
          // Źródło, zgoda i `salon_created`: w tej samej transakcji (błąd cofa całość).
          await recordSignupInTx(tx, {
            salonId,
            userId: account.id,
            salonCreated,
            source,
            marketingConsentVersion: consentVersion,
          });
          return { salonId, subscription };
        });
      });
    } catch (error) {
      // Adres salonu wciąż zajmowany równolegle po wszystkich próbach — jak
      // blokada: nic nie zapisano, klient może ponowić.
      if (isSubscriptionLockFailure(error) || isSalonSlugConflict(error)) {
        logger.warn("[Register Subscription] Lock failure or slug conflict — retry", { userId: account.id });
        return NextResponse.json(
          { success: false, code: "LOCK_BUSY", error: "Rejestracja jest w toku. Spróbuj ponownie za chwilę." },
          { status: 503 }
        );
      }
      // Równoległa rejestracja tego samego konta zdążyła pierwsza
      // (salons_owner_id_uq albo salon_subscriptions_salon_current_uq).
      if (isUniqueViolation(error)) {
        logger.info("[Register Subscription] Concurrent registration won — 409", { userId: account.id });
        return alreadySubscribed();
      }
      throw error;
    }

    if ("exists" in result) return alreadySubscribed();

    const { salonId, subscription } = result;
    logger.info("[Register Subscription] Created trial subscription", {
      salonId,
      planSlug: plan.slug,
      trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
    });

    return NextResponse.json({
      success: true,
      data: {
        subscriptionId: subscription.id,
        planName: plan.name,
        planSlug: plan.slug,
        status: subscription.status,
        trialEndsAt: subscription.trialEndsAt,
      },
    });
  } catch (error) {
    logger.error("[Register Subscription] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to create subscription" },
      { status: 500 }
    );
  }
}
