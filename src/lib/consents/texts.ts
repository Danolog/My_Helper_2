/**
 * Treści zgód z numerami wersji (dokument „Treści zgód z numerami wersji”,
 * docs/business/spolecznosc-dokumenty/06-tresci-zgod.md). Tekst o danym
 * numerze jest niezmienny: zmiana tekstu = nowy numer tutaj i w dokumencie.
 * Rejestr zapisuje przy zgodzie numer wersji, którą zobaczył klient.
 *
 * Plik bez zależności serwerowych: korzysta z niego strona rezerwacji,
 * karta klienta w panelu i trasy.
 */
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import type { ClientConsentPurpose, PhotoConsentPurpose, StaffGrantableConsentPurpose } from "./constants";

/** Znacznik nazwy salonu w tekstach (`{NAZWA_SALONU}` w dokumencie). */
const SALON_NAME_PLACEHOLDER = "{NAZWA_SALONU}";

/** Pole zgody przy rezerwacji online (bez odnośnika do informacji o danych). */
export const SLOT_OFFERS_BOOKING_VERSION = "okienka.zgoda.v1";
const SLOT_OFFERS_BOOKING_TEXT = `Chcę dostawać od ${SALON_NAME_PLACEHOLDER} SMS-y i e-maile o wolnych terminach w tym salonie. Mogę się wypisać w każdej chwili linkiem z wiadomości.`;

/** Zapis zgody przez personel na prośbę klienta. */
export const SLOT_OFFERS_STAFF_VERSION = "okienka.personel.v1";
const SLOT_OFFERS_STAFF_TEXT = `Chcę dostawać od ${SALON_NAME_PLACEHOLDER} SMS-y i e-maile o wolnych terminach w tym salonie. Mogę się wypisać w każdej chwili linkiem z wiadomości.`;

/** Oświadczenie personelu pod treścią czytaną klientowi. */
export const STAFF_CONFIRMATION_TEXT = "Klient poprosił o zapis tej zgody i usłyszał jej treść.";

/** Strona po kliknięciu linku wypisania. */
export const UNSUBSCRIBE_PAGE_VERSION = "okienka.wypisanie.v1";

/**
 * Wersja treści, którą personel czyta klientowi przy zapisie z karty. Tylko cele
 * zapisywalne przez personel: zgody na zdjęcie tu nie ma, klient daje ją sam
 * przy konkretnym zdjęciu.
 */
export const STAFF_CONSENT_VERSION: Readonly<Record<StaffGrantableConsentPurpose, string>> = {
  okienka: SLOT_OFFERS_STAFF_VERSION,
};

const STAFF_CONSENT_TEXT: Readonly<Record<StaffGrantableConsentPurpose, string>> = {
  okienka: SLOT_OFFERS_STAFF_TEXT,
};

/** Krótka nazwa celu w panelu. */
export const CONSENT_PURPOSE_LABEL: Readonly<Record<ClientConsentPurpose, string>> = {
  okienka: "Wiadomości o wolnych terminach",
  publikacja_zdjecia: "Pokazanie zdjęcia pracy w galerii",
};

/**
 * Zgody na jedno zdjęcie wizyty (strona `/zdjecie#<token>`, autopilot A4). Każdy zakres
 * to osobne pole: klient zaznacza każdy z osobna, nic nie jest zaznaczone z góry, a brak
 * zaznaczenia = odmowa tego zakresu. Zgoda „karta” jest warunkiem „social” i „galerii”
 * (rozstrzygnięcie A4-Z, wariant b). Wspólne zdania o dobrowolności i wycofaniu należą
 * do treści każdej wersji (zmiana zdania = nowe numery wszystkich trzech); strona pokazuje
 * je raz, nad polami, a dowód zgody zapisuje numer pełnej treści pola.
 *
 * Wersja v1 z poprawkami T1–T6 (przegląd treści, recenzja #780): v1 nie była nikomu
 * pokazana, więc numer zostaje. Pełną treść każdego numeru przypina skrót w
 * __tests__/lib/consents-texts.test.ts — zmiana tekstu bez nowego numeru czerwieni CI.
 */
export const PHOTO_CONSENT_VERSION: Readonly<Record<PhotoConsentPurpose, string>> = {
  zdjecie_karta: "zdjecie_karta.link.v1",
  zdjecie_social: "zdjecie_social.link.v1",
  zdjecie_galeria: "zdjecie_galeria.link.v1",
};

const PHOTO_CONSENT_COMMON_TEXT =
  "Nie muszę się zgadzać, a odmowa nic nie zmienia w obsłudze. Zgodę mogę wycofać w każdej chwili: wtedy zdjęcie zostanie od razu usunięte z karty, z galerii i z serwisu MyHelper. Zgodę wycofam linkiem, który dostanę po decyzji, albo mówiąc o tym w salonie. Wycofanie nie zmienia tego, co zostało zrobione wcześniej na podstawie zgody. Po wycofaniu zgody salon usunie też zdjęcie ze swoich profili w mediach społecznościowych. Nie usunie kopii, które ktoś inny zapisał albo udostępnił dalej.";

