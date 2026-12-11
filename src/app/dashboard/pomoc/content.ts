/**
 * Treść strony pomocy panelu salonu (`/dashboard/pomoc`).
 *
 * Strona renderuje te dane bez zmian, więc nowy krok, funkcję albo pytanie
 * dopisuje się tylko tutaj. Zasady treści:
 * - opisujemy wyłącznie funkcje, które dziś działają albo są do włączenia
 *   w Ustawienia → Moduły; funkcji wyłączonych i wstrzymanych tu nie ma;
 * - nazwy przycisków i menu w cudzysłowach „…” są dokładnie takie jak
 *   w panelu (zmiana etykiety w panelu = zmiana tutaj);
 * - zrzuty leżą w `public/pomoc` (salon demonstracyjny, 1366×860); test
 *   strony sprawdza, że każdy plik z tej listy istnieje.
 *
 * Kto widzi wpis: strona pyta `isRouteAllowedForRole` (`@/lib/role-access`)
 * o ekran wpisu — `link.href`, a gdy wpis nie ma linku, `screen`. Wpis bez
 * jednego i drugiego widzi tylko właściciel, tak jak trasa bez wpisu w mapie
 * ról. Dzięki temu pomoc nie ma własnej listy uprawnień: nowa trasa dla
 * pracownika w mapie ról od razu odsłania opisujące ją wpisy.
 *
 * Wpisy o zakupie planu i płatnościach opisują wersję płatną, więc strona
 * pokazuje je dopiero po opublikowaniu regulaminu z płatną subskrypcją
 * (`PAID_TERMS_PUBLISHED` w `@/lib/legal/documents`); do tego czasu w ich
 * miejscu jest wpis o okresie próbnym w pilotażu. Listy z wybraną wersją dają
 * `helpManual` i `helpFaq`; `MANUAL` i `FAQ` to te listy dla bieżącej
 * wartości flagi. Adres e-mail w treści tylko przez `SUPPORT_CONTACT`.
 *
 * Zdania o planach (magazyn, rabaty i raporty zaawansowane w planie Pro i w
 * okresie próbnym, najwyżej 2 osoby przyjmujące klientów w Basic) opisują
 * stan przy włączonym `PLAN_TIERS_ENFORCED` i brzmią jak etykiety panelu
 * („W planie Pro”, „Dostępne w planie Pro”). Linki do stron modułów Pro
 * zostają: na Basic prowadzą do karty „Dostępne w planie Pro”.
 */

import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";
import { PLAN_TIERS_ENFORCED } from "@/lib/plan-access";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/** Wymiary zrzutów ekranu w `public/pomoc`. */
export const SCREENSHOT_WIDTH = 1366;
export const SCREENSHOT_HEIGHT = 860;

/** Ścieżka zrzutu pod `public`, zawsze z katalogu `/pomoc/`. */
export type HelpImageSrc = `/pomoc/${string}.jpg`;

export interface HelpScreenshot {
  src: HelpImageSrc;
  /** Opis ekranu dla czytników ekranu i gdy obrazek się nie wczyta. */
  alt: string;
  caption: string;
}

export interface HelpLink {
  label: string;
  href: string;
}

/**
 * Wpis pomocy przypisany do ekranu panelu. `screen` podaje się tylko we
 * wpisie bez linku, który ma być widoczny także dla zespołu: to ścieżka
 * ekranu, którego wpis dotyczy (nie jest renderowana).
 */
export interface HelpScoped {
  link?: HelpLink;
  screen?: string;
}

export interface StartStep {
  id: string;
  title: string;
  /** Co zrobić i po co. */
  what: string;
  /** Gdzie kliknąć, z etykietami jak w panelu. */
  where: string;
  link: HelpLink;
}

export interface HelpFeature extends HelpScoped {
  id: string;
  title: string;
  /** Jedno zdanie: co salon zyskuje. */
  benefit: string;
  /** 2–4 zdania: jak z funkcji korzystać. */
  howTo: string;
  where: string;
  /** Funkcja jest widoczna dopiero po włączeniu w Ustawienia → Moduły. */
  requiresModule?: boolean;
}

export interface ManualSection extends HelpScoped {
  id: string;
  title: string;
  intro: string;
  steps: string[];
  tips?: string[];
  screenshots?: HelpScreenshot[];
}

export interface FaqItem extends HelpScoped {
  question: string;
  answer: string;
}

export interface HelpSectionAnchor {
  id: string;
  title: string;
  /** Sekcja tylko dla właściciela, niezależnie od ekranów jej wpisów (zakładanie salonu). */
  ownerOnly?: boolean;
}

/** Główne sekcje strony w kolejności; z tej listy powstaje spis treści. */
export const HELP_SECTIONS = {
  start: { id: "od-czego-zaczac", title: "Od czego zacząć", ownerOnly: true },
  features: { id: "co-zyska-twoj-salon", title: "Co zyska Twój salon" },
  manual: { id: "instrukcja-obslugi", title: "Instrukcja obsługi" },
  faq: { id: "pytania", title: "Najczęstsze pytania" },
} as const satisfies Record<string, HelpSectionAnchor>;

export const HELP_INTRO =
  "Tu znajdziesz wszystko, czego potrzebujesz, żeby prowadzić salon w MyHelper: pierwsze kroki, opis funkcji i instrukcję obsługi ekran po ekranie.";

/** Wstęp dla pracownika i recepcji: bez ustawień salonu, których nie widzą. */
export const HELP_INTRO_TEAM =
  "Tu znajdziesz instrukcje do ekranów, z których korzystasz w panelu. Ustawienia salonu, moduły i wyniki prowadzi właściciel.";

export const START_INTRO =
  "Po założeniu salonu kreator poprowadzi Cię przez godziny pracy i usługi. Jeśli coś pominiesz przyciskiem „Ustawię później”, wróć do tego tutaj. Na ekranie „Dziś” karta „Pierwsze kroki do rezerwacji online” pokazuje, co jeszcze zostało — zrobione kroki znikają same.";

