/**
 * Rejestr zgód klienta: zamknięte listy wartości. Te same listy wyznaczają
 * CHECK w bazie (`src/lib/schema.ts`, tabela `client_consents`), schematy
 * żądań i teksty w panelu. Dopisanie wartości = nowa migracja (DROP + ADD
 * odpowiedniego CHECK, `pnpm db:generate`).
 *
 * Plik bez zależności serwerowych: importuje go schemat (drizzle-kit ładuje
 * go bez aliasu "@/") i komponenty przeglądarki.
 */

/**
 * Cele zgody widoczne w karcie klienta (sekcja „Zgody”, wycofanie przez
 * personel, link wypisania).
 * - `okienka`: wiadomości o wolnych terminach w salonie (informacja handlowa,
 *   osobna uprzednia zgoda, kanał SMS albo e-mail);
 * - `publikacja_zdjecia`: pokazanie zdjęcia pracy z wizyty (wizerunek),
 *   bez kanału wysyłki. Cel sprzed zgód na pojedyncze zdjęcie (0025); nic go
 *   nie zapisuje (personel nie może, `STAFF_GRANTABLE_CONSENT_PURPOSES`).
 *
 * Zgody na konkretne zdjęcie wizyty mają osobne cele
 * (`PHOTO_CONSENT_PURPOSES`) i osobną ścieżkę (`src/lib/visit-photos/consents.ts`):
 * ich wycofanie usuwa zdjęcie, więc nie idą przez ogólne wycofanie z karty.
 */
export const CLIENT_CONSENT_PURPOSES = ["okienka", "publikacja_zdjecia"] as const;
export type ClientConsentPurpose = (typeof CLIENT_CONSENT_PURPOSES)[number];

/**
 * Zgody na jedno, wskazane zdjęcie wizyty (autopilot A3, migracja 0038).
 * Wiersz zgody wiąże id zdjęcia i skrót SHA-256 jego bajtów, więc nie
 * obejmuje innego ani podmienionego zdjęcia.
 * - `zdjecie_karta`: zachowanie zdjęcia w karcie w salonie (widzi je tylko personel),
 * - `zdjecie_social`: pokazanie zdjęcia na profilach salonu w mediach społecznościowych,
 * - `zdjecie_galeria`: pokazanie zdjęcia w publicznej galerii prac salonu w MyHelper.
 */
export const PHOTO_CONSENT_PURPOSES = ["zdjecie_karta", "zdjecie_social", "zdjecie_galeria"] as const;
export type PhotoConsentPurpose = (typeof PHOTO_CONSENT_PURPOSES)[number];

/** Czy cel dotyczy jednego zdjęcia wizyty. */
export function isPhotoConsentPurpose(purpose: string): purpose is PhotoConsentPurpose {
  return PHOTO_CONSENT_PURPOSES.some((photoPurpose) => photoPurpose === purpose);
}

/** Wszystkie cele w bazie (CHECK `client_consents_purpose_valid`). */
export const ALL_CONSENT_PURPOSES = [...CLIENT_CONSENT_PURPOSES, ...PHOTO_CONSENT_PURPOSES] as const;

/**
 * Decyzja zapisana w wierszu. `odmowa` tylko dla zgód na zdjęcie: dowód, że
 * klient nie zgodził się na dany zakres (zdjęcie bez żadnej zgody jest usuwane).
 * Wiersz z odmową nigdy nie jest aktywną zgodą.
 */
export const CLIENT_CONSENT_DECISIONS = ["udzielona", "odmowa"] as const;
export type ClientConsentDecision = (typeof CLIENT_CONSENT_DECISIONS)[number];

/**
 * Cele, które personel może zapisać w karcie klienta na jego prośbę. Bez
 * `publikacja_zdjecia`: zgoda na wizerunek dotyczy jednego, wskazanego zdjęcia
 * i klient daje ją sam przy tym zdjęciu; wiersz „na kartę” działałby jak zgoda
 * na każde przyszłe zdjęcie. Podgląd i wycofanie dotyczą wszystkich celów.
 */
export const STAFF_GRANTABLE_CONSENT_PURPOSES = ["okienka"] as const satisfies readonly ClientConsentPurpose[];
export type StaffGrantableConsentPurpose = (typeof STAFF_GRANTABLE_CONSENT_PURPOSES)[number];

/** Czy personel może zapisać zgodę tego celu z karty klienta (zawęża typ celu). */
export function isStaffGrantableConsentPurpose(purpose: ClientConsentPurpose): purpose is StaffGrantableConsentPurpose {
  return STAFF_GRANTABLE_CONSENT_PURPOSES.some((grantable) => grantable === purpose);
}

/** Kanał wysyłki: tylko dla celu `okienka` (dla zdjęcia NULL). */
export const CLIENT_CONSENT_CHANNELS = ["sms", "email"] as const;
export type ClientConsentChannel = (typeof CLIENT_CONSENT_CHANNELS)[number];

