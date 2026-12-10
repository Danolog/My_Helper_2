/**
 * Feature flags per salon (Faza 2 planu wydania — „chudy UI domyślnie").
 *
 * Rdzeń produktu (kalendarz, rezerwacje, klienci, usługi, pracownicy,
 * zadatki, przypomnienia SMS, galeria, 3 podstawowe raporty)
 * jest ZAWSZE włączony i nie występuje w tym rejestrze. Opinie należały do
 * rdzenia, ale są zamrożone jako moduł `reviews` (wpis niżej).
 *
 * Moduły opcjonalne są domyślnie WYŁĄCZONE — właściciel salonu włącza je
 * w Ustawienia → Moduły. Stan zapisujemy w `salons.settingsJson.modules`
 * (bez migracji SQL; brak wpisu = wartość domyślna modułu).
 *
 * Moduły `hardOff` są ZAMROŻONE: wyłączone globalnie, bez przełącznika w UI,
 * niezależnie od zapisu w ustawieniach salonu. Odmrożenie to osobna decyzja
 * produktowa (plan wejścia na rynek 2026-11, krok B).
 *
 * Ten plik jest JEDYNYM nośnikiem reguły zamrożenia. Egzekutorzy tylko go
 * wołają i nie trzymają własnych list:
 * - `src/proxy.ts` — trasa API modułu zamrożonego (`API_MODULE_PATTERNS`)
 *   dostaje 404 `MODULE_DISABLED`, strona panelu (`ROUTE_MODULE_MAP`)
 *   przekierowanie na `/dashboard`;
 * - `POST /api/appointments/[id]/complete` — punkty lojalnościowe naliczane
 *   tylko, gdy `resolveModules(...).loyalty`;
 * - trasy modułów zamrożonych same pytają `isModuleFrozen()` (druga linia
 *   obrony, gdyby proxy zostało ominięte) — `src/lib/server/frozen-guard.ts`;
 * - promocje — typy z `FROZEN_PROMOTION_TYPES` nie są tworzone, zwracane ani
 *   naliczane (`/api/promotions`, `promo-discount.ts`, `deposit-calculation.ts`);
 * - opinie — trasy publiczne katalogu (`/api/salons/[id]`, profil
 *   pracownika, lista salonów w `catalog.ts`) nie liczą ocen i nie zwracają
 *   opinii, gdy `isModuleFrozen("reviews")`, a dla salonu demo
 *   (`isDemoSalon`, `src/lib/demo-salon.ts`) nigdy (lista salonów pomija
 *   salon demo w całości);
 * - interfejs — `useModuleEnabled()` / `<ModuleGate>` / `moduleForRoute()`;
 *   portal klienta (poza panelem, bez stanu modułów salonu) pyta
 *   `isModuleFrozen()` wprost;
 * - strony publiczne modułu zamrożonego (`PUBLIC_PAGE_MODULE_MAP`, np. lista
 *   salonów) — proxy przekierowuje na stronę główną `/`.
 * Pilnuje tego `__tests__/lib/frozen-modules.test.ts`.
 */

import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";
import { decodedCanonicalPath, literalCanonicalPath } from "@/lib/path-normalize";
import { planAllows, type PlanFeature, type PlanScope } from "@/lib/plan-access";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

export type ModuleKey =
  | "products"
  | "promotions"
  | "loyalty"
  | "waitingList"
  | "newsletters"
  | "invoices"
  | "reportsAdvanced"
  | "voiceAi"
  | "videoGen"
  | "fiscal"
  | "socialPosts"
  | "clientMarketing"
  | "aiNotifications"
  | "pushNotifications"
  | "complexPromotions"
  | "imageGen"
  | "reviews"
  | "salonCatalog"
  | "favoriteSalons"
  | "giftVouchers";

export interface ModuleDef {
  key: ModuleKey;
  /** Nazwa pokazywana w Ustawienia → Moduły. */
  label: string;
  description: string;
  /** Stan gdy salon nie ma wpisu w settingsJson.modules. */
  defaultEnabled: boolean;
  /**
   * Zamrożony: wyłączony globalnie — bez przełącznika w UI, resolver zawsze
   * zwraca false, a proxy blokuje jego trasy API i strony panelu.
   */
  hardOff?: boolean;
}

