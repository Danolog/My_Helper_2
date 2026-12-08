/**
 * Tryb tylko do odczytu salonu (decyzja D2, docs/PLAN_WEJSCIA_NA_RYNEK_2026-11.md):
 * po końcu okresu próbnego albo subskrypcji panel salonu pokazuje dane, ale
 * nie przyjmuje zapisów, a rezerwacje online są wstrzymane.
 *
 * Moduł bez importów serwerowych: kod odpowiedzi i teksty czytają też
 * komponenty klienckie (baner panelu, `mutationFetch`, strona salonu).
 * Egzekwowanie po stronie serwera: `requireWritableSalon`
 * (`@/lib/salon-write-access`).
 */
import type { SalonAccessState } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/** Kod odpowiedzi 403 dla zapisu w salonie bez pełnego dostępu. */
export const SALON_READ_ONLY_CODE = "SALON_READ_ONLY";

/** Tytuł banera panelu i komunikat zapisu po zakończonym okresie próbnym. */
export const TRIAL_ENDED_READ_ONLY_TITLE = "Okres próbny zakończony – panel w trybie tylko do odczytu";

/** Tytuł banera panelu, gdy subskrypcja jest nieaktywna (anulowana, zaległa płatność, brak). */
export const SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE =
  "Subskrypcja nieaktywna – panel w trybie tylko do odczytu";

const DATA_SAFE_SENTENCE =
  "Twoje dane są bezpieczne i możesz je przeglądać, ale dodawanie i zmiany są wstrzymane do wykupienia planu.";

/**
 * Treść banera panelu w trybie tylko do odczytu. Bez zdania o zakupie: baner
 * dokleja wezwanie do wykupu albo kontakt wg flagi zakupu planu.
 */
export const READ_ONLY_BANNER_TEXT =
  "Twoje dane są bezpieczne i możesz je przeglądać, ale dodawanie i zmiany są wstrzymane.";

/** Dopisek banera, gdy zakup planu jest zamknięty (`isPlanPurchaseOpen()` false). */
export const READ_ONLY_CONTACT_TEXT = "W sprawie dalszego dostępu napisz na kontakt@nordsignal.cc.";

/** Dopisek banera, gdy zakup planu jest otwarty. */
export const READ_ONLY_PURCHASE_TEXT = "Wykup subskrypcję, aby wrócić do pełnego dostępu.";

/**
 * Co zrobić po nieudanej płatności za plan. Portalu płatności Stripe w panelu
 * nie ma: fakturę opłaca się inną kartą przez link z e-maila o nieudanej
 * płatności, a stałą zmianę karty zgłasza się e-mailem. Nowy zakup nie jest
 * drogą wyjścia — subskrypcja w Stripe dalej istnieje (dług D-811-1).
 */
export const PAYMENT_FAILED_ACTION_TEXT = `Opłać fakturę inną kartą przez link z e-maila o nieudanej płatności albo napisz na ${SUPPORT_CONTACT}, żeby zmienić kartę.`;

/** Tytuł banera panelu w okresie łaski po nieudanej płatności (`past_due`, pełny dostęp). */
export const PAYMENT_FAILED_GRACE_TITLE = "Płatność nie przeszła — zaktualizuj kartę";

/** Dopisek banera tylko do odczytu po okresie łaski (`past_due`) zamiast wezwania do wykupu. */
export const READ_ONLY_PAST_DUE_TEXT = `Płatność za plan nie przeszła. ${PAYMENT_FAILED_ACTION_TEXT}`;

const GRACE_DATE_PL = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Warsaw",
});

/**
 * Treść banera w okresie łaski: termin pełnego dostępu (`access.until` z serwera),
 * gdy jest poprawną datą, potem co zrobić.
 */
export function paymentFailedGraceText(until: string | null): string {
  const date = until ? new Date(until) : null;
  const deadline =
    date && !Number.isNaN(date.getTime())
      ? `Pełny dostęp zostaje do ${GRACE_DATE_PL.format(date)}, potem panel przejdzie w tryb tylko do odczytu. `
      : "";
  return `${deadline}${PAYMENT_FAILED_ACTION_TEXT}`;
}

/** Odczyt subskrypcji się nie udał: zapis wstrzymany (fail-closed), bez sugerowania, że plan wygasł. */
export const SALON_ACCESS_UNAVAILABLE_MESSAGE =
  "Nie udało się sprawdzić subskrypcji salonu, więc zapis został wstrzymany. Spróbuj ponownie za chwilę.";

/**
 * Komunikat dla klientki salonu (gość, portal). Nie zdradza stanu subskrypcji
 * salonu — to sprawa między salonem a nami.
 */
export const ONLINE_BOOKING_UNAVAILABLE_MESSAGE =
  "Ten salon nie przyjmuje teraz rezerwacji online. Skontaktuj się z salonem bezpośrednio.";

/**
 * Komunikat dla właścicielki przy jej linku do wizytówki (kafelek na ekranie
 * „Dziś”), gdy panel jest w trybie tylko do odczytu. Tekst dla klientki to
 * `ONLINE_BOOKING_UNAVAILABLE_MESSAGE`.
 */
export const OWNER_ONLINE_BOOKING_PAUSED_MESSAGE =
  "Rezerwacje online są wstrzymane, dopóki panel jest w trybie tylko do odczytu. Klientki zobaczą stronę salonu, ale nie zarezerwują wizyty.";

/** Kto dostaje odmowę: personel salonu (panel) albo klientka (rezerwacja online). */
export type SalonWriteAudience = "staff" | "public";

/** Tytuł trybu tylko do odczytu dla personelu wg stanu dostępu. */
export function readOnlyTitle(state: SalonAccessState): string {
  return state === "expired" ? TRIAL_ENDED_READ_ONLY_TITLE : SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE;
}

/**
 * Komunikat odmowy zapisu. Klientka zawsze dostaje ten sam neutralny tekst;
 * personel — powód (koniec okresu próbnego, nieaktywna subskrypcja albo błąd
 * odczytu subskrypcji).
 */
export function salonReadOnlyMessage(state: SalonAccessState, audience: SalonWriteAudience): string {
  if (audience === "public") return ONLINE_BOOKING_UNAVAILABLE_MESSAGE;
  if (state === "unavailable") return SALON_ACCESS_UNAVAILABLE_MESSAGE;
  return `${readOnlyTitle(state)}. ${DATA_SAFE_SENTENCE}`;
}

/** Treść odpowiedzi 403 `SALON_READ_ONLY`. */
export type SalonReadOnlyBody = {
  success: false;
  code: typeof SALON_READ_ONLY_CODE;
  error: string;
};

/** Czy treść odpowiedzi to odmowa `SALON_READ_ONLY` (sprawdzenie po stronie klienta). */
export function isSalonReadOnlyBody(body: unknown): body is SalonReadOnlyBody {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === SALON_READ_ONLY_CODE &&
    typeof (body as { error?: unknown }).error === "string"
  );
}
