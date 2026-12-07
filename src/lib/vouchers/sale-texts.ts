/**
 * Teksty i reguły sprzedaży bonów (PR bony 1b-ii), wspólne dla formularza zamówienia, e-maila,
 * panelu i serwera. Plik bez zależności serwerowych.
 *
 * Źródło treści: ocena prawna 3.2 (strona umowy, odstąpienie, termin ważności, VAT bonu) i warunki
 * Ryana z recenzji PR #736 (pkt 4 i 5). Zmiana zdania prawnego wymaga ponownej recenzji CRCO.
 */
import type { VoucherVatKind } from "./constants";

/**
 * Wyłącznik sprzedaży bonów online dla całej aplikacji. Otwarty w PR bony B2, razem z warunkami
 * z recenzji #740 i #742: PDF z kodem po wpłacie i ponowna wysyłka (B1), wygasanie nieopłaconych
 * zamówień po 72 h, `code_sent` tylko dla bieżącego kodu, teksty prawne i krok runbooka (B2).
 *
 * Otwarta stała nie włącza sprzedaży w żadnym salonie: `voucherSaleState` przy każdym żądaniu
 * wymaga jeszcze modułu bonów włączonego przez właścicielkę (domyślnie wyłączony), danych
 * sprzedawcy z klauzulą informacyjną salonu i potwierdzonego numeru BLIK bonów, którego zapis
 * otwiera dopiero `BLIK_PRIVACY_POLICY_HREF` (wspólna z zadatkami). `false` zamyka sprzedaż
 * wszędzie bez zmiany danych (wyłącznik awaryjny).
 */
export const VOUCHER_ONLINE_SALE_OPEN: boolean = true;

/** Zdanie o stronie umowy na formularzu zamówienia (ocena prawna 3.2, „Kto jest stroną sprzedaży” pkt 2). */
export function voucherSellerSentence(salonName: string): string {
  return `Bon sprzedaje ${salonName}. MyHelper dostarcza salonowi system rezerwacji i nie jest stroną umowy.`;
}

/** Zdanie dla salonu w panelu (ocena prawna 3.2, „VAT bonu” pkt 4). */
export const VOUCHER_FISCAL_SENTENCE =
  "Sprzedaż bonu rejestrujesz na kasie fiskalnej zgodnie z zasadami VAT. Rodzaj bonu podajemy pomocniczo; w razie wątpliwości zapytaj księgową.";

/**
 * Podpowiedź przy realizacji bonu, zależna od rodzaju bonu pod VAT (Ryan, #744, warunek do 2b pkt 1;
 * art. 8a i 8b ustawy o VAT). Bon różnego przeznaczenia: obowiązek podatkowy powstaje przy
 * wykorzystaniu, więc usługę nabija się na kasę teraz. Bon jednego przeznaczenia: VAT był przy
 * sprzedaży, ponowne nabicie oznaczałoby podwójny podatek. Podpowiedź w produkcie, nie tekst prawny.
 */
export const VOUCHER_REDEEM_VAT_HINTS: Readonly<Record<VoucherVatKind, string>> = {
  multi_purpose:
    "Usługę rejestrujesz na kasie fiskalnej teraz, a bon jest formą zapłaty. Rodzaj bonu podajemy pomocniczo; w razie wątpliwości zapytaj księgową.",
  single_purpose:
    "VAT od tego bonu był rozliczony przy sprzedaży. Rodzaj bonu podajemy pomocniczo; w razie wątpliwości zapytaj księgową.",
};

/** Ile dni ma kupująca na odstąpienie od umowy zawartej na odległość (art. 27 ustawy o prawach konsumenta). */
export const VOUCHER_WITHDRAWAL_DAYS = 14;

/** W ilu dniach salon odpowiada na reklamację konsumenta (art. 7a ustawy o prawach konsumenta). */
export const VOUCHER_COMPLAINT_DAYS = 14;

/** Po ilu godzinach wygasa zamówienie bez potwierdzonej wpłaty (ocena prawna 3.2, „Odstąpienie” pkt 3). */
export const VOUCHER_ORDER_EXPIRY_HOURS = 72;

/**
 * Informacje przed zamówieniem (art. 12 ustawy o prawach konsumenta): sposób płatności, kiedy
 * kupująca dostaje bon, termin ważności, odstąpienie i jego skutki, wygaśnięcie nieopłaconego
 * zamówienia, reklamacje i pozasądowe rozwiązywanie sporów (warunek Ryana dla B2). Kto sprzedaje, co i za ile pokazuje formularz obok (dane salonu, bon, cena).
 */