export const MODULES: readonly ModuleDef[] = [
  {
    key: "products",
    label: "Magazyn",
    description: "Stany magazynowe produktów, zużycie materiałów i alerty niskiego stanu.",
    defaultEnabled: false,
  },
  {
    key: "promotions",
    label: "Rabaty i kody rabatowe",
    description: "Rabat procentowy lub kwotowy oraz kody rabatowe.",
    defaultEnabled: false,
  },
  {
    key: "loyalty",
    label: "Program lojalnościowy",
    description: "Punkty za wizyty i nagrody dla stałych klientów.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "waitingList",
    label: "Lista oczekujących",
    description: "Zapisy na zajęte terminy i powiadomienia o zwolnionych slotach.",
    defaultEnabled: false,
  },
  {
    // Zdjęcie `hardOff` dopiero po spełnieniu obu warunków: zamknięte #215
    // oraz zapis zgody marketingowej przechowuje jej pochodzenie (źródło,
    // osoba zapisująca, wersja treści) i ma najwyżej jedną aktywną zgodę na kanał.
    key: "newsletters",
    label: "Newslettery",
    description: "Wysyłka wiadomości marketingowych do bazy klientów.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "invoices",
    label: "Faktury",
    description: "Wystawianie i wysyłka faktur za wizyty.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "reportsAdvanced",
    label: "Raporty zaawansowane",
    description:
      "Pełny zestaw raportów (obłożenie, wynagrodzenia, anulacje, materiały, porównania okresów). " +
      "Raporty podstawowe — przychód, popularność usług i pracowników — są zawsze dostępne.",
    defaultEnabled: false,
  },
  {
    // Bony podarunkowe salonu (PR bony 1a: oferta bonów w Ustawienia → Bony; sprzedaż w 1b,
    // wykorzystanie w 2). Niezależny od zadatków (`isBlikDepositFlow` bez zmian). Włączenie
    // wymaga kompletu danych sprzedawcy: nazwa salonu, pełna nazwa firmy, adres, NIP, e-mail
    // (`missingVoucherSellerFields`, PUT /api/salons/[id]/modules → 400 z listą braków).
    key: "giftVouchers",
    label: "Bony podarunkowe",
    description:
      "Bony na kwotę albo na usługę, sprzedawane przez salon. Wymaga nazwy salonu, pełnej nazwy firmy, adresu, NIP i e-maila.",
    defaultEnabled: false,
  },
  // --- wyłączone globalnie (na później) ---
  {
    key: "voiceAi",
    label: "Asystent głosowy",
    description: "Przyjmowanie rezerwacji telefonicznych przez AI.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "videoGen",
    label: "Generowanie wideo (AI)",
    description: "Generowanie materiałów wideo z AI.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "fiscal",
    label: "Fiskalizacja",
    description: "Integracja z drukarkami fiskalnymi.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "socialPosts",
    label: "Publikacja postów social",
    description: "Planowanie i publikacja postów w mediach społecznościowych.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "clientMarketing",
    label: "Życzenia urodzinowe i „Tęsknimy”",
    description:
      "Wiadomości urodzinowe i przypomnienia dla klientów, którzy dawno nie byli w salonie.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    key: "aiNotifications",
    label: "Powiadomienia pisane przez AI",
    description: "Personalizacja treści powiadomień przez AI.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    // Moduł push salonu. Wyłączony chowa przełącznik „Powiadomienia Push”
    // i panel subskrypcji w interfejsie, a każda wysyłka z salonId odpada
    // w `sendPushNotification` (bramka `pushSalonBlock`, która pomija też
    // salon tylko do odczytu); crony przypomnień push pomijają takie salony
    // przed wyborem wizyt. Trasy /api/push/* i crony push w
    // `API_MODULE_PATTERNS` proxy blokuje tylko przy zamrożeniu (`hardOff`).
    // `hardOff` zdjęty 07.12 decyzją właściciela: przypomnienia push do
    // przetestowania przed udostępnieniem aplikacji. Treść powiadomienia listy
    // oczekujących jest gotowa (#221, `buildWaitingListPush`). Domyślnie
    // wyłączony — salon włącza moduł sam w Ustawienia → Moduły.
    key: "pushNotifications",
    label: "Powiadomienia push",
    description: "Przypomnienia push o wizytach dla klientów z kontem.",
    defaultEnabled: false,
  },
  {
    // Promocje złożone w module „promotions”: happy hours, pakiety usług,
    // 2+1 i pierwsza wizyta. Moduł promocji zostaje przełączalny (proste
    // rabaty i kody), więc zamrożenie żyje tu: trasy sprawdzające i rezerwacja
    // pakietu (`API_MODULE_PATTERNS`) oraz typy (`FROZEN_PROMOTION_TYPES`).
    key: "complexPromotions",
    label: "Promocje złożone",
    description: "Happy hours, pakiety usług, 2+1 i rabat na pierwszą wizytę.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    // Generowanie obrazów modelem: baner promocji, grafika do posta,
    // ilustracja usługi. Poprawianie zdjęć galerii (`/api/ai/image/enhance`,
    // biblioteka sharp, bez modelu i kosztu) NIE należy do modułu.
    key: "imageGen",
    label: "Generowanie grafik (AI)",
    description: "Banery promocji, grafiki do postów i ilustracje usług generowane przez AI.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    // Opinie klientów: wystawienie opinii w portalu, moderacja (akceptacja,
    // odrzucenie) i odpowiedź salonu w panelu, odpowiedź i alerty opinii
    // pisane przez AI, oceny i opinie na publicznym profilu salonu
    // i pracownika. Wiersze w bazie zostają.
    // Zdjęcie `hardOff` dopiero po spełnieniu wszystkich trzech warunków:
    // 1. zaakceptowana opinia nie znika, usunięcie kartoteki klienta odłącza
    //    autora od opinii, a podpis autora jest zapisany w samej opinii;
    // 2. na profilu salonu jest informacja, że opinie akceptuje salon;
    // 3. jest odpowiedź na otwartą sprawę prawną dotyczącą opinii.
    // Przed zdjęciem sprawdź też, że KAŻDY publiczny odczyt opinii (dziś:
    // `/api/salons/[id]`, profil pracownika, `catalog.ts`; nowy odczyt też)
    // pomija salon demo przez `isDemoSalon`: opinie demo są zmyślone, a ich
    // publikacja to zakazana praktyka rynkowa. Pilnują tego testy tych tras.
    key: "reviews",
    label: "Opinie",
    description: "Opinie klientów o wizytach, moderacja i odpowiedzi salonu.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    // Publiczny katalog salonów: lista `/salons`, strona `/dla-klientow`
    // (zapowiedź katalogu z podglądem salonów) i `GET /api/salons`.
    // Strona salonu `/salons/[id]` z podstronami i rezerwacja gościa
    // (`/api/available-slots`, `/api/salons/[id]`) NIE należą do modułu —
    // klient wchodzi na nie z linku od salonu.
    // Strona główna `/` jest stroną sprzedażową dla właścicieli salonów.
    key: "salonCatalog",
    label: "Katalog salonów",
    description: "Publiczna lista salonów do przeglądania przez klientów.",
    defaultEnabled: false,
    hardOff: true,
  },
  {
    // Ulubione salony klienta: strona `/favorites`, przycisk na stronie
    // salonu i `/api/favorites/*`. Bez katalogu nie ma skąd dodawać salonów.
    // Wiersze w bazie zostają.
    key: "favoriteSalons",
    label: "Ulubione salony",
    description: "Lista ulubionych salonów klienta.",
    defaultEnabled: false,
    hardOff: true,
  },
] as const;

/** Moduły z przełącznikiem w Ustawienia → Moduły. */
export const TOGGLEABLE_MODULES: readonly ModuleDef[] = MODULES.filter((m) => !m.hardOff);

/**
 * Czy moduł jest zamrożony (`hardOff`) — wyłączony globalnie, bez przełącznika.
 * Czyta flagę z `MODULES` przy każdym wywołaniu (bez kopii policzonej przy
 * starcie): jedna zmiana w rejestrze zmienia odpowiedź wszystkich
 * egzekutorów naraz — proxy, bramek w trasach, typów promocji
 * (`isPromotionTypeFrozen`). Pilnuje `frozen-promotions-unfreeze.test.ts`.
 */
export function isModuleFrozen(key: ModuleKey): boolean {
  return MODULES.some((m) => m.key === key && m.hardOff === true);
}