export const START_STEPS: ReadonlyArray<StartStep> = [
  {
    id: "dane-salonu",
    title: "Uzupełnij dane salonu",
    what:
      "Wpisz nazwę, telefon, e-mail kontaktowy i adres. Bez adresu i telefonu klienci nie zobaczą Twojego salonu, a na ekranie „Dziś” zobaczysz baner „Twój salon jest niewidoczny dla klientów”.",
    where: "Więcej → „Ustawienia” → „Dane salonu”, na końcu „Zapisz dane salonu”.",
    link: { label: "Otwórz dane salonu", href: "/dashboard/settings/salon" },
  },
  {
    id: "services",
    title: "Dodaj usługi z cenami",
    what:
      "Każda usługa potrzebuje nazwy, ceny i czasu trwania. Z tego cennika korzysta rezerwacja online i kalendarz.",
    where:
      "Więcej → „Ustawienia” → „Usługi” → „Dodaj usługę”: „Nazwa usługi *”, „Cena bazowa (zł) *”, „Czas trwania (min) *”, potem „Zapisz usługę”.",
    link: { label: "Otwórz usługi", href: "/dashboard/services" },
  },
  {
    id: "pracownicy-grafik",
    title: "Dodaj pracowników i ustaw grafik",
    what:
      "Dodaj każdą osobę, która przyjmuje klientów (także siebie), i ustaw jej godziny pracy. Bez grafiku rezerwacja online nie pokaże żadnych wolnych terminów. W planie Basic dodasz najwyżej 2 osoby przyjmujące klientów (z sobą, jeśli przyjmujesz). Recepcja nie liczy się do limitu.",
    where:
      "Więcej → „Ustawienia” → „Pracownicy” → „Dodaj pracownika”. Potem przy osobie „Harmonogram” → zaznacz dni „Pracujący” i godziny → „Zapisz harmonogram”.",
    link: { label: "Otwórz pracowników", href: "/dashboard/employees" },
  },
  {
    id: "link-qr",
    title: "Udostępnij link do rezerwacji i kod QR",
    what:
      "Link prowadzi do strony Twojego salonu, na której klient sam wybiera usługę i termin, bez zakładania konta. Wklej go na Instagram i Facebook, a kod QR wydrukuj i postaw przy recepcji.",
    where:
      "Więcej → „Ustawienia” → „Link do rezerwacji”: „Kopiuj”, „Pobierz kod QR” albo „Pobierz SVG (do drukarni)”.",
    link: { label: "Otwórz link do rezerwacji", href: "/dashboard/settings/booking-link" },
  },
  {
    id: "sms",
    title: "Wybierz, jak wysyłasz SMS-y",
    what:
      "Zdecyduj, czy aplikacja ma przygotowywać przypomnienia SMS dla klientów. W trybie „Z telefonu salonu” MyHelper przygotuje treść, a Ty wyślesz ją jednym dotknięciem ze swojego telefonu. Trzecia opcja, „Automatycznie przez MyHelper”, jest wyszarzona z napisem „Wkrótce — pakiety SMS.”.",
    where:
      "Więcej → „Ustawienia” → „Powiadomienia” → „SMS do klientów”: „Wyłączone” albo „Z telefonu salonu”, potem „Zapisz ustawienia”.",
    link: { label: "Otwórz ustawienia powiadomień", href: "/dashboard/settings/notifications" },
  },
  {
    id: "pierwsza-wizyta",
    title: "Zapisz pierwszą wizytę",
    what:
      "Wpisz do kalendarza wizytę umówioną przez telefon albo poczekaj na pierwszą rezerwację online. Od tej chwili wizyta jest widoczna dla całego zespołu.",
    where:
      "„Kalendarz” → „Nowa wizyta” → wybierz klienta, usługę, „Pracownik *” i „Data i godzina *” → „Utwórz wizytę”.",
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
];

export const FEATURES_INTRO =
  "Każda funkcja poniżej działa już dziś. Funkcje oznaczone „Włącz w Ustawienia → Moduły” są domyślnie ukryte — włączasz je jednym przełącznikiem, gdy ich potrzebujesz, a menu pokazuje tylko to, czego używasz. Magazyn, rabaty i kody rabatowe oraz raporty zaawansowane działają w planie Pro i w okresie próbnym.";

export const FEATURES_INTRO_TEAM =
  "Funkcje na ekranach, z których korzystasz w panelu salonu.";

/** Napis przy funkcjach, które trzeba najpierw włączyć. */
export const MODULE_BADGE = "Włącz w Ustawienia → Moduły";

export const FEATURES: ReadonlyArray<HelpFeature> = [
  {
    id: "today",
    title: "Ekran „Dziś”",
    benefit: "Jednym spojrzeniem widzisz cały dzień salonu i to, co trzeba dziś zrobić.",
    howTo:
      "Na górze jest najbliższa wizyta z przyciskiem „Zadzwoń”, niżej lista dzisiejszych wizyt z pracownikiem, statusem i ceną. Tu znajdziesz też SMS-y do wysłania i podpowiedzi, czego brakuje w ustawieniach salonu.",
    where: "Pierwsza pozycja menu: „Dziś”.",
    link: { label: "Otwórz „Dziś”", href: "/dashboard" },
  },
  {
    id: "rezerwacja-online",
    title: "Rezerwacja online z linku i kodu QR",
    benefit: "Mniej telefonów w trakcie zabiegów, bo klienci rezerwują sami, także wieczorem.",
    howTo:
      "Klient otwiera link albo skanuje kod QR, wybiera usługę i wolny termin. Nie musi zakładać konta. Wizyta od razu pojawia się w Twoim kalendarzu.",
    where: "Więcej → „Ustawienia” → „Link do rezerwacji”.",
    link: { label: "Otwórz link do rezerwacji", href: "/dashboard/settings/booking-link" },
  },
  {
    id: "kalendarz",
    title: "Kalendarz zespołu",
    benefit: "Grafik wszystkich osób w jednym miejscu, bez zeszytu i bez nakładających się wizyt.",
    howTo:
      "Przełączaj widok „Dzień” i „Tydzień”, filtruj po pracowniku i koloruj wizyty według statusu albo pracownika. Kliknięcie wizyty pokazuje klienta i status, a przeciągnięcie kafelka przenosi wizytę na inny termin.",
    where: "Menu: „Kalendarz”.",
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "blokada-czasu",
    title: "Blokada czasu",
    benefit: "Przerwa, urlop czy wizyta u lekarza nie zostaną zajęte przez rezerwację online.",
    howTo:
      "W kalendarzu kliknij „Zablokuj czas”, wybierz osobę, „Typ blokady *” (np. Przerwa albo Urlop), datę i godziny. W tym czasie nikt nie zarezerwuje wizyty u tej osoby.",
    where: "„Kalendarz” → „Zablokuj czas”.",
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "zakonczenie-wizyty",
    title: "Zakończenie wizyty i następny termin",
    benefit: "Rozliczenie, notatki z zabiegu i umówienie kolejnej wizyty w jednym oknie.",
    howTo:
      "Po zabiegu kliknij „Zakończ wizytę”, wpisz kwotę, metodę płatności i notatki. Na koniec aplikacja zapyta „Umów następną wizytę?” — klient wychodzi z kolejnym terminem. Kwota trafia tylko do raportów, to nie jest paragon.",
    where: "Kliknij wizytę w kalendarzu → „Zakończ wizytę”.",
    screen: "/dashboard/calendar",
  },
  {
    id: "no-show",
    title: "„Nie przyszedł” i blokada rezerwacji",
    benefit: "Wiesz, kto nie przychodzi na wizyty, i możesz takim osobom zablokować rezerwację online.",
    howTo:
      "Gdy klient się nie pojawi, kliknij wizytę i wybierz „Nie przyszedł”. Licznik nieobecności widać w karcie klienta. W ustawieniach salonu możesz włączyć „Automatyczna blokada rezerwacji online” po wybranej liczbie nieobecności — taki klient zobaczy prośbę o telefon do salonu.",
    where: "Wizyta w kalendarzu → „Nie przyszedł”; ustawienie: „Ustawienia” → „Dane salonu” → „Nieobecności klientów”.",
    link: { label: "Otwórz dane salonu", href: "/dashboard/settings/salon" },
  },
  {
    id: "sms-z-telefonu",
    title: "Przypomnienia SMS z telefonu salonu",
    benefit: "Mniej zapomnianych wizyt, a przypomnienie przychodzi z numeru, który klienci znają.",
    howTo:
      "Na ekranie „Dziś” karta „SMS do wysłania” zbiera przypomnienia o jutrzejszych wizytach. Kliknij „Otwórz SMS”, a telefon otworzy wiadomość z gotową treścią — wystarczy ją wysłać i oznaczyć „Wysłane”. MyHelper nie pobiera za to opłat, SMS rozlicza Twój operator.",
    where: "Włączasz w „Ustawienia” → „Powiadomienia”; wysyłasz z ekranu „Dziś”.",
    link: { label: "Otwórz ustawienia powiadomień", href: "/dashboard/settings/notifications" },
  },
  {
    id: "reczna-rezerwacja",
    title: "Ręczna rezerwacja",
    benefit: "Umawiając wizytę przez telefon, widzisz tylko naprawdę wolne terminy wybranej osoby.",
    howTo:
      "Wybierz klienta (albo „Brak klienta (walk-in)”), usługę, pracownika i dzień. Aplikacja pokaże wolne godziny, a po sprawdzeniu podsumowania klikasz „Zarezerwuj wizytę”.",
    where: "Więcej → „Ręczna rezerwacja”.",
    link: { label: "Otwórz ręczną rezerwację", href: "/dashboard/booking" },
  },
  {
    id: "klienci",
    title: "Baza klientów i karta klienta",
    benefit: "Historia wizyt, receptury i alergie każdego klienta są pod ręką przed zabiegiem.",
    howTo:
      "Dodaj klienta przyciskiem „Dodaj klienta” albo przy pierwszej wizycie. W karcie klienta masz „Historia wizyt” z kartą zabiegu (receptura, techniki, notatki) oraz „Zdrowie i preferencje”. Alergie zapiszesz dopiero po zaznaczeniu zgody klienta na zapis informacji o zdrowiu.",
    where: "Menu: „Klienci” → kliknij klienta.",
    link: { label: "Otwórz klientów", href: "/dashboard/clients" },
  },
  {
    id: "services",
    title: "Usługi z wariantami i cenami pracowników",
    benefit: "Różne ceny za długość włosów czy doświadczenie osoby bez mnożenia usług w cenniku.",
    howTo:
      "W szczegółach usługi dodaj warianty, np. „Krótkie włosy” i „Długie włosy”, z inną ceną i czasem. Zaznacz, kto wykonuje usługę, i w razie potrzeby ustaw komuś indywidualną cenę.",
    where: "„Ustawienia” → „Usługi” → kliknij usługę.",
    link: { label: "Otwórz usługi", href: "/dashboard/services" },
  },
  {
    id: "zespol",
    title: "Zespół, grafiki i urlopy",
    benefit: "Każda osoba ma własny grafik, a urlop od razu zamyka jej terminy w rezerwacji online.",
    howTo:
      "Dodaj pracownika, ustaw mu godziny pracy i dodawaj urlopy z wyprzedzeniem. Przez „Połącz konto” pracownik może logować się do panelu — widzi wtedy „Dziś”, kalendarz i galerię, ale nie ustawienia salonu. W planie Basic salon ma najwyżej 2 osoby przyjmujące klientów, także Ciebie, jeśli przyjmujesz klientów. Recepcję dodasz bez limitu, ale u recepcji nie umawia się wizyt.",
    where: "„Ustawienia” → „Pracownicy”.",
    link: { label: "Otwórz pracowników", href: "/dashboard/employees" },
  },
  {
    id: "galeria",
    title: "Galeria prac",
    benefit: "Portfolio zdjęć przed i po bez osobnej strony internetowej.",
    howTo:
      "Dodaj zdjęcie przyciskiem „Dodaj zdjęcie”, połącz je z usługą i pracownikiem, a zdjęcia możesz grupować w albumy („Nowy album”). Klienci zobaczą je na stronie Twojego salonu.",
    where: "Więcej → „Galeria”.",
    link: { label: "Otwórz galerię", href: "/dashboard/gallery" },
  },
  {
    id: "wyniki",
    title: "Wyniki: raporty i prowizje",
    benefit: "Wiesz, które usługi, osoby i źródła rezerwacji przynoszą salonowi najwięcej.",
    howTo:
      "Raporty „Przychody”, „Popularność usług”, „Popularność pracowników” i „Skąd przyszły rezerwacje” są w obu planach. W „Rozliczenia” ustawisz stawki prowizji.",
    where: "Menu: „Wyniki”.",
    link: { label: "Otwórz wyniki", href: "/dashboard/results" },
  },
  {
    id: "asystent-ai",
    title: "Asystent AI",
    benefit: "Zadajesz pytanie o wyniki salonu zamiast samodzielnie przeglądać raporty.",
    howTo:
      "Otwórz „Asystent biznesowy” i zapytaj zwykłymi słowami, np. „który dzień tygodnia jest najsłabszy?”. „Analiza trendów” porówna miesiące i tygodnie. W „Zużycie i koszty AI” widzisz, ile z miesięcznego limitu już wykorzystano.",
    where: "Menu: „Asystent AI”.",
    link: { label: "Otwórz asystenta AI", href: "/dashboard/ai-assistant" },
  },
  {
    id: "opis-uslugi-ai",
    title: "Opis usługi z pomocą AI",
    benefit: "Gotowy opis usługi na stronę salonu w kilka sekund, bez pisania od zera.",
    howTo:
      "Otwórz usługę, przejdź do jej edycji i kliknij „Generuj opis AI”. Przeczytaj propozycję, popraw ją po swojemu i zapisz.",
    where: "„Ustawienia” → „Usługi” → usługa → edycja.",
    link: { label: "Otwórz usługi", href: "/dashboard/services" },
  },
  {
    id: "podsumowanie-ai",
    title: "Podsumowanie wizyty (AI)",
    benefit: "Krótka notatka z zabiegu i podpowiedź następnej wizyty bez pisania.",
    howTo:
      "Funkcja jest domyślnie wyłączona. Przeczytaj, jakie dane trafiają do usługi AI, i kliknij „Włącz podsumowanie wizyty”. Potem przy zakończeniu wizyty pojawi się „Generuj podsumowanie AI”.",
    where: "„Ustawienia” → „Funkcje AI”.",
    link: { label: "Otwórz funkcje AI", href: "/dashboard/settings/ai" },
  },
  {
    id: "aplikacja-na-telefon",
    title: "Panel jako aplikacja na telefonie",
    benefit: "Panel salonu otwierasz z ikony na ekranie telefonu, bez sklepu z aplikacjami.",
    howTo:
      "Android (Chrome): gdy otworzysz panel, może pojawić się dymek „Zainstaluj MyHelper” — kliknij „Zainstaluj”. Jeśli dymku nie ma, otwórz menu przeglądarki (trzy kropki) i wybierz „Zainstaluj aplikację” albo „Dodaj do ekranu głównego”. iPhone (Safari): dymek się nie pojawia — kliknij „Udostępnij”, potem „Do ekranu początkowego” i „Dodaj”. Na ekranie telefonu pojawi się ikona MyHelper.",
    where: "Android: dymek w panelu albo menu Chrome. iPhone: przycisk „Udostępnij” w Safari.",
    screen: "/dashboard",
  },
  {
    id: "magazyn",
    title: "Magazyn",
    benefit: "Wiesz, ile zostało farb i kosmetyków, i zamawiasz, zanim czegoś zabraknie.",
    howTo:
      "Dodaj produkty z minimalnym stanem — gdy stan spadnie poniżej, zobaczysz ostrzeżenie „Niski stan magazynowy”. Materiały zużyte na wizycie wpisujesz w szczegółach wizyty w części „Użyte materiały”. Magazyn jest w planie Pro i w okresie próbnym.",
    where: "Więcej → „Magazyn”.",
    link: { label: "Otwórz magazyn", href: "/dashboard/products" },
    requiresModule: true,
  },
  {
    id: "rabaty",
    title: "Rabaty i kody rabatowe",
    benefit: "Kod rabatowy do posta na Instagramie, z limitem użyć i datą końca.",
    howTo:
      "Utwórz promocję z rabatem procentowym albo kwotowym („Nowa promocja”). Potem w „Kody promocyjne” wygeneruj kod, powiąż go z promocją i ustaw limit użyć oraz datę wygaśnięcia. Rabaty i kody rabatowe są w planie Pro i w okresie próbnym.",
    where: "Więcej → „Promocje”.",
    link: { label: "Otwórz promocje", href: "/dashboard/promotions" },
    requiresModule: true,
  },
  {
    id: "lista-oczekujacych",
    title: "Lista oczekujących",
    benefit: "Odwołany termin szybciej trafia do osoby, która na niego czeka, zamiast zostać pusty.",
    howTo:
      "Gdy nie masz wolnego terminu, dopisz klienta przyciskiem „Dodaj do listy” — wybierz usługę i preferowaną osobę. Zapis wymaga potwierdzenia, że klient sam o niego poprosił. Klienci z kontem mogą też zapisać się sami.",
    where: "Więcej → „Lista oczekujących”.",
    link: { label: "Otwórz listę oczekujących", href: "/dashboard/waiting-list" },
    requiresModule: true,
  },
  {
    id: "raporty-zaawansowane",
    title: "Raporty zaawansowane",
    benefit: "Obłożenie zespołu, wynagrodzenia i porównania okresów bez arkusza kalkulacyjnego.",
    howTo:
      "Po włączeniu w „Raporty” pojawią się m.in. „Obciążenie pracowników”, „Wynagrodzenia”, „Rentowność usług” i porównania miesięcy oraz lat. Każdy raport filtrujesz po dacie. Raporty zaawansowane są w planie Pro i w okresie próbnym.",
    where: "„Wyniki” → „Raporty”.",
    link: { label: "Otwórz raporty", href: "/dashboard/reports" },
    requiresModule: true,
  },
  {
    id: "bony-podarunkowe",
    title: "Bony podarunkowe",
    benefit: "Sprzedajesz bony na kwotę albo na usługę przez stronę salonu albo na miejscu w salonie, a wpłaty BLIK trafiają prosto na Twój telefon.",
    howTo:
      "Dodaj bony do oferty i zapisz numer BLIK — na stronie salonu pojawi się przycisk „Kup bon”. Gdy wpłata dotrze, kliknij „Wpłata otrzymana”, a osoba kupująca dostanie bon w PDF e-mailem. Bon zapłacony w salonie sprzedajesz w Więcej → „Bony”. Przy wizycie wpisujesz kod bonu i odejmujesz kwotę od salda.",
    where: "Oferta i zamówienia: „Ustawienia” → „Bony podarunkowe”. Sprzedaż w salonie i realizacja: Więcej → „Bony”.",
    link: { label: "Otwórz bony podarunkowe", href: "/dashboard/settings/vouchers" },
    requiresModule: true,
  },
  {
    id: "push",
    title: "Powiadomienia push",
    benefit: "Bezpłatne przypomnienie o wizycie na telefonie klienta, który ma konto w MyHelper.",
    howTo:
      "Po włączeniu modułu w „Ustawienia” → „Powiadomienia” pojawi się przełącznik „Powiadomienia Push”. Dotyczy klientów, którzy założyli konto i zgodzili się na powiadomienia w telefonie.",
    where: "„Ustawienia” → „Powiadomienia”.",
    link: { label: "Otwórz ustawienia powiadomień", href: "/dashboard/settings/notifications" },
    requiresModule: true,
  },
];

export const MANUAL_INTRO =
  "Krótkie instrukcje do ekranów, z których korzystasz najczęściej. Przy bardziej złożonych czynnościach znajdziesz zrzut ekranu z salonu demonstracyjnego.";

/** Instrukcja ekranów dostępnych niezależnie od publikacji wersji płatnej. */
const MANUAL_ALWAYS: ReadonlyArray<ManualSection> = [
  {
    id: "ekran-dzis",
    title: "Ekran „Dziś”",
    intro: "Twój pulpit na każdy dzień pracy.",
    steps: [
      "Na górze widzisz „Następna wizyta” z godziną, klientem i przyciskiem „Zadzwoń”.",
      "Niżej „Wizyty dziś”: godzina, klient, usługa, pracownik, status i cena. „Otwórz kalendarz” przenosi do pełnego grafiku.",
      "Jeśli wysyłasz SMS-y z telefonu salonu, tu pojawi się karta „SMS do wysłania”.",
    ],
    screenshots: [
      {
        src: "/pomoc/dzis.jpg",
        alt: "Ekran „Dziś”: karta „Następna wizyta” z przyciskiem „Zadzwoń” i lista „Wizyty dziś” z godziną, usługą, pracownikiem, statusem i ceną",
        caption: "Ekran „Dziś” z najbliższą wizytą i listą wizyt na cały dzień.",
      },
    ],
    link: { label: "Otwórz „Dziś”", href: "/dashboard" },
  },
  {
    id: "kalendarz",
    title: "Kalendarz",
    intro: "Grafik całego zespołu: każda osoba ma swoją kolumnę z godzinami pracy.",
    steps: [
      "Przełączaj „Dzień” i „Tydzień”, strzałkami zmieniaj okres, „Dzisiaj” wraca do bieżącego dnia.",
      "Lista „Wszyscy pracownicy” pozwala pokazać grafik jednej osoby.",
      "Przyciskiem „Status” (albo „Pracownik”) z ikoną palety przełączasz kolory wizyt: według statusu albo według pracownika. Legenda nad grafikiem tłumaczy kolory.",
      "Szare, zakreskowane pola to czas poza godzinami pracy.",
    ],
    screenshots: [
      {
        src: "/pomoc/kalendarz.jpg",
        alt: "Kalendarz w widoku dnia: przyciski „Nowa wizyta” i „Zablokuj czas”, przełącznik „Dzień” i „Tydzień”, legenda statusów i kolumny czterech pracowników z wizytami",
        caption: "Widok dnia z kolumną dla każdej osoby z zespołu.",
      },
    ],
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "nowa-wizyta",
    title: "Nowa wizyta",
    intro: "Wizytę umówioną przez telefon lub na miejscu zapiszesz w kilka sekund.",
    steps: [
      "W kalendarzu kliknij „Nowa wizyta” albo wolne pole w grafiku.",
      "Wyszukaj klienta po imieniu, nazwisku, telefonie lub e-mailu i wybierz go z listy „Wybierz klienta (opcjonalnie)”.",
      "Wybierz usługę z listy „Wybierz usługę (opcjonalnie)”, potem „Pracownik *” i „Data i godzina *”.",
      "W „Notatki” wpisz uwagi i kliknij „Utwórz wizytę”.",
    ],
    tips: [
      "Jeśli osoba ma wtedy wolne albo termin wypada poza jej godzinami, zobaczysz ostrzeżenie. Wizytę i tak możesz zapisać.",
    ],
    screenshots: [
      {
        src: "/pomoc/nowa-wizyta.jpg",
        alt: "Okno „Nowa wizyta”: wyszukiwarka klienta, listy wyboru usługi i pracownika, pola daty i godziny, notatki oraz przycisk „Utwórz wizytę”",
        caption: "Okno „Nowa wizyta”. Pola z gwiazdką są wymagane.",
      },
    ],
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "blokada-czasu",
    title: "Blokada czasu",
    intro: "Zablokuj przerwę, urlop albo sprawy osobiste, żeby nikt nie zarezerwował tego czasu.",
    steps: [
      "W kalendarzu kliknij „Zablokuj czas”.",
      "Wybierz „Pracownik *” i „Typ blokady *”: Przerwa, Urlop, Osobiste, Święto albo Inne.",
      "Ustaw datę oraz godziny „Od” i „Do”. W „Powód (opcjonalnie)” możesz dopisać np. szkolenie.",
      "Kliknij „Zablokuj”.",
    ],
    screenshots: [
      {
        src: "/pomoc/zablokuj-czas.jpg",
        alt: "Okno „Zablokuj czas”: wybór pracownika, typ blokady „Przerwa”, data, godziny od i do, pole powodu i przycisk „Zablokuj”",
        caption: "Okno „Zablokuj czas”.",
      },
    ],
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "okienko-wizyty",
    title: "Okienko wizyty: zakończenie i nieobecność",
    intro: "Kliknij wizytę w kalendarzu, a w rogu ekranu pojawi się okienko z klientem, statusem i przyciskami.",
    steps: [
      "„Zakończ wizytę” otwiera rozliczenie: „Kwota zapłacona przez klienta (zł)”, „Metoda płatności” (Gotówka, Karta, BLIK), notatki z zabiegu i „Prowizja pracownika”.",
      "Po zakończeniu aplikacja zapyta „Umów następną wizytę?” — wybierz „Umów następną wizytę” albo „Nie teraz”.",
      "„Nie przyszedł” oznacza nieobecność klienta. Pomyłkę cofniesz w szczegółach wizyty.",
      "„Szczegóły wizyty” otwiera pełną kartę wizyty z notatkami i przyciskiem „Odwołaj wizytę”.",
    ],
    tips: [
      "Kwota z zakończenia wizyty trafia tylko do raportów w MyHelper. To nie jest paragon — paragon wystawiasz jak zwykle w kasie fiskalnej.",
    ],
    screenshots: [
      {
        src: "/pomoc/wizyta-okno.jpg",
        alt: "Kalendarz z otwartym okienkiem wizyty: nazwa usługi, klient, status „Potwierdzona”, przyciski „Nie przyszedł” i „Zakończ wizytę” oraz link „Szczegóły wizyty”",
        caption: "Okienko wizyty po kliknięciu kafelka w kalendarzu.",
      },
    ],
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "przeciaganie",
    title: "Zmiana terminu przez przeciągnięcie",
    intro: "Przełożenie wizyty nie wymaga kasowania i wpisywania jej od nowa.",
    steps: [
      "Złap kafelek wizyty i przeciągnij go na nową godzinę, dzień albo do kolumny innej osoby.",
      "W oknie „Potwierdź zmianę terminu” sprawdź obecny i nowy termin.",
      "Zaznacz „Powiadom klienta o zmianie terminu”, jeśli klient ma dostać informację.",
      "Kliknij „Potwierdź zmianę”.",
    ],
    tips: ["Zakończonej wizyty nie przeniesiesz — możesz w niej zmienić tylko notatki."],
    link: { label: "Otwórz kalendarz", href: "/dashboard/calendar" },
  },
  {
    id: "link-do-rezerwacji",
    title: "Link do rezerwacji i kod QR",
    intro: "Adres, pod którym klienci rezerwują wizyty w Twoim salonie.",
    steps: [
      "Przejdź do „Ustawienia” → „Link do rezerwacji”.",
      "„Kopiuj” zapisuje link do schowka — wklej go w wiadomości, na Instagramie lub Facebooku.",
      "„Pobierz kod QR” zapisuje obrazek do posta, a „Pobierz SVG (do drukarni)” plik do wydruku plakatu lub wizytówki.",
      "W „Końcówka adresu” możesz zmienić koniec linku, np. na nazwę salonu, i kliknąć „Zapisz adres”.",
      "Niżej na tej samej stronie jest instrukcja dodania przycisku „Zarezerwuj” na Instagramie i Facebooku.",
    ],
    tips: [
      "Po zmianie adresu stary link i stary kod QR nadal prowadzą do Twojego salonu. Adres możesz zmienić najwyżej 5 razy.",
    ],
    screenshots: [
      {
        src: "/pomoc/ustawienia-link-rezerwacji.jpg",
        alt: "Strona „Link do rezerwacji”: link salonu z przyciskiem „Kopiuj”, kod QR z przyciskami „Pobierz kod QR” i „Pobierz SVG (do drukarni)” oraz pole „Końcówka adresu”",
        caption: "Twój link, kod QR i zmiana końcówki adresu.",
      },
    ],
    link: { label: "Otwórz link do rezerwacji", href: "/dashboard/settings/booking-link" },
  },
  {
    id: "ustawienia-sms",
    title: "Ustawienia SMS",
    intro: "Wybierz, czy i jak klienci dostają SMS-y o wizytach.",
    steps: [
      "Przejdź do „Ustawienia” → „Powiadomienia” i znajdź „SMS do klientów”.",
      "„Wyłączone” — aplikacja nie przygotowuje ani nie wysyła SMS-ów.",
      "„Z telefonu salonu” — aplikacja przygotuje treść, a Ty wyślesz ją ze swojego telefonu. Klient widzi Twój numer i może odpisać lub zadzwonić.",
      "Kliknij „Zapisz ustawienia”.",
      "Codziennie na ekranie „Dziś” sprawdź kartę „SMS do wysłania”: przy wizycie kliknij „Otwórz SMS” (albo „Kopiuj treść”), wyślij wiadomość i oznacz „Wysłane”.",
    ],
    tips: [
      "Opcja „Automatycznie przez MyHelper” jest na razie niedostępna. Ceny planów nie obejmują SMS-ów — SMS wysłany z telefonu salonu rozlicza Twój operator.",
      "Po 21:00 aplikacja podpowie, że SMS-y najlepiej wysłać po 8:00.",
    ],
    screenshots: [
      {
        src: "/pomoc/ustawienia-powiadomienia.jpg",
        alt: "Strona „Ustawienia powiadomień”: sekcja „Kanały powiadomień” z przełącznikami i wybór trybu „SMS do klientów” z zaznaczoną opcją „Z telefonu salonu”",
        caption: "Wybór trybu SMS w ustawieniach powiadomień.",
      },
    ],
    link: { label: "Otwórz ustawienia powiadomień", href: "/dashboard/settings/notifications" },
  },
  {
    id: "moduly",
    title: "Moduły",
    intro: "Włącz tylko te funkcje, których używasz — menu będzie krótsze i prostsze.",
    steps: [
      "Przejdź do „Ustawienia” → „Moduły”.",
      "Przełącz moduły, których potrzebujesz: „Magazyn”, „Rabaty i kody rabatowe”, „Lista oczekujących”, „Raporty zaawansowane”, „Bony podarunkowe”, „Powiadomienia push”.",
      "Kliknij „Zapisz ustawienia”. Nowe pozycje pojawią się w menu „Więcej”.",
    ],
    tips: [
      "Wyłączenie modułu ukrywa go z menu. Możesz go włączyć ponownie w każdej chwili.",
      "W planie Basic przy „Magazyn”, „Rabaty i kody rabatowe” i „Raporty zaawansowane” zobaczysz „W planie Pro”, a ich przełącznik jest nieaktywny. Moduł włączony w okresie próbnym możesz wyłączyć.",
    ],
    screenshots: [
      {
        src: "/pomoc/ustawienia-moduly.jpg",
        alt: "Strona „Moduły”: lista modułów z przełącznikami, m.in. „Magazyn”, „Rabaty i kody rabatowe”, „Lista oczekujących”, „Raporty zaawansowane” i „Powiadomienia push”",
        caption: "Moduły włączasz i wyłączasz przełącznikami.",
      },
    ],
    link: { label: "Otwórz moduły", href: "/dashboard/settings/modules" },
  },
  {
    id: "grafik-pracownika",
    title: "Grafik pracownika i urlopy",
    intro: "Godziny pracy decydują o tym, jakie terminy klienci zobaczą w rezerwacji online.",
    steps: [
      "Przejdź do „Ustawienia” → „Pracownicy” i przy osobie kliknij „Harmonogram”.",
      "W „Godziny pracy” przy każdym dniu wybierz „Pracujący” albo „Dzień wolny” i ustaw godziny.",
      "Kliknij „Zapisz harmonogram”.",
      "Urlop dodasz w „Urlopy i dni wolne” → „Dodaj urlop”: daty, typ i powód, potem „Potwierdź”.",
    ],
    screenshots: [
      {
        src: "/pomoc/pracownik-grafik.jpg",
        alt: "Harmonogram pracownika: sekcja „Godziny pracy” z dniami tygodnia oznaczonymi „Pracujący” i godzinami od 9:00 do 17:00",
        caption: "Godziny pracy ustawiasz osobno dla każdego dnia tygodnia.",
      },
    ],
    link: { label: "Otwórz pracowników", href: "/dashboard/employees" },
  },
  {
    id: "karta-klienta",
    title: "Karta klienta",
    intro: "Wszystko o kliencie w jednym miejscu: kontakt, nieobecności, historia wizyt i zdrowie.",
    steps: [
      "Przejdź do „Klienci” i kliknij osobę na liście.",
      "W zakładce „Profil” poprawisz dane kontaktowe — zmiany zapisuje „Zapisz zmiany”. Licznik „Nie przyszedł” pokazuje liczbę nieobecności.",
      "W „Zdrowie i preferencje” alergie wpiszesz dopiero po zaznaczeniu „Klient wyraził wyraźną zgodę na zapis informacji o zdrowiu”.",
      "W „Historia wizyt” przy każdej wizycie jest „Karta zabiegu”: receptura, zastosowane techniki i notatki.",
      "„Zablokuj rezerwację online” wyłącza temu klientowi samodzielne rezerwacje — zobaczy prośbę o telefon do salonu.",
    ],
    tips: ["Zgodę na zapis informacji o zdrowiu można cofnąć — alergie zostaną wtedy usunięte."],
    screenshots: [
      {
        src: "/pomoc/klient-karta.jpg",
        alt: "Karta klienta: licznik „Nie przyszedł”, przyciski „Usuń klienta”, „Zapisz zmiany” i „Zablokuj rezerwację online”, zakładki „Profil” i „Historia wizyt” oraz dane kontaktowe",
        caption: "Karta klienta z zakładkami „Profil” i „Historia wizyt”.",
      },
    ],
    link: { label: "Otwórz klientów", href: "/dashboard/clients" },
  },
  {
    id: "usluga-szczegoly",
    title: "Usługa ze szczegółami",
    intro: "Tu ustawisz warianty, osoby wykonujące usługę i ich ceny.",
    steps: [
      "Przejdź do „Ustawienia” → „Usługi” i kliknij usługę.",
      "W „Warianty usługi” kliknij „Dodaj wariant”, np. „Długie włosy”, i ustaw różnicę ceny oraz czasu.",
      "W „Przypisani pracownicy” zaznacz osoby, które wykonują usługę. Tylko one będą dostępne przy rezerwacji.",
      "W „Ceny indywidualne pracowników” kliknij „Ustaw cenę”, jeśli ktoś ma inną cenę niż bazowa.",
    ],
    tips: [
      "Jeśli usługi nikt nie wykonuje, zobaczysz ostrzeżenie i przycisk „Przypisz pracownika”. Bez tego klienci nie zarezerwują tej usługi.",
    ],
    screenshots: [
      {
        src: "/pomoc/usluga-szczegoly.jpg",
        alt: "Szczegóły usługi „Strzyżenie damskie”: cena bazowa i czas, sekcja „Warianty usługi” z przyciskiem „Dodaj wariant” i lista „Przypisani pracownicy” z zaznaczonymi osobami",
        caption: "Warianty i przypisani pracownicy w szczegółach usługi.",
      },
    ],
    link: { label: "Otwórz usługi", href: "/dashboard/services" },
  },
  {
    id: "raporty",
    title: "Wyniki i raporty",
    intro: "Sprawdź, jak idzie salonowi, bez liczenia w arkuszu.",
    steps: [
      "Kliknij „Wyniki” w menu. Masz tam trzy kafelki: „Raporty”, „Płatności” i „Rozliczenia”.",
      "W „Raporty” wybierz raport, np. „Przychody” albo „Popularność usług”, i ustaw zakres dat.",
      "„Skąd przyszły rezerwacje” pokazuje, z którego linku przyszli klienci, np. z Instagrama czy z plakatu.",
      "W „Rozliczenia” ustawisz domyślne stawki prowizji pracowników.",
    ],
    tips: ["Pozostałe raporty pojawią się po włączeniu modułu „Raporty zaawansowane”. Ten moduł jest w planie Pro i w okresie próbnym."],
    screenshots: [
      {
        src: "/pomoc/wyniki.jpg",
        alt: "Strona „Wyniki” z trzema kafelkami: „Raporty”, „Płatności” i „Rozliczenia”",
        caption: "Strona „Wyniki”.",
      },
      {
        src: "/pomoc/raporty.jpg",
        alt: "Lista raportów pogrupowana na „Finansowe”, „Pracownicy” i „Marketing”, m.in. „Przychody”, „Popularność pracowników” i „Skąd przyszły rezerwacje”",
        caption: "Lista raportów (z włączonym modułem „Raporty zaawansowane”).",
      },
    ],
    link: { label: "Otwórz wyniki", href: "/dashboard/results" },
  },
  {
    id: "magazyn",
    title: "Magazyn",
    intro: "Stany produktów i ostrzeżenia, gdy czegoś zaczyna brakować. Moduł włączasz w „Ustawienia” → „Moduły”. Magazyn jest w planie Pro i w okresie próbnym.",
    steps: [
      "Przejdź do Więcej → „Magazyn” i kliknij „Dodaj produkt”. Uzupełnij dane produktu, w tym obecny i minimalny stan.",
      "Gdy stan spadnie poniżej minimum, na górze pojawi się „Niski stan magazynowy” z listą produktów.",
      "W szczegółach usługi, w części „Powiązane produkty”, wskaż produkty używane przy zabiegu — po zakończeniu wizyty zejdą ze stanu.",
      "Dodatkowe materiały zużyte na konkretnej wizycie wpiszesz w jej szczegółach, w części „Użyte materiały”.",
    ],
    screenshots: [
      {
        src: "/pomoc/magazyn.jpg",
        alt: "Strona „Magazyn produktów”: przycisk „Dodaj produkt”, ostrzeżenie „Niski stan magazynowy”, liczniki produktów i tabela ze stanem, minimalnym stanem i ceną",
        caption: "Magazyn z ostrzeżeniem o niskim stanie.",
      },
    ],
    link: { label: "Otwórz magazyn", href: "/dashboard/products" },
  },
  {
    id: "lista-oczekujacych",
    title: "Lista oczekujących",
    intro: "Zapisz osoby, które czekają na wolny termin. Moduł włączasz w „Ustawienia” → „Moduły”.",
    steps: [
      "Przejdź do Więcej → „Lista oczekujących” i kliknij „Dodaj do listy”.",
      "Wybierz klienta, usługę, preferowanego pracownika i datę.",
      "Zaznacz „Klient sam poprosił o zapis na listę oczekujących i o wiadomość o zwolnionym terminie.” i zapisz.",
      "Listę filtrujesz po statusie. Wpis usuniesz, gdy klient znajdzie termin.",
    ],
    screenshots: [
      {
        src: "/pomoc/lista-oczekujacych.jpg",
        alt: "Pusta strona „Lista oczekujących” z filtrem statusu i przyciskiem „Dodaj do listy”",
        caption: "Lista oczekujących z przyciskiem „Dodaj do listy”.",
      },
    ],
    link: { label: "Otwórz listę oczekujących", href: "/dashboard/waiting-list" },
  },
  {
    id: "bony-sprzedaz",
    title: "Bony podarunkowe: oferta i sprzedaż online",
    intro:
      "Osoba kupująca zamawia bon na stronie Twojego salonu i płaci przelewem BLIK na Twój telefon. Moduł włączasz w „Ustawienia” → „Moduły”.",
    steps: [
      "W „Ustawienia” → „Dane salonu” uzupełnij nazwę salonu, pełną nazwę firmy (jak w CEIDG albo KRS), adres, NIP i e-mail kontaktowy — bez nich moduł „Bony podarunkowe” się nie włączy. Do sprzedaży online potrzebna jest też informacja o danych klientów: wpisz adres własnej klauzuli w polu „Adres informacji o przetwarzaniu danych (klauzula RODO salonu)” i kliknij „Zapisz dane salonu” albo, jeśli nie masz własnej, przeczytaj podgląd w sekcji „Informacja o danych klientów” i kliknij „Używam klauzuli przygotowanej przez MyHelper”. Administratorem danych klientów jest wtedy nadal Twój salon, a MyHelper publikuje tę informację w jego imieniu. Gdy brakuje danych, pod podglądem jest lista pól do uzupełnienia z linkami.",
      "W „Ustawienia” → „Moduły” włącz „Bony podarunkowe” i kliknij „Zapisz ustawienia”.",
      "Przejdź do „Ustawienia” → „Bony podarunkowe” i kliknij „Dodaj bon”. W oknie „Nowy bon” wybierz „Rodzaj bonu”: „Na kwotę” albo „Na usługę” — wtedy wskaż też usługę.",
      "Wpisz „Nazwa bonu”, „Cena brutto (zł)”, czyli tyle, ile zapłaci osoba kupująca, i „Stawka VAT”. Netto i VAT aplikacja policzy sama. „Ważność (miesiące)” to co najmniej 12 miesięcy. Kliknij „Zapisz bon”.",
      "Przełącznik „W ofercie” przy bonie decyduje, czy klienci mogą go kupić. „Edytuj” zmienia bon w ofercie.",
      "Na dole strony, w „Sprzedaż bonów online: numer BLIK”, wpisz „Numer telefonu BLIK”, przeczytaj zasady, zaznacz potwierdzenie i kliknij „Zapisz numer”.",
      "Nad numerem BLIK karta „Co jest potrzebne do sprzedaży online” pokazuje cztery warunki: „Numer BLIK do wpłat zapisany i potwierdzony”, „Adres klauzuli RODO salonu (https://)”, „Co najmniej jeden bon „W ofercie”” oraz „Dane sprzedawcy: nazwa salonu, pełna nazwa firmy, adres, NIP i e-mail”. Bez pełnej nazwy firmy nad listą jest baner „Uzupełnij pełną nazwę firmy, aby wznowić sprzedaż bonów”: do jej uzupełnienia nowych bonów nie sprzedasz ani online, ani w salonie, a wydane bony można dalej realizować. Przy brakującym warunku jest link, który prowadzi tam, gdzie go uzupełnisz, np. „Uzupełnij w Dane salonu”.",
      "Gdy wszystko jest gotowe, karta pokazuje „Sprzedaż bonów online jest włączona.”, a na stronie salonu pojawia się przycisk „Kup bon”. W polu „Link „Kup bon” do udostępnienia” kliknij „Kopiuj” i wyślij link klientom albo dodaj go do profilu w mediach społecznościowych.",
      "Osoba kupująca wybiera bon, podaje imię, nazwisko i e-mail (opcjonalnie imię osoby obdarowanej i dedykację) i klika „Zamawiam i płacę BLIK-iem”. Numer telefonu, kwotę i tytuł przelewu widzi na ekranie i dostaje e-mailem.",
      "Zamówienie trafia do „Czekają na wpłatę”. Gdy przelew BLIK z tym tytułem dotrze na Twój telefon, kliknij „Wpłata otrzymana”. Osoba kupująca dostanie e-mailem bon w PDF z kodem, a ważność bonu liczy się od tego dnia.",
    ],
    tips: [
      "Nie widać przycisku „Kup bon”? Sprawdź, który warunek w „Co jest potrzebne do sprzedaży online” jest niespełniony, i kliknij link obok niego.",
      "„Kopiuj” nie zadziałał? Link zostaje zaznaczony w polu — skopiuj go ręcznie.",
      "Zamówienie, którego wpłaty nie potwierdzisz w ciągu 72 godzin, wygasa samo.",
      "Informację przygotowaną przez MyHelper wycofasz w „Dane salonu” przyciskiem „Wycofaj akceptację”. Po wycofaniu albo po wygaśnięciu dostępu do MyHelper strona informacji przestaje działać, a link do niej w wysłanych już e-mailach z bonem przestaje się otwierać. Jeśli sprzedajesz bony, najpierw wpisz adres własnej klauzuli.",
      "„Anuluj” unieważnia bon. Jeśli osoba kupująca już zapłaciła, pieniądze zwracasz poza MyHelper.",
      "„Wyślij bon ponownie” wysyła bon z nowym kodem — poprzedni kod przestaje działać.",
      "Numer BLIK zobaczy każda osoba, która zamówi bon, więc najlepiej podaj numer służbowy. „Usuń numer” zatrzymuje sprzedaż online.",
    ],
    screenshots: [
      {
        src: "/pomoc/ustawienia-bony.jpg",
        alt: "Strona „Bony podarunkowe”: link „Rejestr bonów: filtr, eksport i historia”, sekcja „Sprzedane bony” z informacją o kasie fiskalnej i listą „Czekają na wpłatę”, przycisk „Dodaj bon” i dwa bony na kwotę z przełącznikiem „W ofercie” i przyciskiem „Edytuj”",
        caption: "Sprzedane bony, zamówienia czekające na wpłatę i oferta bonów.",
      },
      {
        src: "/pomoc/bony-dodaj.jpg",
        alt: "Okno „Nowy bon”: pola „Rodzaj bonu” z wybraną opcją „Na kwotę”, „Nazwa bonu”, „Cena brutto (zł)”, „Stawka VAT” 23%, „Ważność (miesiące)” 12 oraz przyciski „Anuluj” i „Zapisz bon”",
        caption: "Okno „Nowy bon”. Wpisujesz cenę brutto, netto i VAT liczą się same.",
      },
    ],
    link: { label: "Otwórz bony podarunkowe", href: "/dashboard/settings/vouchers" },
  },
  {
    id: "bony-realizacja",
    title: "Realizacja bonu i rejestr bonów",
    intro: "Przy wizycie sprawdzasz bon i odejmujesz kwotę od salda. Realizację może robić także recepcja, rejestr widzi tylko właściciel.",
    steps: [
      "Przejdź do Więcej → „Bony”. Na górze ekranu „Bony” jest realizacja bonu. W „Kod bonu” wpisz kod z bonu (albo zeskanuj kod QR czytnikiem) i kliknij „Sprawdź bon”.",
      "Zobaczysz stan bonu, saldo i datę ważności. Bonu, który czeka na wpłatę, jest przeterminowany albo anulowany, nie wykorzystasz.",
      "Bon na kwotę: w „Kwota do odjęcia (zł)” wpisz kwotę wizyty — reszta salda zostaje na kolejne wizyty. Bon na usługę wykorzystuje się w całości.",
      "W „Wizyta (opcjonalnie)” możesz powiązać bon z dzisiejszą wizytą. Kliknij „Odejmij” z kwotą na przycisku.",
      "Wszystkie bony są w „Ustawienia” → „Bony podarunkowe” → „Rejestr bonów: filtr, eksport i historia”. Filtrujesz je po „Stan bonu”, a „Szczegóły i historia” pokazuje wykorzystania.",
      "Przyciski „CSV” i „Excel” pobierają rejestr, np. dla księgowej. Eksport nie zawiera kodów bonów — bon opisuje numer z tytułu przelewu.",
    ],
    tips: [
      "Przy realizacji nad przyciskiem „Odejmij” zobaczysz podpowiedź, co z kasą fiskalną przy tym bonie.",
      "Klient sprawdzi saldo sam: na stronie rezerwacji Twojego salonu dotknie „Mam bon podarunkowy” i wpisze kod. Kwotę odejmujesz tylko Ty, w salonie.",
      "Ważność bonu przedłużysz w „Ustawienia” → „Bony podarunkowe”: przy bonie wybierz „Nowa data ważności” i kliknij „Przedłuż”.",
    ],
    screenshots: [
      {
        src: "/pomoc/bony.jpg",
        alt: "Ekran „Realizacja bonu”: pole „Kod bonu” z przykładowym kodem ABCD-EFGH-JKLM-NPQR i przycisk „Sprawdź bon”",
        caption: "Realizacja bonu: wpisz kod i kliknij „Sprawdź bon”.",
      },
      {
        src: "/pomoc/bony-rejestr.jpg",
        alt: "Strona „Rejestr bonów”: lista wyboru „Stan bonu” z opcją „Wszystkie”, przyciski „CSV” i „Excel” oraz informacja, że eksport nie zawiera kodów bonów",
        caption: "Rejestr bonów z filtrem stanu i eksportem do CSV albo Excel.",
      },
    ],
    link: { label: "Otwórz realizację bonu", href: "/dashboard/vouchers" },
  },
  {
    id: "bony-sprzedaz-salon",
    title: "Sprzedaż bonu w salonie",
    intro:
      "Bon zapłacony na miejscu (gotówką albo kartą w kasie) sprzedajesz w panelu, bez zamówienia online i bez numeru BLIK. Bon od razu jest opłacony i aktywny. Sprzedaje tylko właściciel — recepcja tej części ekranu nie widzi.",
    steps: [
      "Przejdź do Więcej → „Bony” i przewiń w dół do „Sprzedaż bonu w salonie”.",
      "W „Bon z oferty” wybierz bon z listy „Wybierz bon”. Lista pokazuje tylko bony „W ofercie”. Gdy jest pusta, zobaczysz „W ofercie nie ma bonów.” i link „Dodaj bon w ustawieniach bonów”.",
      "Dane są opcjonalne: „Imię i nazwisko osoby kupującej (opcjonalnie)”, „E-mail osoby kupującej (opcjonalnie)”, „Imię osoby obdarowanej (opcjonalnie)” i „Dedykacja na bonie (opcjonalnie)”. Imię osoby obdarowanej i dedykacja trafią na bon.",
      "Bon e-mailem: wpisz e-mail osoby kupującej i zaznacz „Wyślij bon e-mailem”. Pod adresem pojawi się przypomnienie, że trzeba poinformować tę osobę, kto i w jakim celu przetwarza jej dane. Bez zaznaczenia bon dostaniesz w PDF do druku.",
      "Przyjmij zapłatę w kasie i kliknij „Sprzedaj bon (zapłata w salonie)”. Sprzedaż zarejestruj na kasie fiskalnej jak zwykle.",
      "Zobaczysz „Bon sprzedany” i datę „Ważny do:”. Przy wysyłce e-mailem panel potwierdzi „Bon wysłany na adres …”. Bez e-maila kliknij „Pobierz PDF / Drukuj”, wydrukuj bon albo zapisz PDF i przekaż go osobie kupującej.",
      "„Sprzedaj kolejny bon” czyści formularz przed następną sprzedażą.",
    ],
    tips: [
      "Pojawiło się „Spróbuj ponownie”? Kliknij właśnie ten przycisk — powtórka nie sprzeda drugiego bonu. Nie odświeżaj strony i nie wypełniaj formularza od nowa, bo wtedy może powstać drugi bon.",
      "Po powtórce panel może pokazać „Ten bon był już sprzedany”: pierwsza próba się udała, a PDF z kodem nie jest już dostępny. Jeśli osoba kupująca nie dostała bonu, anuluj go w rejestrze bonów („Otwórz rejestr bonów”) i sprzedaj ponownie.",
      "PDF z kodem pobierzesz tylko zaraz po sprzedaży. Gdy pojawi się „Nie udało się przygotować PDF”, bon jest sprzedany i aktywny: anuluj go w rejestrze bonów i sprzedaj ponownie.",
      "Jeśli e-mail nie wyjdzie, panel pokaże „E-mail z bonem nie został wysłany.” z powodem i da „Pobierz PDF / Drukuj”.",
      "Gdy salon nie podał adresu informacji o przetwarzaniu danych, e-mail z bonem pójdzie bez niej. Przekaż tę informację w salonie albo kliknij „uzupełnij adres w Dane salonu”.",
    ],
  },
  {
    id: "asystent-ai",
    title: "Asystent AI",
    intro: "Pytaj o wyniki salonu zwykłymi słowami.",
    steps: [
      "Kliknij „Asystent AI” w menu.",
      "„Otwórz asystenta” uruchamia rozmowę — zapytaj np. o najsłabszy dzień tygodnia albo najpopularniejsze usługi.",
      "„Analizuj trendy” porównuje miesiące i tygodnie.",
      "„Zobacz zużycie” pokazuje, ile z miesięcznego limitu AI już wykorzystano. Limit odnawia się 1. dnia miesiąca.",
    ],
    tips: ["Część funkcji AI zależy od planu salonu."],
    screenshots: [
      {
        src: "/pomoc/asystent-ai.jpg",
        alt: "Strona „Asystent AI” z kafelkami „Asystent biznesowy”, „Analiza trendów”, „Rekomendacje AI” oraz „Zużycie i koszty AI”",
        caption: "Strona „Asystent AI”.",
      },
    ],
    link: { label: "Otwórz asystenta AI", href: "/dashboard/ai-assistant" },
  },
];


/** Instrukcja zakupu planu: tylko po opublikowaniu regulaminu z płatną subskrypcją. */
const MANUAL_PAID: ReadonlyArray<ManualSection> = [
  {
    id: "zakup-planu",
    title: "Zakup planu",
    intro:
      "Plan kupujesz w panelu, w okresie próbnym albo po nim — także wtedy, gdy panel jest już w trybie tylko do odczytu. Płacisz kartą, z góry za każdy miesiąc liczony od dnia zakupu.",
    steps: [
      "Najpierw uzupełnij dane do faktury: Więcej → „Ustawienia” → „Dane salonu”: „Pełna nazwa firmy (jak w CEIDG albo KRS)”, „NIP” i „Adres”, potem „Zapisz dane salonu”. Bez nich zakup się nie rozpocznie, a panel napisze, czego brakuje.",
      "Przejdź do Więcej → „Subskrypcja” i wybierz plan: Basic albo Pro. Pod wyborem widzisz cenę brutto wybranego planu, a obok cenę netto i VAT.",
      "Zaznacz pole „Akceptuję regulamin…” i kliknij „Wykup subskrypcję”.",
      "Otworzy się strona płatności Stripe. Wpisz dane karty i zapłać — po płatności wrócisz do panelu.",
    ],
    tips: [
      "Zaznaczając pole zgody, akceptujesz cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności. Bez zaznaczenia przycisk zakupu jest nieaktywny, a po zmianie planu zaznaczasz zgodę od nowa.",
      "Kupując plan w trakcie okresu próbnego, płacisz od razu, a niewykorzystane dni okresu próbnego przepadają.",
      "Plan Basic kupisz, gdy salon ma najwyżej 2 aktywne osoby przyjmujące klientów. Jeśli dodasz osobę w trakcie płatności, plan zacznie działać, ale kolejnej osoby nie dodasz, dopóki masz ich 2 lub więcej.",
      "Jeśli pod zgodą na regulamin pojawi się pole „Akceptuję umowę powierzenia…”, zaznacz je przed zakupem.",
      "Nigdy nie prosimy o dane karty. Wpisujesz je tylko na stronie płatności Stripe.",
      "Po anulowaniu subskrypcji plan kupisz ponownie w tym samym miejscu. Jeśli zamiast zakupu widzisz „Nowy zakup będzie możliwy po …”, plan kupisz po tej dacie.",
    ],
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
];

/**
 * Instrukcja obsługi w wersji przed publikacją wersji płatnej albo po niej.
 * Domyślnie według `PAID_TERMS_PUBLISHED`; parametr służy testom obu wersji.
 */
export function helpManual(
  paidTermsPublished: boolean = PAID_TERMS_PUBLISHED
): ReadonlyArray<ManualSection> {
  return paidTermsPublished ? [...MANUAL_ALWAYS, ...MANUAL_PAID] : MANUAL_ALWAYS;
}

/** Instrukcja obsługi dla bieżącej wartości `PAID_TERMS_PUBLISHED`. */
export const MANUAL: ReadonlyArray<ManualSection> = helpManual();

/** Pytania aktualne niezależnie od publikacji wersji płatnej. */
const FAQ_ALWAYS: ReadonlyArray<FaqItem> = [
  {
    question: "Dlaczego klienci nie widzą wolnych terminów w rezerwacji online?",
    answer:
      "Najczęściej brakuje jednego z trzech ustawień: grafiku pracownika („Harmonogram”), przypisania osoby do usługi („Przypisani pracownicy” w szczegółach usługi) albo danych salonu (adres i telefon). Sprawdź też, czy ten czas nie jest zablokowany w kalendarzu.",
  },
  {
    question: "Klient mówi, że nie może zarezerwować wizyty online, choć są wolne terminy. Dlaczego?",
    answer:
      "Sprawdź jego kartę w „Klienci”. Jeśli widzisz baner blokady, rezerwacja online jest dla niego wyłączona — ręcznie albo automatycznie, po liczbie nieobecności ustawionej w „Dane salonu” → „Automatyczna blokada rezerwacji online”. Taki klient widzi prośbę o telefon do salonu. Blokadę zdejmuje właściciel salonu w karcie klienta przyciskiem „Odblokuj”.",
    link: { label: "Otwórz klientów", href: "/dashboard/clients" },
  },
  {
    question: "Czy klient musi zakładać konto, żeby zarezerwować wizytę?",
    answer:
      "Nie. Klient otwiera link albo skanuje kod QR, wybiera usługę i termin, i rezerwuje bez zakładania konta.",
  },
  {
    question: "Czy mogę zmienić link do rezerwacji, gdy kod QR jest już wydrukowany?",
    answer:
      "Tak. Po zmianie końcówki adresu stary link i stary kod QR dalej prowadzą do Twojego salonu. Adres możesz zmienić najwyżej 5 razy.",
  },
  {
    question: "Czy kwota wpisana przy zakończeniu wizyty to paragon?",
    answer:
      "Nie. Kwota trafia tylko do raportów w MyHelper. Paragon wystawiasz jak zwykle w kasie fiskalnej.",
    screen: "/dashboard/calendar",
  },
  {
    question: "Czy mogę pobierać zadatki za wizyty?",
    answer:
      "Na razie nie. Zadatki są obecnie niedostępne: rezerwacja przez MyHelper nie wymaga wpłaty i nie pokazuje klientowi danych do przelewu. Zadatki włączymy dopiero zmianą regulaminu, o której dowiesz się e-mailem.",
  },
  {
    question: "Czy SMS-y mogą wychodzić automatycznie, bez mojego klikania?",
    answer:
      "Na razie nie. Automatyczną wysyłkę uruchomimy dopiero zmianą regulaminu, która poda jej koszt — dowiesz się o niej e-mailem z wyprzedzeniem. Dziś przypomnienia wysyłasz z telefonu salonu: aplikacja przygotowuje treść na ekranie „Dziś”, a SMS rozlicza Twój operator.",
    link: { label: "Otwórz ustawienia powiadomień", href: "/dashboard/settings/notifications" },
  },
  {
    question: "Nie widzę w menu magazynu, promocji ani listy oczekujących. Co zrobić?",
    answer:
      "Te funkcje są domyślnie ukryte. Włącz je w „Ustawienia” → „Moduły” i kliknij „Zapisz ustawienia” — pojawią się w menu „Więcej”. Magazyn i promocje są w planie Pro i w okresie próbnym. W planie Basic w ich miejscu zobaczysz kartę „Dostępne w planie Pro”.",
  },
  {
    question: "Jak rozliczyć bon na kasie fiskalnej i w VAT?",
    answer:
      "Panel pokazuje przy sprzedanych bonach: „Sprzedaż bonu rejestrujesz na kasie fiskalnej zgodnie z zasadami VAT. Rodzaj bonu podajemy pomocniczo; w razie wątpliwości zapytaj księgową.” Przy realizacji bonu zobaczysz podpowiedź dla tego konkretnego bonu. Szczegóły ustal z księgową — rejestr bonów wyeksportujesz dla niej do CSV albo Excel.",
  },
  {
    question: "Czy mogę sprzedać bon na miejscu w salonie?",
    answer:
      "Tak. Przejdź do Więcej → „Bony”, w „Sprzedaż bonu w salonie” wybierz bon w „Bon z oferty”, przyjmij zapłatę w kasie i kliknij „Sprzedaj bon (zapłata w salonie)”. Bon wyślesz e-mailem („Wyślij bon e-mailem”) albo wydrukujesz przez „Pobierz PDF / Drukuj”. Numer BLIK do tego nie jest potrzebny. Sprzedaje tylko właściciel.",
  },
  {
    question: "Dlaczego bon nie jest jeszcze w sprzedaży online?",
    answer:
      "Otwórz „Ustawienia” → „Bony podarunkowe” i sprawdź kartę „Co jest potrzebne do sprzedaży online”. Brakujący warunek jest oznaczony, a link obok prowadzi tam, gdzie go uzupełnisz: numer BLIK, adres klauzuli RODO salonu, dane sprzedawcy albo bon „W ofercie”. Pojedynczy bon jest w sprzedaży tylko wtedy, gdy ma włączony przełącznik „W ofercie”. Gdy karta pokazuje „Sprzedaż bonów online nie jest jeszcze dostępna w MyHelper.”, MyHelper jeszcze jej nie uruchomił — bony sprzedasz na miejscu w salonie.",
  },
  {
    question: "Czy mogę prowadzić salon z telefonu?",
    answer:
      "Tak. Panel działa w przeglądarce telefonu, a możesz też dodać go do ekranu telefonu jak aplikację, bez sklepu z aplikacjami. Android (Chrome): dymek „Zainstaluj MyHelper” albo w menu przeglądarki „Zainstaluj aplikację”. iPhone (Safari): „Udostępnij”, potem „Do ekranu początkowego”.",
    screen: "/dashboard",
  },
  {
    question: "Gdzie dodać zdjęcia moich prac?",
    answer:
      "W Więcej → „Galeria” przyciskiem „Dodaj zdjęcie”. Zdjęcie połączysz z usługą i pracownikiem, a klienci zobaczą je na stronie Twojego salonu. Zdjęcie, na którym widać klienta, publikuj tylko za jego zgodą.",
    link: { label: "Otwórz galerię", href: "/dashboard/gallery" },
  },
  {
    question: "Co widzi pracownik, który loguje się do panelu?",
    answer:
      "Pracownik: „Dziś”, kalendarz i galeria. Recepcja: „Dziś”, kalendarz, klienci, ręczna rezerwacja i realizacja bonu. Każdy widzi też „Pomoc” z instrukcjami do swoich ekranów. Ustawienia salonu i wyniki są tylko dla właściciela.",
    screen: "/dashboard",
  },
];

/**
 * Okres próbny w pilotażu: dopóki nie ma wersji płatnej, nie pobieramy opłat,
 * a dalszy dostęp ustala się przez kontakt. Po publikacji zastępuje go wpis
 * z `FAQ_PAID`.
 */
const FAQ_PILOT: ReadonlyArray<FaqItem> = [
  {
    question: "Ile trwa okres próbny i co będzie po nim?",
    answer: `Okres próbny trwa 14 dni i jest bezpłatny. Po jego końcu panel przechodzi w tryb tylko do odczytu: dane salonu zostają i możesz je przeglądać, ale dodawanie i zmiany są wstrzymane. W czasie pilotażu nie pobieramy opłat. Jeśli chcesz dalej korzystać z MyHelper, napisz na ${SUPPORT_CONTACT}.`,
  },
];

/** Pytania o cenę, zakup, fakturę i płatności: tylko po opublikowaniu regulaminu z płatną subskrypcją. */
const FAQ_PAID: ReadonlyArray<FaqItem> = [
  {
    question: "Ile kosztuje MyHelper?",
    answer:
      "Plan Basic kosztuje 49 zł netto miesięcznie, a plan Pro 79 zł netto miesięcznie. Kwotę brutto z VAT zobaczysz w Więcej → „Subskrypcja” i w cenniku. Basic obejmuje najwyżej 2 osoby przyjmujące klientów i raporty podstawowe, bez magazynu, rabatów i raportów zaawansowanych. Pro ma wszystko z planu Basic, bez limitu osób, oraz magazyn, rabaty i kody rabatowe, raporty zaawansowane, asystenta AI, analizę trendów, rekomendacje i podsumowanie wizyty. Ceny planów nie obejmują SMS-ów.",
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
  {
    question: "Ile trwa okres próbny i co będzie po nim?",
    answer:
      "Okres próbny trwa 14 dni i jest bezpłatny — nic nie płacisz, dopóki sam nie kupisz planu. W okresie próbnym masz funkcje planu Pro bez limitu osób, a funkcje AI jak w planie Basic. Jeśli nie kupisz planu, po 14 dniach panel przejdzie w tryb tylko do odczytu: dane salonu zostają i możesz je przeglądać (magazyn, rabaty i raporty zaawansowane są wtedy ukryte), ale dodawanie i zmiany są wstrzymane, a klienci nie zarezerwują wizyty online. Plan kupisz także wtedy, w Więcej → „Subskrypcja”.",
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
  {
    question: "Jak zrezygnować z subskrypcji?",
    answer: `W Więcej → „Subskrypcja” kliknij „Anuluj subskrypcję”, a w oknie „Tak, anuluj subskrypcję”. Subskrypcja skończy się z końcem opłaconego miesiąca i kolejnych opłat nie pobierzemy. Do tego dnia masz pełny dostęp, potem panel przejdzie w tryb tylko do odczytu, a dane salonu zostaną. Rezygnacja nie zamyka konta salonu — jeśli chcesz rozwiązać umowę, napisz na ${SUPPORT_CONTACT}.`,
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
  {
    question: "Gdzie znajdę fakturę za plan?",
    answer:
      "Za każdą opłatę wystawiamy fakturę VAT na dane z „Dane salonu” i wysyłamy ją e-mailem na adres konta właściciela. W Więcej → „Subskrypcja” → „Zobacz historię” widzisz płatności i pobierzesz potwierdzenie, ale potwierdzenie płatności nie jest fakturą.",
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
  {
    question: "Płatność za plan się nie udała. Co teraz?",
    answer: `Przy planie zobaczysz status „Zaległa płatność”, a na adres konta właściciela przyjdzie e-mail z przyciskiem „Opłać fakturę”: zaległą fakturę opłacisz w nim inną kartą na stronie płatności Stripe. Masz 7 dni na zapłatę i przez ten czas działa pełny dostęp. Potem panel przejdzie w tryb tylko do odczytu, a dane salonu zostaną. Pełny dostęp wraca po opłaceniu planu. Karty do kolejnych płatności nie zmienisz w panelu — napisz na ${SUPPORT_CONTACT}, a pomożemy.`,
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
  {
    question: "Jak zmienić plan z Basic na Pro albo z Pro na Basic?",
    answer: `Przed zakupem wybierasz plan sam: w Więcej → „Subskrypcja” zaznacz Basic albo Pro i dopiero potem kliknij „Wykup subskrypcję”. Po zakupie napisz na ${SUPPORT_CONTACT}. Przed zmianą wyślemy Ci e-mail z nową ceną i datą — plan zmienimy dopiero po Twojej zgodzie, od kolejnego okresu rozliczeniowego, bez dopłat i bez zwrotu za bieżący miesiąc. Plan Basic kupisz albo włączysz, gdy salon ma najwyżej 2 aktywne osoby przyjmujące klientów. Inaczej najpierw dezaktywuj nadmiarowe osoby w „Pracownicy”. Po przejściu na Basic magazyn, rabaty i raporty zaawansowane znikają z panelu, a kody rabatowe przestają działać. Dane zostają i wracają po przejściu na Pro.`,
    link: { label: "Otwórz subskrypcję", href: "/dashboard/subscription" },
  },
];

/**
 * Najczęstsze pytania w wersji przed publikacją wersji płatnej albo po niej.
 * Domyślnie według `PAID_TERMS_PUBLISHED`; parametr służy testom obu wersji.
 */
export function helpFaq(paidTermsPublished: boolean = PAID_TERMS_PUBLISHED): ReadonlyArray<FaqItem> {
  return [...FAQ_ALWAYS, ...(paidTermsPublished ? FAQ_PAID : FAQ_PILOT)];
}

/** Najczęstsze pytania dla bieżącej wartości `PAID_TERMS_PUBLISHED`. */
export const FAQ: ReadonlyArray<FaqItem> = helpFaq();

/**
 * Znacznik wersji treści zapisywany w polu „Keywords” metadanych PDF instrukcji
 * (`scripts/pomoc-pdf.ts`). PDF jest plikiem statycznym, więc test porównuje
 * ten znacznik z bieżącym `PAID_TERMS_PUBLISHED` i `PLAN_TIERS_ENFORCED`
 * (treść opisuje zakres planów Basic i Pro): zmiana którejś flagi bez
 * `pnpm pomoc:pdf` nie przejdzie testów.
 */
export function helpPdfVersionKeyword(
  paidTermsPublished: boolean = PAID_TERMS_PUBLISHED,
  planTiersEnforced: boolean = PLAN_TIERS_ENFORCED,
): string {
  return `myhelper-paid-terms-${paidTermsPublished ? "true" : "false"}-plan-tiers-${planTiersEnforced ? "true" : "false"}`;
}