/** Cele, które mają kanał wysyłki (CHECK: kanał jest wtedy i tylko wtedy). */
export const CLIENT_CONSENT_PURPOSES_WITH_CHANNEL = ["okienka"] as const satisfies readonly ClientConsentPurpose[];
/** Cel z kanałem wysyłki: wysyłkę sprawdza wyłącznie `isConsentSendableToCard` / `findSendableConsent`. */
export type ChannelConsentPurpose = (typeof CLIENT_CONSENT_PURPOSES_WITH_CHANNEL)[number];
/** Cel bez kanału: jedyne cele, które przyjmuje `isConsentActive`. */
export type ChannellessConsentPurpose = Exclude<ClientConsentPurpose, ChannelConsentPurpose>;

/**
 * Skąd pochodzi zgoda.
 * - `rezerwacja`: pole przy rezerwacji online,
 * - `twoja_wizyta`: strona „Twoja wizyta” (`/w/<token>`),
 * - `personel`: zapis przez personel na prośbę klienta (konto zapisującego wymagane);
 *   dla zgód na zdjęcie personel zapisuje wyłącznie odmowę,
 * - `link_zdjecia`: strona zdjęcia (`/zdjecie#<token>`) z jednorazowym linkiem
 *   wysłanym klientowi; jedyna droga udzielenia zgody na zdjęcie.
 */
export const CLIENT_CONSENT_SOURCES = ["rezerwacja", "twoja_wizyta", "personel", "link_zdjecia"] as const;
export type ClientConsentSource = (typeof CLIENT_CONSENT_SOURCES)[number];

/**
 * Jak zgoda została wycofana.
 * - `link`: link wypisania z wiadomości (bez logowania),
 * - `personel`: personel w karcie klienta (konto wycofującego wymagane),
 * - `usuniecie_klienta`: usunięcie karty klienta (anonimizacja),
 * - `link_zdjecia`: klient na stronie zdjęcia (tylko zgody na zdjęcie).
 */
export const CLIENT_CONSENT_WITHDRAWAL_SOURCES = ["link", "personel", "usuniecie_klienta", "link_zdjecia"] as const;
export type ClientConsentWithdrawalSource = (typeof CLIENT_CONSENT_WITHDRAWAL_SOURCES)[number];

/**
 * Jak zgoda gościa została potwierdzona przez właściciela kontaktu.
 * - `link`: jednorazowy link potwierdzenia z SMS-a wysłanego systemowo na numer
 *   zgody. To jedyna droga: link nigdy nie jest pokazywany personelowi.
 *   Strona „Twoja wizyta” niczego nie potwierdza — jej link z panelu
 *   ma w rękach także personel.
 * Zgoda potwierdzona przy zapisie (personel, konto ze zweryfikowanym e-mailem) nie ma tej wartości.
 */
export const CLIENT_CONSENT_CONFIRMATION_VIAS = ["link"] as const;
export type ClientConsentConfirmationVia = (typeof CLIENT_CONSENT_CONFIRMATION_VIAS)[number];

/**
 * Ile dni od udzielenia niepotwierdzoną zgodę można jeszcze potwierdzić. Ta sama
 * granica stoi w wyzwalaczu `client_consents_guard_update` (migracja 0025).
 */
export const CONSENT_CONFIRMATION_TTL_DAYS = 30;
export const CONSENT_CONFIRMATION_TTL_MS = CONSENT_CONFIRMATION_TTL_DAYS * 24 * 60 * 60_000;

/** Token wypisania: 32 losowe bajty w base64url (43 znaki). */
export const CONSENT_UNSUBSCRIBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Token potwierdzenia: ten sam kształt co token wypisania (32 losowe bajty,
 * base64url). Ten sam kształt ma skrót SHA-256 zapisany w bazie.
 */
export const CONSENT_CONFIRM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Stan zgody w panelu i w logice wysyłki:
 * - `aktywna`: potwierdzona i niewycofana (jedyna, która uprawnia do wysyłki),
 * - `niepotwierdzona`: czeka na potwierdzenie właściciela kontaktu,
 * - `wygasla`: niepotwierdzona dłużej niż `CONSENT_CONFIRMATION_TTL_DAYS`,
 * - `wycofana`.
 */
export type ClientConsentStatus = "aktywna" | "niepotwierdzona" | "wygasla" | "wycofana";

/** Stan wiersza zgody w chwili `now` (czysta funkcja, także w przeglądarce). */
export function clientConsentStatus(
  row: { grantedAt: Date | string; confirmedAt: Date | string | null; withdrawnAt: Date | string | null },
  now: Date = new Date()
): ClientConsentStatus {
  if (row.withdrawnAt) return "wycofana";
  if (row.confirmedAt) return "aktywna";
  const granted = new Date(row.grantedAt).getTime();
  return now.getTime() > granted + CONSENT_CONFIRMATION_TTL_MS ? "wygasla" : "niepotwierdzona";
}

/**
 * Numer wersji treści: `<cel>.<miejsce>.v<N>` (dokument z treściami zgód).
 * Tekst o danym numerze jest niezmienny; zmiana tekstu = nowy numer.
 */
export const CONSENT_CONTENT_VERSION_PATTERN = /^[a-z0-9_-]+\.[a-z0-9_-]+\.v[0-9]+$/;