/**
 * Czy zadatek w portalu rezerwacji jest płatny BLIK-iem na telefon salonu
 * zamiast płatności online. Jedyne miejsce przełączenia ścieżki zadatku;
 * na razie zwraca false (płatność online). Hook rezerwacji portalu czyta
 * wyłącznie tę funkcję. Płatność online to karta przez Stripe: warunek jej
 * włączenia (zmiana umowy powierzenia) opisuje `isDepositEnabled()`.
 */
export function isBlikDepositFlow(): boolean {
  return false;
}

/**
 * Czy salon może w ogóle wymagać zadatku (od usługi albo od klienta).
 * Na razie zwraca false — zadatek jest wyłączony w całej aplikacji:
 * - zapis ustawień: `PUT /api/services/[id]` z `depositRequired: true` oraz
 *   `POST /api/clients` i `PUT /api/clients/[id]` z `requireDeposit: true`
 *   odpowiadają 409 `DEPOSITS_DISABLED` i niczego nie zapisują; wartość
 *   false przechodzi, żeby dało się zadatek wyłączyć;
 * - kwota zadatku na wizycie: `PUT /api/appointments/[id]` z `depositAmount`
 *   większym od 0 odpowiada 409 `DEPOSITS_DISABLED` i niczego nie zapisuje;
 *   null i zero przechodzą, żeby dało się wyczyścić stare wiersze;
 * - odczyt: `calculateExpectedDeposit` zwraca „brak zadatku” także dla
 *   wierszy zapisanych wcześniej z flagą, więc żadna trasa rezerwacji nie
 *   prowadzi do płatności, a `POST /api/deposits/create-session` odpowiada
 *   400 `DEPOSIT_NOT_APPLICABLE` (portal przechodzi wtedy do zwykłej
 *   rezerwacji; 409 portal pokazuje jako zajęty termin), zanim cokolwiek
 *   trafi do dostawcy płatności;
 * - interfejs: karta ustawień zadatku klienta się nie renderuje, edycja
 *   klienta nie wysyła pól zadatku (`clientDepositPatch` w
 *   `src/lib/deposit-ui.ts`), a hook rezerwacji portalu nie liczy zadatku
 *   i nie pyta o ustawienia zadatku klienta.
 *
 * Płatność zadatku kartą (Stripe, `POST /api/deposits/create-session`):
 * przed włączeniem trzeba zmienić umowę powierzenia (DPA) — Stripe staje się
 * wtedy podmiotem przetwarzającym dane klientów salonu (dalszym podmiotem
 * przetwarzającym w DPA i na liście podprocesorów).
 *
 * Odblokowanie dopiero po zatwierdzeniu ścieżki zadatku: płatność BLIK na
 * telefon salonu (`isBlikDepositFlow()`), opublikowana polityka prywatności
 * dla numeru BLIK (`BLIK_PRIVACY_POLICY_HREF` w `src/lib/blik-consent.ts`)
 * i regulamin opisujący dokładnie tę ścieżkę. Wtedy zmiana na true w tym
 * jednym miejscu, razem z testem `__tests__/lib/deposits-disabled.test.ts`.
 */
export function isDepositEnabled(): boolean {
  return false;
}

/** Kod błędu i komunikat, gdy zadatek jest wyłączony (`isDepositEnabled()`). */
export const DEPOSITS_DISABLED_CODE = "DEPOSITS_DISABLED";
export const DEPOSITS_DISABLED_MESSAGE =
  "Zadatki są obecnie wyłączone. Wizyty rezerwuje się bez zadatku.";

/**
 * Czy salon może kupić plan. Zakup planu jest zamknięty do uruchomienia
 * płatności: dopóki funkcja zwraca false, cennik i panel subskrypcji nie
 * pokazują przycisku zakupu i mówią wprost, że zakupu jeszcze nie ma.
 *
 * Tę samą funkcję czyta trasa zakupu `POST /api/subscriptions/checkout`:
 * przy zamkniętym zakupie odpowiada 409 `PURCHASE_CLOSED` (po sesji,
 * salonie i walidacji body, przed odczytem planu, wywołaniem Stripe
 * i zapisem). Zamknięcie nie zależy więc od tego, czy na hostingu jest klucz
 * Stripe. Strażnik `__tests__/lint/subscription-purchase-open-guard.test.ts`
 * pilnuje, że każda trasa subskrypcji korzystająca ze Stripe woła tę funkcję
 * albo jest na jawnej liście wyjątków z uzasadnieniem.
 *
 * Zakup jest otwarty tylko wtedy, gdy włączony jest przełącznik
 * `PLAN_PURCHASE_SWITCH` i opublikowane są płatne wersje dokumentów
 * (`PAID_TERMS_PUBLISHED` w `src/lib/legal/documents.ts`): bez regulaminu
 * z ceną i warunkami płatności salon nie ma czego zaakceptować przy zakupie.
 */
export function isPlanPurchaseOpen(): boolean {
  return planPurchaseOpenFor(PLAN_PURCHASE_SWITCH, PAID_TERMS_PUBLISHED);
}

/**
 * Zakup w panelu jest we wszystkich stanach: okres próbny (TrialNotice), brak
 * subskrypcji (NoSubscription) i anulowana (PlanActions) — wspólny blok
 * PanelPurchase. Panel nie prowadzi na /pricing (pętla: /pricing odsyła
 * zalogowanego salonu do panelu); pilnuje tego
 * `__tests__/lint/dashboard-no-pricing-link-guard.test.ts`.
 *
 * Przełącznik zakupu planu. Włącza go PR otwierający zakup, razem z
 * `PAID_TERMS_PUBLISHED`: obie wartości muszą być równe, inaczej pada
 * `__tests__/lib/plan-purchase-paid-terms.test.ts`.
 */
export const PLAN_PURCHASE_SWITCH: boolean = true;

/** Reguła otwarcia zakupu: przełącznik i opublikowane płatne wersje dokumentów naraz. */
export function planPurchaseOpenFor(purchaseSwitch: boolean, paidTermsPublished: boolean): boolean {
  return purchaseSwitch && paidTermsPublished;
}

/**
 * Kod błędu i komunikat trasy zakupu planu, gdy zakup jest zamknięty
 * (`isPlanPurchaseOpen()`). Komunikat mówi, że nic nie zostało pobrane, i
 * podaje adres wsparcia; nie obiecuje terminu ani ceny.
 */
