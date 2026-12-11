/**
 * Zgoda na regulamin przy zakupie planu: kody odpowiedzi trasy zakupu, komunikaty
 * dla salonu i pole wyboru w cenniku i w oknie zmiany planu. Także pole akceptacji
 * umowy powierzenia (DPA), które panel pokazuje po odmowie 409 DPA_ACCEPTANCE_REQUIRED.
 *
 * Moduł bez zależności serwerowych (czyta go przeglądarka): wersja regulaminu
 * pochodzi z rejestru dokumentów, tego samego, z którym trasa porównuje wersję
 * przysłaną w żądaniu.
 */
import {
  LEGAL_DOCS_PUBLISHED,
  LEGAL_DOCUMENTS,
  documentVersionFromResponse,
  isLegalPagePublished,
  type LegalDocuments,
} from "@/lib/legal/documents";
import { PILOT_DISCOUNT_PAYMENTS, PILOT_DISCOUNT_PERCENT } from "@/lib/plan-price";
import { PAST_DUE_GRACE_DAYS, isTrialRunning } from "@/lib/subscription-predicates";

/** 409: wersja regulaminu z żądania różni się od bieżącej (np. strona otwarta przed zmianą regulaminu). */
export const TERMS_VERSION_MISMATCH_CODE = "TERMS_VERSION_MISMATCH";

/** 409: salon nie ma akceptacji bieżącej wersji umowy powierzenia (DPA). */
export const DPA_ACCEPTANCE_REQUIRED_CODE = "DPA_ACCEPTANCE_REQUIRED";

export const TERMS_VERSION_MISMATCH_MESSAGE =
  "Regulamin zmienił się, gdy strona była otwarta. Odśwież stronę, przeczytaj aktualny regulamin i zaznacz zgodę ponownie. Nic nie zostało pobrane.";

/**
 * Komunikat panelu po 409 TERMS_VERSION_MISMATCH, gdy odpowiedź podała bieżącą wersję
 * (`termsVersion`): karta zakupu pokazuje od razu pole zgody z nową wersją, więc
 * odświeżanie strony jest zbędne. `TERMS_VERSION_MISMATCH_MESSAGE` z trasy zostaje
 * dla kart otwartych przed tą zmianą (stara paczka nie umie podmienić wersji).
 */
export const TERMS_CHANGED_RECONSENT_MESSAGE =
  "Regulamin zmienił się, gdy strona była otwarta. Przeczytaj aktualny regulamin i zaznacz zgodę ponownie przy nowej wersji. Nic nie zostało pobrane.";

export { documentVersionFromResponse };

/**
 * Salon nie ma akceptacji bieżącej wersji DPA, a żądanie nie przyniosło jej w polu
 * `acceptedDpaVersion`. Panel pokazuje wtedy pole „Akceptuję umowę powierzenia w wersji X”
 * (`checkoutDpaConsent`), a zaznaczenie go i ponowny zakup zapisuje akceptację.
 */
export const DPA_ACCEPTANCE_REQUIRED_MESSAGE =
  "Zaznacz akceptację aktualnej umowy powierzenia i kup ponownie. Nic nie zostało pobrane.";

/**
 * 409 DPA_ACCEPTANCE_REQUIRED, gdy żądanie przyniosło `acceptedDpaVersion` różną od bieżącej
 * (karta otwarta przed zmianą wersji umowy): odświeżenie strony daje bieżącą wersję w polu.
 */
export const DPA_VERSION_MISMATCH_MESSAGE =
  "Umowa powierzenia zmieniła się od otwarcia strony. Odśwież stronę i zaakceptuj bieżącą wersję. Nic nie zostało pobrane.";

/**
 * Zdanie przy zgodzie na regulamin, gdy salon kupuje plan w okresie próbnym.
 * Regulamin w wersji płatnej (pkt 12.3): okres płatny liczy się od dnia zakupu,
 * a trasa zakupu nie przenosi pozostałych dni okresu próbnego do Stripe.
 */