/** Dopisek pól zależnych od zgody „karta” (T4). */
const REQUIRES_CARD_TEXT = "(wymaga zgody na zachowanie zdjęcia w karcie)";

const PHOTO_CONSENT_SCOPE_TEXT: Readonly<Record<PhotoConsentPurpose, string>> = {
  zdjecie_karta: `Zgadzam się, żeby ${SALON_NAME_PLACEHOLDER} przechowywał to zdjęcie w mojej karcie klienta przez 30 dni od dodania, potem zostanie usunięte automatycznie. Widzi je tylko personel salonu.`,
  zdjecie_social: `Zgadzam się, żeby ${SALON_NAME_PLACEHOLDER} pokazał to zdjęcie na swoich profilach w mediach społecznościowych ${REQUIRES_CARD_TEXT}.`,
  zdjecie_galeria: `Zgadzam się, żeby ${SALON_NAME_PLACEHOLDER} pokazał to zdjęcie w swojej galerii prac w MyHelper, którą może obejrzeć każdy w internecie ${REQUIRES_CARD_TEXT}.`,
};

/** Krótka nazwa zakresu zgody na zdjęcie (panel, strona zdjęcia). */
export const PHOTO_CONSENT_PURPOSE_LABEL: Readonly<Record<PhotoConsentPurpose, string>> = {
  zdjecie_karta: "Zdjęcie w karcie klienta",
  zdjecie_social: "Zdjęcie w mediach społecznościowych salonu",
  zdjecie_galeria: "Zdjęcie w galerii prac salonu",
};

/** Pusta nazwa salonu w treści zgody na zdjęcie (T6): błąd zamiast zgody z błędnym tekstem. */
export class PhotoConsentSalonNameError extends Error {
  constructor() {
    super("photo consent text: empty salon name");
    this.name = "PhotoConsentSalonNameError";
  }
}

/** Brak danych kontaktowych salonu w informacji o przetwarzaniu: błąd zamiast strony bez kontaktu (jak przy pustej nazwie). */
export class PhotoConsentSalonContactError extends Error {
  constructor() {
    super("photo processing info: no salon contact");
    this.name = "PhotoConsentSalonContactError";
  }
}

/** Dane kontaktowe salonu z profilu (pola mogą być puste). */
export type SalonContactFields = {
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly city?: string | null;
};

/**
 * Kontakt z salonem do informacji o przetwarzaniu (art. 13 ust. 1 lit. a RODO): e-mail, telefon,
 * adres, w tej kolejności, tylko podane pola. Miasto dochodzi do adresu, gdy adres go nie zawiera.
 * Pusty wynik → `PhotoConsentSalonContactError` (informacja bez kontaktu nie spełnia art. 13).
 */
export function salonContactLine(contact: SalonContactFields): string {
  const email = contact.email?.trim();
  const phone = contact.phone?.trim();
  const street = contact.address?.trim();
  const city = contact.city?.trim();
  const address =
    street && city && !street.toLowerCase().includes(city.toLowerCase()) ? `${street}, ${city}` : street || city;
  const parts = [email && `e-mail: ${email}`, phone && `tel. ${phone}`, address && `adres: ${address}`].filter(
    (part): part is string => Boolean(part)
  );
  if (parts.length === 0) throw new PhotoConsentSalonContactError();
  return parts.join(", ");
}

/** Nazwa salonu do treści zgody na zdjęcie; pusta → `PhotoConsentSalonNameError` (bez słowa zastępczego). */
function requireSalonName(salonName: string): string {
  const name = salonName.trim();
  if (!name) throw new PhotoConsentSalonNameError();
  return name;
}

/** Pełna treść pola zgody na zdjęcie w danym zakresie (wersja: `PHOTO_CONSENT_VERSION`). */
export function photoConsentText(purpose: PhotoConsentPurpose, salonName: string): string {
  return `${photoConsentScopeText(purpose, salonName)} ${PHOTO_CONSENT_COMMON_TEXT}`;
}

/** Zdanie pola zgody (bez wspólnej części) — strona pokazuje je przy polu. */
export function photoConsentScopeText(purpose: PhotoConsentPurpose, salonName: string): string {
  return PHOTO_CONSENT_SCOPE_TEXT[purpose].split(SALON_NAME_PLACEHOLDER).join(requireSalonName(salonName));
}

/** Wspólna część treści wszystkich trzech pól — strona pokazuje ją raz, nad polami (U1 Ryana). */
export const PHOTO_CONSENT_COMMON = PHOTO_CONSENT_COMMON_TEXT;