export const PURCHASE_CLOSED_CODE = "PURCHASE_CLOSED";
export const PURCHASE_CLOSED_MESSAGE =
  `Zakup planu nie jest jeszcze dostępny. Nic nie zostało pobrane, a plan się nie zmienił. W sprawie planu napisz na ${SUPPORT_CONTACT}.`;

/**
 * Zdanie przy cenach planów, gdy zakup planu jest zamknięty
 * (`isPlanPurchaseOpen()`): cennik `/pricing` (PricingPlans), sekcja cennika
 * strony głównej (DlaSalonowPricing) i rejestracja (StepAccountDetails) mówią to samo — w pilotażu nie
 * pobieramy opłat (regulamin pkt 12.2).
 */
export const PURCHASE_CLOSED_NO_CHARGE_TEXT =
  "Zakup planu nie jest jeszcze dostępny. Nie pobieramy żadnych opłat.";

/**
 * Zdanie pod cenami na cenniku `/pricing` (PricingPlans), gdy zakup planu jest
 * otwarty (`isPlanPurchaseOpen()`), w miejscu `PURCHASE_CLOSED_NO_CHARGE_TEXT`.
 */
export const PLAN_BILLING_OPEN_TEXT = "Płatność kartą co miesiąc.";

/** Wartość `AI_IN_PLAN`, przy której funkcje AI są w cenie planu. */
export const AI_IN_PLAN_OPEN_VALUE = "on";

/**
 * Wyłącznik AI całej aplikacji. Otwarte: salon z pełnym dostępem wg
 * `resolveSalonAccess` (okres próbny, opłacona subskrypcja, okres łaski po
 * nieudanej płatności, do końca okresu po anulowaniu) dostaje AI według
 * poziomu swojego planu (`PLAN_AI_LIMITS` w `src/lib/ai/plan-ai-limits.ts`:
 * Basic — tanie funkcje z limitem wywołań, Pro — pełne AI z budżetem).
 * Zamknięte: żaden plan nie ma AI, także Pro.
 * Otwarte wyłącznie przy `AI_IN_PLAN` równym dokładnie "on";
 * brak, pusta albo inna wartość (także "On", " on", "true") = zamknięte. Zamknięcie jest
 * stanem domyślnym, więc pomyłka w zmiennej nie otwiera AI.
 *
 * Czytana przy każdym wywołaniu, bez kopii z chwili startu: zmiana zmiennej
 * na usłudze (nowa rewizja z tego samego obrazu) wyłącza AI bez wdrożenia
 * kodu. To jest wyłącznik awaryjny AI — sufit dzienny nim nie jest
 * (`AI_GLOBAL_DAILY_REQUEST_LIMIT=0` nie przechodzi walidacji i wraca wartość
 * domyślna).
 *
 * Procedura: docs/runbook-ai-in-plan.md.
 *
 * Tylko serwer: w przeglądarce zmiennej nie ma i wynik byłby zawsze false.
 * Interfejs czyta `aiAvailable` z `GET /api/subscriptions/current`.
 * Decyzję o dostępie salonu (poziom AI) liczy `aiAccessFor` w `src/lib/subscription.ts`.
 */
export function isAIInPlanOpen(): boolean {
  return process.env.AI_IN_PLAN === AI_IN_PLAN_OPEN_VALUE;
}

/** Wartość `ONBOARDING_WIZARD`, przy której kreator zakładania salonu działa. */
export const ONBOARDING_WIZARD_ON_VALUE = "on";

/**
 * Flaga kreatora 4.0 (`/dashboard/start`, przekierowanie z „Dziś”, przejście
 * do kreatora po założeniu salonu). Konstrukcja jak `isAIInPlanOpen`:
 * włączona wyłącznie przy `ONBOARDING_WIZARD` równym dokładnie "on"; brak,
 * pusta albo inna wartość = wyłączona, czyli zachowanie produkcji sprzed
 * kreatora. Czytana przy każdym wywołaniu — zmiana zmiennej na usłudze
 * (vars + wdrożenie, kolejność jak w docs/runbook-ai-in-plan.md) bez zmiany kodu.
 *
 * Tylko serwer: interfejs dostaje wynik z layoutu panelu (komponent
 * serwerowy), nie czyta zmiennej sam. Decyzję o przekierowaniu liczy
 * `shouldOpenWizard` (`src/lib/onboarding/wizard-gate.ts`).
 */
export function isOnboardingWizardOn(): boolean {
  return process.env.ONBOARDING_WIZARD === ONBOARDING_WIZARD_ON_VALUE;
}

/** Wartość `VISIT_PHOTOS_ENABLED`, przy której zapis zdjęć wizyt i ich podgląd działają. */
export const VISIT_PHOTOS_ON_VALUE = "on";

/**
 * Flaga zdjęć wizyt (autopilot A2b): zapis zdjęcia pracy do prywatnego
 * zasobnika (`src/lib/visit-photos/repository.ts`) i podgląd przez
 * `GET /api/visit-photos/[id]`. Konstrukcja jak `isOnboardingWizardOn`:
 * włączona wyłącznie przy wartości dokładnie "on"; brak, pusta albo inna
 * wartość = wyłączona (zapis odrzucony, trasa zdjęcia 404).
 *
 * Usuwanie zdjęć (karta klientki, decyzja salonu, retencja w cronie) działa
 * NIEZALEŻNIE od flagi: wyłączenie funkcji nie może zostawić wizerunku.
 *
 * Włączenie dopiero po liście kontrolnej z docs/runbook-zdjecia-wizyt.md
 * (dokumenty prawne, podstawa zrobienia zdjęcia, zgody z A3).
 */
export function isVisitPhotosEnabled(): boolean {
  return process.env.VISIT_PHOTOS_ENABLED === VISIT_PHOTOS_ON_VALUE;
}

/** Wartość `OWNER_MARKETING_CONSENT`, przy której pole zgody marketingowej właściciela jest widoczne. */
export const OWNER_MARKETING_CONSENT_ON_VALUE = "on";

/**
 * Flaga pola zgody właściciela salonu na e-maile marketingowe MyHelper na
 * ekranie zakładania salonu (spec kreatora, 7.2). Konstrukcja jak
 * `isOnboardingWizardOn`: włączona wyłącznie przy wartości dokładnie "on".
 * Wyłączona = pole ukryte, a `POST /api/register-subscription` ignoruje
 * `marketingConsent` z żądania (nic nie zapisuje). Włączenie po akceptacji
 * treści zgody przez właściciela produktu i po migracji 0026.
 *
 * Tylko serwer: ekran dostaje wynik w propsach z komponentu serwerowego.
 */