export function voucherPreContractInfo(validityMonths: number): string[] {
  return [
    "Płatność: przelew BLIK na numer telefonu salonu. Numer i tytuł przelewu zobaczysz po złożeniu zamówienia i dostaniesz je e-mailem.",
    "Bon w PDF wyślemy e-mailem, gdy salon potwierdzi wpłatę.",
    `Bon jest ważny ${validityMonths} miesięcy od potwierdzenia wpłaty; dokładną datę zobaczysz na bonie.`,
    `Możesz odstąpić od umowy bez podania przyczyny w ciągu ${VOUCHER_WITHDRAWAL_DAYS} dni od zakupu, jeśli bon nie został wykorzystany. Salon zwraca wtedy pieniądze w ciągu ${VOUCHER_WITHDRAWAL_DAYS} dni tym samym sposobem, a bon traci ważność.`,
    `Zamówienie, którego wpłaty salon nie potwierdzi w ciągu ${VOUCHER_ORDER_EXPIRY_HOURS} godzin, wygasa. Jeśli wpłata już została wysłana, salon ją zwróci w ciągu ${VOUCHER_WITHDRAWAL_DAYS} dni.`,
    `Reklamację bonu (np. bon nie dotarł albo ma błąd) zgłoś salonowi, najlepiej e-mailem na adres salonu z danych sprzedawcy. Salon odpowie w ciągu ${VOUCHER_COMPLAINT_DAYS} dni.`,
    "Jeśli salon nie uwzględni reklamacji, możesz skorzystać z pozasądowych sposobów rozwiązywania sporów, np. zwrócić się do miejskiego albo powiatowego rzecznika konsumentów albo do wojewódzkiego inspektoratu Inspekcji Handlowej.",
    "Adres e-mail wykorzystamy tylko do tego zamówienia. Nie trafi na żadną listę marketingową.",
  ];
}

/**
 * Jak pokazać kupującej wartość bonu. Bon różnego przeznaczenia: tylko kwota brutto jako wartość
 * bonu, bez VAT naliczonego przy sprzedaży (podatek powstaje przy wykorzystaniu, art. 8b ustawy
 * o VAT; Ryan, warunek 1b pkt 4). Bon jednego przeznaczenia: kwota brutto z dopiskiem o VAT.
 * Netto, VAT i brutto zostają w panelu salonu.
 */
export function voucherValueNote(vatKind: VoucherVatKind): string | null {
  return vatKind === "single_purpose" ? "Cena zawiera VAT." : null;
}

// ─── Numer BLIK do bonów ─────────────────────────────────────────────────────

/**
 * Numer BLIK bonów jest osobny od numeru zadatków (`settingsJson.deposits`): potwierdzenie
 * właściciela przy zadatkach mówi o osobach rezerwujących wizytę z zadatkiem, a bon kupuje ktoś
 * inny. Zapis w `settingsJson.vouchers = { blikPhone, blikConsentAt, blikConsentVersion }`
 * (trasa `/api/vouchers/settings`). Zapis numeru otwiera ta sama stała co przy zadatkach
 * (`BLIK_PRIVACY_POLICY_HREF`): numer widzi obca osoba, więc wymaga opublikowanej polityki.
 */
export const VOUCHER_SETTINGS_KEY = "vouchers";

/** Wersja treści potwierdzenia; zmiana zdania albo etykiety = nowa wersja i ponowne potwierdzenie. */
export const VOUCHER_BLIK_CONSENT_VERSION = "2026-12-07";

export const VOUCHER_BLIK_CONSENT_SENTENCES = [
  "Ten numer telefonu będzie pokazywany jako numer do wpłaty za bon podarunkowy.",
  "Zobaczy go każda osoba, która złoży zamówienie bonu w Twoim salonie, także bez konta. MyHelper nie sprawdza, kim jest ta osoba.",
  "Numer pojawi się na ekranie po zamówieniu i w e-mailu z potwierdzeniem zamówienia.",
  "Numer możesz w każdej chwili usunąć w tym miejscu. Od tej chwili nie trafi do nowych zamówień, a sprzedaż bonów online się zatrzyma. Nie usuniemy go z e-maili już wysłanych.",
  "Wpłaty przychodzą bezpośrednio na Twój telefon, poza MyHelper. Wpłatę oznaczasz w aplikacji sam.",
  "Najlepiej podaj numer służbowy, nie prywatny.",
] as const;

export const VOUCHER_BLIK_CONSENT_LABEL =
  "Rozumiem, że ten numer zobaczy każda osoba zamawiająca bon, i chcę przyjmować wpłaty za bony na ten numer.";

export interface VoucherBlikSettings {
  blikPhone: string | null;
  blikConsentAt: string | null;
  blikConsentVersion: string | null;
}

/** Odczyt `settingsJson.vouchers` odporny na brak klucza i obcy kształt. */
export function readVoucherBlik(settingsJson: unknown): VoucherBlikSettings {
  const root = settingsJson && typeof settingsJson === "object" ? (settingsJson as Record<string, unknown>) : {};
  const raw = root[VOUCHER_SETTINGS_KEY];
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
  return {
    blikPhone: str(obj.blikPhone),
    blikConsentAt: str(obj.blikConsentAt),
    blikConsentVersion: str(obj.blikConsentVersion),
  };
}

/** Numer do wpłat albo null: numer bez daty potwierdzenia (czytelnej dla Date.parse) się nie liczy. */
export function usableVoucherBlikPhone(settings: VoucherBlikSettings): string | null {
  if (!settings.blikPhone || !settings.blikConsentAt) return null;
  return Number.isFinite(Date.parse(settings.blikConsentAt)) ? settings.blikPhone : null;
}