/**
 * Droga do salonu bez danych kontaktowych w profilu — tylko przy wycofaniu zgody (art. 7 ust. 3:
 * wycofanie nie może zależeć od profilu salonu). MyHelper przekazuje wiadomość salonowi tak jak
 * żądania dotyczące danych salonu (polityka prywatności, pkt 1b).
 */
export const PHOTO_SALON_CONTACT_VIA_MYHELPER = `przez MyHelper: napisz na ${SUPPORT_CONTACT}, a przekażemy Twoją wiadomość salonowi`;

/** Adres polityki prywatności w informacji o przetwarzaniu; strona zdjęcia pokazuje go jako odnośnik. */
export const PHOTO_PROCESSING_PRIVACY_HREF = "/privacy";

/**
 * Informacja o przetwarzaniu na stronie zdjęcia (art. 13 RODO, W3): administratorem jest salon
 * (z kontaktem z profilu salonu), MyHelper przetwarza na jego zlecenie; odbiorca poza EOG,
 * podstawa przed decyzją, okresy przechowywania, ślad MyHelper (art. 14) i prawa klientki.
 * Akapity w kolejności. Pusta nazwa → `PhotoConsentSalonNameError`, pusty napis kontaktu →
 * `PhotoConsentSalonContactError` (strona decyzji). `null` = salon bez kontaktu w profilu przy
 * wycofaniu zgody: kontakt przez MyHelper (`PHOTO_SALON_CONTACT_VIA_MYHELPER`). Nie jest treścią
 * zgody: zmiana tekstu nie zmienia numerów `PHOTO_CONSENT_VERSION`.
 */
export function photoProcessingInfo(salonName: string, salonContact: string | null): readonly string[] {
  const name = requireSalonName(salonName);
  const contact = salonContact === null ? PHOTO_SALON_CONTACT_VIA_MYHELPER : salonContact.trim();
  if (!contact) throw new PhotoConsentSalonContactError();
  return [
    `Administratorem Twoich danych, w tym zdjęcia, jest ${name}. Kontakt z salonem: ${contact}.`,
    "MyHelper przechowuje zdjęcie i zapisuje Twoją decyzję na zlecenie salonu, na serwerach w Unii Europejskiej (Warszawa). Wiadomość z linkiem wysyłamy przez dostawcę poczty Resend (Plus Five Five, Inc., USA), na podstawie decyzji Komisji (UE) 2023/1795 (EU-U.S. Data Privacy Framework).",
    "Salon zrobił zdjęcie za Twoją wiedzą. Do Twojej decyzji, najdłużej 30 dni od dodania, widzi je tylko personel salonu: salon przechowuje je w tym czasie, żeby zapytać Cię o zgodę (prawnie uzasadniony interes salonu). Dłużej i poza salonem zdjęcie zostaje tylko na podstawie Twoich zgód z tej strony. Bez zgody na zachowanie w karcie zdjęcie jest usuwane od razu po Twojej decyzji. Zdjęcie w karcie jest usuwane automatycznie 30 dni od dodania. Zdjęcie w galerii i w mediach społecznościowych salonu zostaje do czasu, aż wycofasz zgodę.",
    `Dowód Twojej decyzji (jakie zdjęcie, wersja treści zgody, daty, bez samego zdjęcia) przechowujemy 3 lata od końca roku, w którym zgoda została wycofana albo zdjęcie usunięte, a gdy salon wcześniej przestanie korzystać z MyHelper, do usunięcia jego danych. MyHelper przez 365 dni przechowuje też ślad operacji na zdjęciu (kto z personelu i kiedy je dodał, obejrzał, udostępnił albo usunął), bez zdjęcia, a zamiast Twojego adresu e-mail tylko jego skrót. Szczegóły: polityka prywatności MyHelper (${PHOTO_PROCESSING_PRIVACY_HREF}).`,
    "Masz prawo dostępu do danych, ich sprostowania, usunięcia, ograniczenia przetwarzania i przeniesienia, prawo sprzeciwu wobec przechowywania zdjęcia przed Twoją decyzją, prawo wycofania zgody w każdej chwili oraz prawo skargi do Prezesa Urzędu Ochrony Danych Osobowych.",
  ];
}

function withSalonName(text: string, salonName: string): string {
  const name = salonName.trim() || "salonu";
  return text.split(SALON_NAME_PLACEHOLDER).join(name);
}

/** Treść pola zgody przy rezerwacji z nazwą salonu. */
export function slotOffersBookingText(salonName: string): string {
  return withSalonName(SLOT_OFFERS_BOOKING_TEXT, salonName);
}

/** Treść, którą personel czyta klientowi przy zapisie zgody danego celu. */
export function staffConsentText(purpose: StaffGrantableConsentPurpose, salonName: string): string {
  return withSalonName(STAFF_CONSENT_TEXT[purpose], salonName);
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

/** Potwierdzenie zgody gościa (wyłącznie link z SMS-a potwierdzającego rezerwację). */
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
