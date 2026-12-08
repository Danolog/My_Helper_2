/**
 * Zgoda na regulamin przy zakupie planu: kody odpowiedzi trasy zakupu, komunikaty
 * dla salonu i pole wyboru w cenniku i w oknie zmiany planu.
 *
 * Moduł bez zależności serwerowych (czyta go przeglądarka): wersja regulaminu
 * pochodzi z rejestru dokumentów, tego samego, z którym trasa porównuje wersję
 * przysłaną w żądaniu.
 */
import {
  LEGAL_DOCS_PUBLISHED,
  LEGAL_DOCUMENTS,
  isLegalPagePublished,
  type LegalDocuments,
} from "@/lib/legal/documents";
import { PAST_DUE_GRACE_DAYS } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/** 409: wersja regulaminu z żądania różni się od bieżącej (np. strona otwarta przed zmianą regulaminu). */
export const TERMS_VERSION_MISMATCH_CODE = "TERMS_VERSION_MISMATCH";

/** 409: salon nie ma akceptacji bieżącej wersji umowy powierzenia (DPA). */
export const DPA_ACCEPTANCE_REQUIRED_CODE = "DPA_ACCEPTANCE_REQUIRED";

export const TERMS_VERSION_MISMATCH_MESSAGE =
  "Regulamin zmienił się, gdy strona była otwarta. Odśwież stronę, przeczytaj aktualny regulamin i zaznacz zgodę ponownie. Nic nie zostało pobrane.";

/**
 * W ustawieniach salonu nie ma miejsca na akceptację nowej wersji DPA, więc
 * komunikat prowadzi do kontaktu (ta sama droga co przy imporcie klientek).
 */
export const DPA_ACCEPTANCE_REQUIRED_MESSAGE = `Zanim kupisz plan, potrzebujemy Twojej akceptacji aktualnej umowy powierzenia przetwarzania danych. Napisz do nas na ${SUPPORT_CONTACT}, a odpiszemy z treścią umowy. Nic nie zostało pobrane.`;

/**
 * Zdanie przy zgodzie na regulamin, gdy salon kupuje plan w okresie próbnym.
 * Regulamin w wersji płatnej (pkt 12.3): okres płatny liczy się od dnia zakupu,
 * a trasa zakupu nie przenosi pozostałych dni okresu próbnego do Stripe.
 */
export const TRIAL_FORFEIT_ON_PURCHASE_TEXT =
  "Płatność pobierzemy od razu, a niewykorzystane dni okresu próbnego przepadają.";

/**
 * Czy pokazać `TRIAL_FORFEIT_ON_PURCHASE_TEXT`: status "trialing" i okres
 * próbny jeszcze trwa (ta sama reguła co `resolveSalonAccess`: do
 * `trialEndsAt`, wyłącznie). Brak daty końca przy "trialing" = okres trwa.
 */
export function trialForfeitApplies(
  status: string,
  trialEndsAt: string | Date | null,
  now: Date = new Date(),
): boolean {
  if (status !== "trialing") return false;
  if (trialEndsAt === null) return true;
  return new Date(trialEndsAt).getTime() > now.getTime();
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
 * Dalsza część zdania zgody po odnośniku „regulamin”: „Akceptuję regulamin w wersji
 * {v}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (…)”.
 */
export function checkoutTermsConsentRest(version: string): string {
  return ` w wersji ${version}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (${PAST_DUE_GRACE_DAYS} dni, potem tryb tylko do odczytu).`;
}