export function isOwnerMarketingConsentOn(): boolean {
  return process.env.OWNER_MARKETING_CONSENT === OWNER_MARKETING_CONSENT_ON_VALUE;
}

/** Wartość `FREE_TOOLS`, przy której darmowe narzędzia bez konta są dostępne. */
export const FREE_TOOLS_ON_VALUE = "on";

/**
 * Flaga darmowych narzędzi bez konta (`/narzedzia/kalkulator-pustych-terminow`,
 * `/narzedzia/generator-cennika`). Konstrukcja jak `isAIInPlanOpen`: włączona
 * wyłącznie przy `FREE_TOOLS` równym dokładnie "on"; brak, pusta albo inna
 * wartość = wyłączona, a strony odpowiadają 404. Publiczne uruchomienie czeka
 * na rozdział o narzędziach w regulaminie i polityce prywatności, więc
 * domyślnie są wyłączone i nie ma do nich linków z menu ani z mapy strony.
 * Czytana przy każdym wywołaniu (strony są `force-dynamic`) — zmiana zmiennej
 * na usłudze bez zmiany kodu.
 *
 * Tylko serwer: narzędzia liczą wszystko w przeglądarce, ale o tym, czy strona
 * w ogóle istnieje, decyduje komponent serwerowy strony.
 */
export function isFreeToolsOn(): boolean {
  return process.env.FREE_TOOLS === FREE_TOOLS_ON_VALUE;
}

/** Wartość `FREE_TOOL_AI`, przy której narzędzie z AI bez konta jest dostępne. */
export const FREE_TOOL_AI_ON_VALUE = "on";

/**
 * Flaga narzędzia z AI bez konta (opis profilu), osobna od `FREE_TOOLS`: dwa
 * narzędzia przeglądarkowe mogą działać, a AI zostaje wyłączone. Włączona
 * wyłącznie przy `FREE_TOOL_AI` równym dokładnie "on"; brak, pusta albo inna
 * wartość = wyłączona (strona i trasa odpowiadają 404). Model bez salonu
 * kosztuje bez przychodu, więc domyślnie wyłączona; limity wywołań w
 * `src/lib/free-tools/ai-limit.ts`. Czytana przy każdym wywołaniu — zmiana
 * zmiennej na usłudze bez zmiany kodu. Tylko serwer.
 */
export function isFreeToolAIOn(): boolean {
  return process.env.FREE_TOOL_AI === FREE_TOOL_AI_ON_VALUE;
}

/** Wartość `SLOT_ANNOUNCEMENTS`, przy której okienka są widoczne. */
export const SLOT_ANNOUNCEMENTS_ON_VALUE = "on";

/**
 * Flaga okienek: ekran „Ogłoś okienko” w panelu (`/dashboard/okienka`,
 * grafika wolnego terminu do relacji) i pasek „Wolne dziś i jutro” na stronie
 * salonu i rezerwacji. Konstrukcja jak `isFreeToolsOn`: włączona wyłącznie
 * przy `SLOT_ANNOUNCEMENTS` równym dokładnie "on"; brak, pusta albo inna
 * wartość = wyłączona — przycisk i pasek niewidoczne, a trasy okienek
 * (`/api/slot-announcements`, `/api/salons/[id]/free-slots`) odpowiadają 404.
 * Czytana przy każdym wywołaniu — zmiana zmiennej na usłudze bez zmiany kodu.
 *
 * Tylko serwer: pasek w przeglądarce dowiaduje się o fladze z odpowiedzi
 * trasy (404 = brak paska), panel — z komponentu serwerowego strony.
 */
export function isSlotAnnouncementsOn(): boolean {
  return process.env.SLOT_ANNOUNCEMENTS === SLOT_ANNOUNCEMENTS_ON_VALUE;
}

/** Wartość `SLOT_NOTIFICATIONS`, przy której salon może powiadomić klientki o okienku. */
export const SLOT_NOTIFICATIONS_ON_VALUE = "on";

/**
 * Flaga powiadomień o okienkach: przycisk „Powiadom klientki” na ekranie
 * „Ogłoś okienko” i trasa `POST /api/slot-announcements/notify` (e-mail do
 * klientek ze zgodą „okienka”). Osobna od `SLOT_ANNOUNCEMENTS`, bo grafika
 * i pasek niczego nie wysyłają, a wysyłka marketingowa ma własne warunki
 * (zgoda, limit częstotliwości, ślad wysyłek) i własną decyzję o włączeniu.
 * Działa tylko razem z `SLOT_ANNOUNCEMENTS`: bez ekranu okienek nie ma skąd
 * wysłać. Konstrukcja jak `isFreeToolsOn`: wyłącznie dokładnie "on".
 */
export function isSlotNotificationsOn(): boolean {
  return isSlotAnnouncementsOn() && process.env.SLOT_NOTIFICATIONS === SLOT_NOTIFICATIONS_ON_VALUE;
}

/** Wartość `CONSENT_REGISTRY`, przy której rejestr zgód klienta jest widoczny. */
export const CONSENT_REGISTRY_ON_VALUE = "on";

/**
 * Flaga rejestru zgód klienta: pole „wiadomości o wolnych terminach” na
 * stronie rezerwacji (zapis zgody przy `POST /api/appointments`) i sekcja
 * „Zgody” w karcie klienta (`/api/clients/[id]/consent-registry`).
 * Konstrukcja jak `isSlotAnnouncementsOn`: włączona wyłącznie przy
 * `CONSENT_REGISTRY` równym dokładnie "on"; brak, pusta albo inna wartość =
 * wyłączona — pole i sekcja niewidoczne, trasy karty odpowiadają 404,
 * a rezerwacja ignoruje pole zgody. Migracja tabeli wchodzi niezależnie od flagi.
 *
 * Wypisanie linkiem (`/wypisz#<token>`) działa także przy wyłączonej fladze:
 * zgody zapisane wcześniej muszą dać się wycofać zawsze.
 * Czytana przy każdym wywołaniu — zmiana zmiennej na usłudze bez zmiany kodu.
 */
export function isConsentRegistryOn(): boolean {
  return process.env.CONSENT_REGISTRY === CONSENT_REGISTRY_ON_VALUE;
}