export const TRIAL_FORFEIT_ON_PURCHASE_TEXT =
  "Płatność pobierzemy od razu, a niewykorzystane dni okresu próbnego przepadają.";

/**
 * Zdanie przy zgodzie na regulamin zamiast `TRIAL_FORFEIT_ON_PURCHASE_TEXT`,
 * gdy salon kupuje plan w trakcie pilotażu (teksty prawne pilotażu, §3.4):
 * zakup kończy bezpłatny pilotaż od razu, a rabat liczy się od tej płatności.
 */
export const PILOT_FORFEIT_ON_PURCHASE_TEXT =
  "Płatność pobierzemy od razu, a niewykorzystane dni bezpłatnego pilotażu przepadają. Rabat liczymy od tej płatności.";

/**
 * Dopisek do zgody na regulamin przy zakupie z rabatem pilotażowym (teksty
 * prawne pilotażu, §3.3): zgoda obejmuje cenę po rabacie (regulamin pkt 12.3).
 */
export const PILOT_DISCOUNT_CONSENT_TEXT = `Akceptuję też cenę z rabatem pilotażowym: pierwsze ${PILOT_DISCOUNT_PAYMENTS} miesięcznych opłat o ${PILOT_DISCOUNT_PERCENT}% niższe, potem pełna cena planu. Rabat przysługuje raz i nie wraca po rezygnacji.`;

/**
 * Czy pokazać `TRIAL_FORFEIT_ON_PURCHASE_TEXT`: status "trialing" i okres
 * próbny jeszcze trwa (`isTrialRunning`, ta sama reguła co `resolveSalonAccess`).
 * Brak daty końca = okres nie trwa: salon i tak jest wtedy tylko do odczytu,
 * więc nie ma dni, które mogłyby przepaść.
 */
export function trialForfeitApplies(
  status: string,
  trialEndsAt: string | Date | null,
  now: Date = new Date(),
): boolean {
  return status === "trialing" && isTrialRunning(trialEndsAt, now);
}

/** Pole wyboru zgody: odnośnik do regulaminu i wersja, którą formularz wyśle jako `acceptedTermsVersion`. */
export type CheckoutTermsConsent = {
  readonly href: string;
  readonly version: string;
};

/**
 * Pole zgody przy zakupie planu. `null`, gdy regulamin nie jest opublikowany albo
 * nie ma wersji: wtedy nie ma czego zaakceptować, a przycisk zakupu zostaje
 * nieaktywny (trasa i tak odmówi zakupu bez zgody).
 */
export function checkoutTermsConsent(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): CheckoutTermsConsent | null {
  const terms = documents.terms;
  if (!isLegalPagePublished("terms", published, documents) || terms.version === null) return null;
  return { href: terms.href, version: terms.version };
}

/**
 * Pole akceptacji umowy powierzenia przy zakupie planu (po 409 DPA_ACCEPTANCE_REQUIRED):
 * odnośnik do treści DPA i wersja, którą formularz wyśle jako `acceptedDpaVersion`.
 * `null`, gdy DPA nie jest opublikowana albo nie ma wersji (trasa i tak odmówi zakupu).
 * Wersja z tego samego rejestru, z którym trasa porównuje pole; zapisuje wersję z serwera.
 */
export function checkoutDpaConsent(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): CheckoutTermsConsent | null {
  const dpa = documents.dpa;
  if (!isLegalPagePublished("dpa", published, documents) || dpa.version === null) return null;
  return { href: dpa.href, version: dpa.version };
}

/**
 * Dalsza część zdania zgody po odnośniku „regulamin”: „Akceptuję regulamin w wersji
 * {v}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (…)”.
 */
export function checkoutTermsConsentRest(version: string): string {
  return ` w wersji ${version}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (${PAST_DUE_GRACE_DAYS} dni, potem tryb tylko do odczytu).`;
}
