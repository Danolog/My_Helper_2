/**
 * Treści zgód z numerami wersji (dokument „Treści zgód z numerami wersji”,
 * docs/business/spolecznosc-dokumenty/06-tresci-zgod.md). Tekst o danym
 * numerze jest niezmienny: zmiana tekstu = nowy numer tutaj i w dokumencie.
 * Rejestr zapisuje przy zgodzie numer wersji, którą zobaczył klient.
 *
 * Plik bez zależności serwerowych: korzysta z niego strona rezerwacji,
 * karta klienta w panelu i trasy.
 */
import type { ClientConsentPurpose } from "./constants";

/** Znacznik nazwy salonu w tekstach (`{NAZWA_SALONU}` w dokumencie). */
const SALON_NAME_PLACEHOLDER = "{NAZWA_SALONU}";

/** Pole zgody przy rezerwacji online (bez odnośnika do informacji o danych). */
export const SLOT_OFFERS_BOOKING_VERSION = "okienka.zgoda.v1";
const SLOT_OFFERS_BOOKING_TEXT = `Chcę dostawać od ${SALON_NAME_PLACEHOLDER} SMS-y i e-maile o wolnych terminach w tym salonie. Mogę się wypisać w każdej chwili linkiem z wiadomości.`;

/** Zapis zgody przez personel na prośbę klienta. */
export const SLOT_OFFERS_STAFF_VERSION = "okienka.personel.v1";
const SLOT_OFFERS_STAFF_TEXT = `Chcę dostawać od ${SALON_NAME_PLACEHOLDER} SMS-y i e-maile o wolnych terminach w tym salonie. Mogę się wypisać w każdej chwili linkiem z wiadomości.`;

/**
 * `zdjecie.galeria.v1`: zgoda na pokazanie zdjęcia w galerii salonu.
 * Zapis z karty klienta przez personel (pytanie przy konkretnym zdjęciu
 * przyjdzie z autopilotem).
 */
export const PHOTO_GALLERY_STAFF_VERSION = "zdjecie.galeria.v1";
const PHOTO_GALLERY_TEXT = `Zgadzam się, żeby to zdjęcie było pokazane w galerii na stronie ${SALON_NAME_PLACEHOLDER} w MyHelper.`;

/** Oświadczenie personelu pod treścią czytaną klientowi. */
export const STAFF_CONFIRMATION_TEXT = "Klient poprosił o zapis tej zgody i usłyszał jej treść.";

/** Strona po kliknięciu linku wypisania. */
export const UNSUBSCRIBE_PAGE_VERSION = "okienka.wypisanie.v1";

/** Wersja treści, którą personel czyta klientowi przy zapisie z karty, dla każdego celu. */
export const STAFF_CONSENT_VERSION: Readonly<Record<ClientConsentPurpose, string>> = {
  okienka: SLOT_OFFERS_STAFF_VERSION,
  publikacja_zdjecia: PHOTO_GALLERY_STAFF_VERSION,
};

/** Krótka nazwa celu w panelu. */
export const CONSENT_PURPOSE_LABEL: Readonly<Record<ClientConsentPurpose, string>> = {
  okienka: "Wiadomości o wolnych terminach",
  publikacja_zdjecia: "Pokazanie zdjęcia pracy w galerii",
};

function withSalonName(text: string, salonName: string): string {
  const name = salonName.trim() || "salonu";
  return text.split(SALON_NAME_PLACEHOLDER).join(name);
}

/** Treść pola zgody przy rezerwacji z nazwą salonu. */
export function slotOffersBookingText(salonName: string): string {
  return withSalonName(SLOT_OFFERS_BOOKING_TEXT, salonName);
}

/** Treść, którą personel czyta klientowi przy zapisie zgody danego celu. */
export function staffConsentText(purpose: ClientConsentPurpose, salonName: string): string {
  return withSalonName(purpose === "okienka" ? SLOT_OFFERS_STAFF_TEXT : PHOTO_GALLERY_TEXT, salonName);
}

/** Nagłówek i zdanie po wypisaniu. */
export const UNSUBSCRIBED_HEADING = "Wypisano.";
export function unsubscribedText(salonName: string): string {
  return withSalonName(`Nie dostaniesz już wiadomości o wolnych terminach od ${SALON_NAME_PLACEHOLDER}.`, salonName);
}

/** Link nieważny albo nieznany: jeden tekst, bez nazwy salonu i danych klienta. */
export const UNSUBSCRIBE_INVALID_TEXT = "Ten link wypisania nie działa. Sprawdź, czy skopiowano go w całości.";

/** Strona wypisania przed kliknięciem: jedno zdanie i jeden przycisk, bez pytań dodatkowych. */
export function unsubscribePromptText(salonName: string): string {
  return withSalonName(
    `Kliknij przycisk, żeby nie dostawać już wiadomości o wolnych terminach od ${SALON_NAME_PLACEHOLDER} (SMS-ów i e-maili).`,
    salonName
  );
}
export const UNSUBSCRIBE_BUTTON_TEXT = "Wypisz mnie";

/** Potwierdzenie zgody gościa (link z SMS-a potwierdzającego rezerwację, strona „Twoja wizyta”). */
export const CONFIRM_HEADING = "Wiadomości o wolnych terminach";
export function confirmPromptText(salonName: string): string {
  return withSalonName(
    `Potwierdź, że chcesz dostawać od ${SALON_NAME_PLACEHOLDER} SMS-y o wolnych terminach w tym salonie. Możesz się wypisać w każdej chwili linkiem z wiadomości.`,
    salonName
  );
}
export const CONFIRM_BUTTON_TEXT = "Potwierdzam, chcę dostawać wiadomości";
export function confirmedText(salonName: string): string {
  return withSalonName(`Gotowe. Będziesz dostawać wiadomości o wolnych terminach od ${SALON_NAME_PLACEHOLDER}.`, salonName);
}
export const CONFIRM_WITHDRAWN_TEXT = "Ta zgoda została wycofana. Nowej zgody udzielisz przy następnej rezerwacji albo w salonie.";
export const CONFIRM_EXPIRED_TEXT = "Ten link potwierdzenia wygasł. Nowej zgody udzielisz przy następnej rezerwacji albo w salonie.";
export const CONFIRM_INVALID_TEXT = "Ten link potwierdzenia nie działa. Sprawdź, czy skopiowano go w całości.";
/** Strona „Twoja wizyta”: krótki tekst nad przyciskiem. */
export const VISIT_CONFIRM_PROMPT_TEXT =
  "Przy rezerwacji zaznaczono, że chcesz dostawać SMS-y o wolnych terminach w tym salonie. Potwierdź, jeśli to Twój numer i chcesz je dostawać.";
export const VISIT_CONFIRMED_TEXT = "Gotowe. Będziesz dostawać wiadomości o wolnych terminach.";