/**
 * Informacja w Ustawienia → Moduły o funkcjach, których salon mógł używać
 * przed zamrożeniem, i o tym, co dzieje się z jego danymi. Żeby ją zdjąć,
 * wystarczy ustawić `null` — strona jej wtedy nie pokazuje.
 */
export const FROZEN_MODULES_NOTICE: string | null =
  "Faktury i program lojalnościowy są obecnie niedostępne. Wystawione faktury i punkty klientów pozostają zapisane na koncie salonu.";

/**
 * Typy promocji należące do modułu `complexPromotions` — zamrożone, dopóki
 * moduł ma `hardOff`. Promocja takiego typu nie istnieje dla panelu ani dla
 * modelu AI: nie może powstać (`POST`/`PUT /api/promotions` → 400), nie jest
 * zwracana (`GET`), kod rabatowy nie może się z nią powiązać
 * (`/api/promo-codes` → 404), nie trafia do rekomendacji AI i nie daje
 * rabatu — ani w zadatku liczonym przez serwer, ani przez kod rabatowy.
 * Wiersze w bazie zostają.
 *
 * PROCEDURA ODMROŻENIA (przegląd z recenzji N3, B2.1):
 * 1. Zanim zdejmiesz `hardOff` z `complexPromotions`: promocje tych typów,
 *    które były aktywne przed zamrożeniem, wrócą do życia ze swoimi starymi
 *    datami i warunkami (`is_active`, `start_date`, `end_date` się nie
 *    zmieniły) — naliczą rabat w portalu, zadatku i przez powiązane kody.
 *    Trzeba je najpierw wyłączyć (`is_active = false`) albo przejrzeć
 *    z każdym salonem.
 * 2. To zmiana danych na produkcji — wymaga zgody właściciela produktu, przed wdrożeniem.
 * 3. Dopiero potem zdjęcie `hardOff` w jednym miejscu (ten plik). Typy,
 *    trasy `check-*`, `book-package` i zadatek odmrażają się razem — pilnuje
 *    `__tests__/lib/frozen-promotions-unfreeze.test.ts`.
 * 4. Zdjęcie jednego typu z tej listy NIE odmraża go w całości: trasy
 *    `check-*` i `book-package` są bramkowane całym modułem
 *    (`API_MODULE_PATTERNS`, `frozenModuleResponse`). Odmrożenie pojedynczego
 *    typu to osobna zmiana tych bramek — z tym samym krokiem 1 i 2.
 */
export const FROZEN_PROMOTION_TYPES = ["happy_hours", "package", "buy2get1", "first_visit"] as const;

/**
 * Czy typ promocji jest zamrożony: należy do `FROZEN_PROMOTION_TYPES`
 * I moduł `complexPromotions` jest zamrożony. Jeden nośnik reguły — zdjęcie
 * `hardOff` z modułu odmraża typy bez drugiej zmiany.
 */
export function isPromotionTypeFrozen(type: unknown): boolean {
  return (
    isModuleFrozen("complexPromotions") &&
    typeof type === "string" &&
    (FROZEN_PROMOTION_TYPES as readonly string[]).includes(type)
  );
}

/** Kod błędu i komunikat dla zamrożonej funkcji (odpowiedź proxy i bramka strony). */
export const MODULE_DISABLED_CODE = "MODULE_DISABLED";
export const MODULE_DISABLED_MESSAGE = "Ta funkcja jest obecnie niedostępna.";

export type ModulesState = Record<ModuleKey, boolean>;

/**
 * Wylicz stan modułów salonu z `salons.settingsJson`.
 *
 * Nieznane klucze w zapisie są ignorowane; moduły hardOff są zawsze false
 * niezależnie od zapisu (globalna blokada produktowa).
 */
export function resolveModules(settingsJson: unknown): ModulesState {
  const saved =
    settingsJson &&
    typeof settingsJson === "object" &&
    "modules" in (settingsJson as Record<string, unknown>) &&
    typeof (settingsJson as Record<string, unknown>).modules === "object"
      ? ((settingsJson as Record<string, unknown>).modules as Record<string, unknown>)
      : {};

  const state = {} as ModulesState;
  for (const mod of MODULES) {
    if (mod.hardOff) {
      state[mod.key] = false;
      continue;
    }
    const savedValue = saved?.[mod.key];
    state[mod.key] = typeof savedValue === "boolean" ? savedValue : mod.defaultEnabled;
  }
  return state;
}

/** Domyślny stan (nowy salon / brak wpisu) — chudy interfejs. */
export const DEFAULT_MODULES: ModulesState = resolveModules(null);

/**
 * Mapa ścieżek dashboardu na moduły — jedno źródło prawdy dla nawigacji
 * (sidebar, bottom nav, command palette) i bramek stron.
 * Ścieżka nienotowana tutaj = rdzeń, zawsze widoczna.
 */
export const ROUTE_MODULE_MAP: ReadonlyArray<{ prefix: string; module: ModuleKey }> = [
  { prefix: "/dashboard/products", module: "products" },
  { prefix: "/dashboard/promotions", module: "promotions" },
  { prefix: "/dashboard/promo-codes", module: "promotions" },
  { prefix: "/dashboard/waiting-list", module: "waitingList" },
  { prefix: "/dashboard/invoices", module: "invoices" },
  { prefix: "/dashboard/settings/loyalty", module: "loyalty" },
  // B5: strona fiskalizacji usunięta — otwarta karta wraca na pulpit.
  { prefix: "/dashboard/settings/fiscal", module: "fiscal" },
  { prefix: "/dashboard/content-generator/newsletters", module: "newsletters" },
  { prefix: "/dashboard/content-generator/social-posts", module: "socialPosts" },
  { prefix: "/dashboard/content-generator/scheduled", module: "socialPosts" },
  { prefix: "/dashboard/content-generator/testimonials", module: "videoGen" },
  // B4: strona szablonów usunięta razem z social — otwarta karta wraca na pulpit.
  { prefix: "/dashboard/content-generator/templates", module: "socialPosts" },
  { prefix: "/dashboard/ai-assistant/voice", module: "voiceAi" },
  { prefix: "/dashboard/reviews", module: "reviews" },
  { prefix: "/dashboard/settings/vouchers", module: "giftVouchers" },
  { prefix: "/dashboard/vouchers", module: "giftVouchers" },
];

/** Moduł wymagany dla ścieżki (null = rdzeń, zawsze dostępny). */
export function moduleForRoute(pathname: string): ModuleKey | null {
  const entry = ROUTE_MODULE_MAP.find((e) => pathname.startsWith(e.prefix));
  return entry ? entry.module : null;
}

/** Funkcje planu, które w panelu są modułami (limit osób nie jest modułem). */
export type PlanModuleFeature = Exclude<PlanFeature, "unlimitedEmployees">;

/**
 * Moduły, które daje dopiero plan Pro (`@/lib/plan-access`). Przełącznik
 * modułu zostaje preferencją wyglądu („chudy panel”); widoczność w panelu =
 * plan daje funkcję ORAZ moduł jest włączony. Serwer sprawdza tylko plan.
 */
export const MODULE_PLAN_FEATURES: Readonly<Partial<Record<ModuleKey, PlanModuleFeature>>> = {
  products: "inventory",
  promotions: "promotions",
  reportsAdvanced: "reportsAdvanced",
};

/** Funkcja planu, od której zależy moduł (null = moduł w każdym planie). */
export function planFeatureForModule(key: ModuleKey): PlanModuleFeature | null {
  return MODULE_PLAN_FEATURES[key] ?? null;
}

const REPORTS_PREFIX = "/dashboard/reports/";

/**
 * Funkcja planu potrzebna stronie panelu (null = strona w każdym planie):
 * strony modułów Pro z `ROUTE_MODULE_MAP` oraz podstrony raportów spoza
 * `BASIC_REPORT_SLUGS` (raporty zaawansowane).
 */
export function planFeatureForRoute(href: string): PlanModuleFeature | null {
  const key = moduleForRoute(href);
  if (key !== null) return planFeatureForModule(key);
  if (href.startsWith(REPORTS_PREFIX)) {
    const slug = href.slice(REPORTS_PREFIX.length).split(/[/?#]/)[0] ?? "";
    if (slug && !BASIC_REPORT_SLUGS.includes(slug)) return "reportsAdvanced";
  }
  return null;
}

/**
 * Czy pozycja nawigacji prowadząca pod `href` ma być widoczna przy danym
 * stanie modułów salonu: trasa rdzenia zawsze, trasa modułu tylko gdy moduł
 * jest włączony i niezamrożony. Jedyny warunek filtra — wołają go menu
 * boczne, dolna nawigacja i paleta poleceń (pilnuje
 * `__tests__/components/DashboardNavFilter.test.tsx`).
 *
 * `planScope` — zakres planu salonu z serwera; `null`, gdy jeszcze go nie
 * znamy (ładowanie, błąd odczytu, konto bez dostępu do karty planu). Przy
 * znanym zakresie pozycja funkcji spoza planu (`planFeatureForRoute`) znika;
 * przy nieznanym filtr działa jak przed planami — pozycja nie miga
 * salonowi Pro w czasie ładowania, a dostępu i tak pilnuje serwer.
 */
export function isRouteEnabledForModules(
  href: string,
  modules: ModulesState,
  planScope: PlanScope | null = null
): boolean {
  const key = moduleForRoute(href);
  const moduleOn = key === null || (modules[key] === true && !isModuleFrozen(key));
  if (!moduleOn || planScope === null) return moduleOn;
  const feature = planFeatureForRoute(href);
  return feature === null || planAllows(planScope, feature);
}

/**
 * Trasy API należące do modułów — wzorce, bo `[id]` bywa w środku ścieżki.
 * Każdy wzorzec kończy się `(\/|$)`, żeby nie łapać tras sąsiednich
 * (`/api/invoicesx`). Proxy blokuje trasę, gdy jej moduł jest zamrożony.
 *
 * Nowa trasa w katalogu modułu zamrożonego musi być objęta wzorcem — test
 * `frozen-modules.test.ts` chodzi po `src/app/api` i tego pilnuje.
 */
export const API_MODULE_PATTERNS: ReadonlyArray<{ pattern: RegExp; module: ModuleKey }> = [
  { pattern: /^\/api\/clients\/[^/]+\/loyalty(\/|$)/, module: "loyalty" },
  { pattern: /^\/api\/salons\/[^/]+\/loyalty-settings(\/|$)/, module: "loyalty" },
  { pattern: /^\/api\/newsletters(\/|$)/, module: "newsletters" },
  { pattern: /^\/api\/ai\/content\/newsletter(\/|$)/, module: "newsletters" },
  { pattern: /^\/api\/invoices(\/|$)/, module: "invoices" },
  { pattern: /^\/api\/appointments\/[^/]+\/invoice(\/|$)/, module: "invoices" },
  { pattern: /^\/api\/notifications\/birthday(\/|$)/, module: "clientMarketing" },
  { pattern: /^\/api\/notifications\/we-miss-you(\/|$)/, module: "clientMarketing" },
  { pattern: /^\/api\/salons\/[^/]+\/birthday-settings(\/|$)/, module: "clientMarketing" },
  { pattern: /^\/api\/salons\/[^/]+\/we-miss-you-settings(\/|$)/, module: "clientMarketing" },
  { pattern: /^\/api\/ai\/notifications(\/|$)/, module: "aiNotifications" },
  { pattern: /^\/api\/push(\/|$)/, module: "pushNotifications" },
  { pattern: /^\/api\/cron\/push-reminders(-24h)?(\/|$)/, module: "pushNotifications" },
  // Promocje złożone: sprawdzanie 2+1, happy hours, pakietów, pierwszej
  // wizyty i rezerwacja pakietu. Lista i edycja promocji (`/api/promotions`,
  // `/api/promotions/[id]`) zostają — filtrują typy zamrożone same.
  {
    pattern: /^\/api\/promotions\/check(-happy-hours|-package|-first-visit)?(\/|$)/,
    module: "complexPromotions",
  },
  { pattern: /^\/api\/appointments\/book-package(\/|$)/, module: "complexPromotions" },
  // Generowanie obrazów modelem. `/api/ai/image/enhance` (galeria) zostaje.
  {
    pattern: /^\/api\/ai\/image\/(generate|banner|service-illustration)(\/|$)/,
    module: "imageGen",
  },
  // Opinie: lista i moderacja w panelu, odpowiedź salonu, opinie klienta
  // w portalu, odpowiedź i alerty opinii pisane przez AI. Trasy publiczne
  // katalogu (`/api/salons/[id]`, profil pracownika) zostają — same nie
  // zwracają ocen ani opinii, gdy moduł jest zamrożony.
  { pattern: /^\/api\/reviews(\/|$)/, module: "reviews" },
  { pattern: /^\/api\/client\/reviews(\/|$)/, module: "reviews" },
  { pattern: /^\/api\/client\/appointments\/[^/]+\/review(\/|$)/, module: "reviews" },
  { pattern: /^\/api\/ai\/content\/generate-review-response(\/|$)/, module: "reviews" },
  { pattern: /^\/api\/ai\/business\/review-alerts(\/|$)/, module: "reviews" },
  // Katalog salonów: tylko lista. Trasy jednego salonu (`/api/salons/[id]`
  // i niżej) oraz `/api/salons/mine` zostają — strona salonu i rezerwacja.
  { pattern: /^\/api\/salons$/, module: "salonCatalog" },
  { pattern: /^\/api\/favorites(\/|$)/, module: "favoriteSalons" },
  // Moduły zamrożone wcześniej i usunięte w B3–B5: głos (voiceAi, B3), wideo
  // (videoGen) i publikacja postów (socialPosts, B4), fiskalizacja (fiscal,
  // B5) — tras nie ma, wzorców też (strażnik: removed-features).
];

/**
 * Strony publiczne (poza panelem) należące do modułów. Ścieżki w postaci
 * kanonicznej (małe litery, bez ukośnika końcowego). `exact: true` — tylko
 * ta ścieżka, bez podstron: `/salons` to lista, a `/salons/[id]` (strona
 * salonu i rezerwacja) zostaje. `exact: false` — ścieżka i jej podstrony.
 * Proxy przekierowuje stronę modułu zamrożonego na stronę główną `/`.
 */
export const PUBLIC_PAGE_MODULE_MAP: ReadonlyArray<{
  path: string;
  module: ModuleKey;
  exact: boolean;
}> = [
  { path: "/salons", module: "salonCatalog", exact: true },
  { path: "/dla-klientow", module: "salonCatalog", exact: true },
  { path: "/favorites", module: "favoriteSalons", exact: false },
];

/** Moduł strony publicznej (null = strona nie należy do modułu). */
function moduleForPublicPage(path: string): ModuleKey | null {
  const entry = PUBLIC_PAGE_MODULE_MAP.find(
    (e) => path === e.path || (!e.exact && path.startsWith(`${e.path}/`))
  );
  return entry ? entry.module : null;
}

export interface FrozenTarget {
  /**
   * `api` — trasa API (odpowiedź 404), `page` — strona panelu (przekierowanie
   * na `/dashboard`), `publicPage` — strona publiczna (przekierowanie na `/`).
   */
  kind: "api" | "page" | "publicPage";
  module: ModuleKey;
}

/** Dopasowanie jednej postaci kanonicznej ścieżki do rejestru. */
function frozenTargetForCanonicalPath(path: string): FrozenTarget | null {
  const api = API_MODULE_PATTERNS.find(
    (e) => isModuleFrozen(e.module) && e.pattern.test(path)
  );
  if (api) return { kind: "api", module: api.module };

  const page = moduleForRoute(path);
  if (page && isModuleFrozen(page)) return { kind: "page", module: page };

  const publicPage = moduleForPublicPage(path);
  if (publicPage && isModuleFrozen(publicPage)) return { kind: "publicPage", module: publicPage };

  return null;
}

/**
 * Czy ścieżka należy do modułu zamrożonego — jedno pytanie dla tras API,
 * stron panelu i stron publicznych. Jedyny egzekutor: `src/proxy.ts`.
 * null = ścieżka działa.
 *
 * Wzorce i prefiksy rejestru zakładają postać kanoniczną ścieżki
 * (`src/lib/path-normalize.ts`). Sprawdzamy OBIE postaci — dosłowną (bez
 * dekodowania) i zdekodowaną — i blokujemy, jeśli pasuje którakolwiek: nie
 * zgadujemy, którą z nich wybierze router. Inny zapis tej samej trasy
 * (`//api//invoices`, `/api/x/../invoices`, `/%61pi/invoices`,
 * `/API/Invoices`) dostaje tę samą decyzję co postać kanoniczna.
 *
 * Moduły przełączalne zwracają null — ich stan zależy od salonu i jest
 * egzekwowany w interfejsie (`ModuleGate`), nie w proxy.
 */
export function frozenModuleForPath(pathname: string): FrozenTarget | null {
  return (
    frozenTargetForCanonicalPath(literalCanonicalPath(pathname)) ??
    frozenTargetForCanonicalPath(decodedCanonicalPath(pathname))
  );
}

/** Moduł zamrożony, do którego należy trasa API (null = trasa działa). */
export function frozenModuleForApiPath(pathname: string): ModuleKey | null {
  const target = frozenModuleForPath(pathname);
  return target?.kind === "api" ? target.module : null;
}

/** Moduł zamrożony, do którego należy strona panelu (null = strona działa). */
export function frozenModuleForPage(pathname: string): ModuleKey | null {
  const target = frozenModuleForPath(pathname);
  return target?.kind === "page" ? target.module : null;
}

/** Moduł zamrożony, do którego należy strona publiczna (null = strona działa). */
export function frozenModuleForPublicPage(pathname: string): ModuleKey | null {
  const target = frozenModuleForPath(pathname);
  return target?.kind === "publicPage" ? target.module : null;
}

/**
 * Dokąd trafia klient z kontem po logowaniu, rejestracji i potwierdzeniu
 * e-maila w portalu. Przy zamrożonym katalogu — „Moje wizyty”; po
 * odmrożeniu wraca lista salonów. Jedyne miejsce tej decyzji.
 */
export function clientHomePath(): string {
  return isModuleFrozen("salonCatalog") ? "/appointments" : "/salons";
}

/**
 * Logowanie klienta z powrotem na stronę portalu. Strony portalu bez sesji
 * kierują tutaj, a nie na `/login` — tamto logowanie jest dla panelu salonu
 * i prowadzi na `/dashboard`, czyli do zakładania salonu. `returnTo`
 * sprawdza dalej strona `/portal/login` (`isSafeReturnTo`).
 */
export function clientLoginPath(returnTo: string): string {
  return `/portal/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * Raporty podstawowe (zawsze widoczne). Pozostałe podstrony
 * /dashboard/reports/* wymagają modułu reportsAdvanced.
 */
export const BASIC_REPORT_SLUGS: readonly string[] = [
  "revenue",
  "services-popularity",
  "employee-popularity",
  // Źródła rezerwacji online — salon widzi, co przynosi mu klientki.
  "booking-sources",
];
