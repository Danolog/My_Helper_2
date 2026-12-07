/**
 * Teksty kreatora zakładania salonu 4.0 (spec 1.1, aneks A). Jedno miejsce
 * tekstów kreatora: komponenty nie wpisują własnych zdań ani warunków
 * „klientki / klienci” — biorą je stąd.
 *
 * Formy neutralne (Z2). Jedyny wariant zależny od branży: dla Barbera
 * „klientki/klientek” → „klienci/klientów” (decyzja Sophii, spec sekcja 10).
 * Kolejne ekrany dopisują swoje zdania tutaj, przez
 * `audienceWords`, bez warunków rozsianych po komponentach.
 *
 * Zdania oznaczone „zaakceptowane: Mila, recenzja PR #712” nie mają numeru w
 * aneksie A (komunikaty błędów pól ekranu 1, licznik nad przyciskiem i
 * podpowiedź przy adresie).
 */
import { DURATION_STEP_MINUTES, MAX_SELECTED_SERVICES, type ImportDurationNote } from "@/lib/onboarding/wizard-services";
import type { SalonIndustryType } from "@/lib/salon-industry";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/**
 * „Potrzebuję pomocy” (Z6): cel nieustalony (decyzja Olivera), do tego czasu
 * link jest ukryty. Zmiana na `true` dopiero razem z panelem pomocy.
 */
export const WIZARD_HELP_LINK_VISIBLE = false;

/** Liczba kroków w pasku postępu (Z4: ekran 4 nie jest krokiem). */
export const WIZARD_STEP_COUNT = 3;

export type WizardStep = 1 | 2 | 3 | 4;

/** P1 — etykiety kroków paska postępu. */
const STEP_NAMES: Record<Exclude<WizardStep, 4>, string> = {
  1: "Twój salon",
  2: "Godziny",
  3: "Usługi",
};

/** P1 — tekst paska postępu; ekran 4: „Gotowe — wszystkie kroki za Tobą”. */
export function wizardProgressLabel(step: WizardStep): string {
  if (step === 4) return "Gotowe — wszystkie kroki za Tobą";
  return `Krok ${step} z ${WIZARD_STEP_COUNT} · ${STEP_NAMES[step]}`;
}

/** P2 — nagłówek kreatora. */
export const WIZARD_HEADER = {
  back: "Wstecz",
  help: "Potrzebuję pomocy",
} as const;

/** Słowa o klientach salonu zależne od branży (Z2). */
export interface AudienceWords {
  /** Mianownik, wielka litera: „Klientki” / „Klienci”. */
  Nom: string;
  /** Mianownik: „klientki” / „klienci”. */
  nom: string;
  /** Dopełniacz: „klientek” / „klientów”. */
  gen: string;
  /** Celownik: „klientkom” / „klientom”. */
  dat: string;
  /** Liczba pojedyncza (ekran 4): „klientka” / „klient”. */
  one: string;
  /** „same” / „sami” (4.2: „umówią się … same”). */
  selves: string;
  /** Biernik zaimka (link importu): „je” / „ich”. */
  them: string;
  /** „mogły” / „mogli” (3.12: „Żeby klientki mogły się umówić”). */
  could: string;
}

const FEMALE_AUDIENCE: AudienceWords = {
  Nom: "Klientki",
  nom: "klientki",
  gen: "klientek",
  dat: "klientkom",
  one: "klientka",
  selves: "same",
  them: "je",
  could: "mogły",
};
const MALE_AUDIENCE: AudienceWords = {
  Nom: "Klienci",
  nom: "klienci",
  gen: "klientów",
  dat: "klientom",
  one: "klient",
  selves: "sami",
  them: "ich",
  could: "mogli",
};

/** Barber → „klienci”; każda inna branża i „Inne” (`null`) → „klientki”. */
export function audienceWords(industryType: SalonIndustryType | null | undefined): AudienceWords {
  return industryType === "barbershop" ? MALE_AUDIENCE : FEMALE_AUDIENCE;
}

/** Przykładowy adres wizytówki w podpowiedzi nazwy (1.3). */
export const SALON_SLUG_EXAMPLE = "studio-paznokci-ania";

/** Ekran 1 — „Twój salon” (aneks A, 1.1–1.12). */
export const SETUP_SCREEN_COPY = {
  title: "Załóżmy Twój salon",
  subtitle: "To zajmie kilka minut. Wszystko zmienisz później w ustawieniach.",
  nameLabel: "Nazwa salonu",
  /** 1.3 — `host` bez protokołu, np. „myhelper.pl”. */
  nameHint: (host: string) => `Z nazwy powstanie adres Twojej wizytówki, np. ${host}/s/${SALON_SLUG_EXAMPLE}`,
  industryLegend: "Czym się zajmujesz?",
  phoneLabel: "Telefon salonu",
  phonePlaceholder: "np. 600 100 200",
  /** 1.5 — telefon jest na wizytówce (sprawdzone przez Leo, `SalonVisitPanel.tsx`). */
  phoneHint: (industryType: SalonIndustryType | null | undefined) =>
    `${audienceWords(industryType).Nom} zobaczą go na wizytówce.`,
  addressLabel: "Adres (nieobowiązkowy)",
  addressPlaceholder: "ulica, numer, miasto",
  /** zaakceptowane: Mila, recenzja PR #712 (R-W2b) — adres jest na wizytówce, ten sam wzór co przy telefonie. */
  addressHint: (industryType: SalonIndustryType | null | undefined) =>
    `${audienceWords(industryType).Nom} zobaczą go na wizytówce.`,
  noPremises: "Nie mam lokalu — przyjmuję w domu albo dojeżdżam",
  cityLabel: "Miasto (nieobowiązkowe)",
  cityPlaceholder: "np. Szczecin",
  cityHint: "Widoczne na wizytówce salonu.",
  submit: "Zakładam salon",
  submitting: "Zakładam…",
  /** 1.11 — 503 `LOCK_BUSY`. */
  lockBusy: "Zakładanie trwa. Spróbuj za chwilę.",
  retry: "Spróbuj ponownie",
  /** 2.8 — brak połączenia (ten sam tekst na wszystkich ekranach). */
  offline: "Brak połączenia. Twoje dane są na ekranie — spróbuj ponownie.",
  clientPortalLink: "Jestem klientem — przejdź do portalu klienta",
  // zaakceptowane: Mila, recenzja PR #712 — komunikaty pól ekranu 1 bez numeru w aneksie A.
  industryRequired: "Wybierz, czym się zajmujesz.",
  phoneRequired: "Podaj telefon salonu.",
  /** 1.8 — kod polecenia albo partnera. */
  codeToggle: "Masz kod polecenia albo partnera?",
  codeLabel: "Kod polecenia albo partnera (nieobowiązkowy)",
  codeHintFromLink: "Kod z linku polecającego. Możesz go zmienić.",
  codeInvalid: "Kod może mieć do 64 znaków: litery bez polskich znaków, cyfry, kropkę, myślnik albo podkreślenie.",
  /** 404 (plan nieaktywny), 500 i inne nieznane odpowiedzi — z kontaktem. */
  genericError: `Nie udało się założyć salonu. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
} as const;

/** Polska odmiana „pole”: 1 pole, 2–4 pola, 5+ pól (12–14 → pól). */
function fieldsWord(count: number): string {
  if (count === 1) return "pole";
  const lastDigit = count % 10;
  const lastTwo = count % 100;
  if (lastDigit >= 2 && lastDigit <= 4 && (lastTwo < 12 || lastTwo > 14)) return "pola";
  return "pól";
}

/** zaakceptowane: Mila, recenzja PR #712. Licznik błędów nad przyciskiem ekranu 1 (Z1, `role="status"`). */
export function setupErrorCounter(count: number): string {
  return `Popraw ${count} ${fieldsWord(count)}, żeby założyć salon.`;
}

/** Skróty dni w wierszach ekranu 2 (makieta), indeks = dzień API (0 = niedziela). */
export const DAY_SHORT_NAMES = ["Nd", "Pn", "Wt", "Śr", "Cz", "Pt", "Sb"] as const;

/** Ekran 2 — „Kiedy przyjmujesz?” (aneks A, 2.1–2.9). */
export const HOURS_SCREEN_COPY = {
  title: "Kiedy przyjmujesz?",
  subtitle: "Tak zwykle wygląda tydzień w salonie. Popraw to, co się nie zgadza.",
  /** 2.3 — osoba. */
  personLabel: "Przyjmuje",
  personChange: "Zmień",
  firstNameLabel: "Twoje imię",
  lastNameLabel: "Nazwisko",
  lastNameHint: "Wystarczy pierwsza litera",
  /** Etykieta listy dni (makieta: `aria-label` listy). */
  weekLabel: "Godziny pracy",
  /** Przełącznik dnia z pełną nazwą dnia (makieta). */
  dayWorks: (day: string) => `${day} — pracuję`,
  dayFrom: (day: string) => `${day}, od`,
  dayTo: (day: string) => `${day}, do`,
  /** 2.4 */
  dayOff: "Wolne",
  /** 2.5 */
  copyMonday: "Skopiuj poniedziałek na pozostałe dni pracy",
  /** 2.6 */
  moreStaff: "Masz w salonie więcej osób? Dodasz je później w zakładce Zespół.",
  /** 2.7 */
  skip: "Ustawię później",
  next: "Dalej",
  exitToPanel: "Przejdę do panelu",
  /** 2.8 */
  offline: SETUP_SCREEN_COPY.offline,
  /** 2.9 — ekran 2 zamiast „Wstecz”. */
  changeSalonData: "Zmień dane salonu",
  /** Tekst dla czytnika przy ładowaniu (makieta, stan „Ładowanie kroku”). */
  loading: "Wczytujemy Twoje godziny…",
  // zaakceptowane: Mila, recenzja PR #714 — zdania bez numeru w aneksie A
  // (komunikaty błędów, stan zapisu, błąd wczytania), ten sam wzór co ekran 1.
  saving: "Zapisuję…",
  endNotAfterStart: "Ustaw koniec pracy po godzinie rozpoczęcia.",
  noWorkingDay: "Zaznacz co najmniej jeden dzień pracy.",
  firstNameRequired: "Podaj swoje imię.",
  lastNameRequired: "Podaj nazwisko.",
  loadError: `Nie udało się wczytać Twoich godzin. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
  saveError: `Nie udało się zapisać godzin. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
  sessionExpired: "Sesja wygasła. Zaloguj się ponownie i ustaw godziny jeszcze raz.",
  retry: "Spróbuj ponownie",
} as const;

/** zaakceptowane: Mila, recenzja PR #714 (wzór licznika ekranu 1). Licznik błędów nad przyciskami ekranu 2. */
export function hoursErrorCounter(count: number): string {
  return `Popraw ${count} ${fieldsWord(count)}, żeby zapisać godziny.`;
}

/** Ekran 3 — „Co oferujesz?” (aneks A, 3.1–3.12; bez „Zdjęcie cennika”). */
export const SERVICES_SCREEN_COPY = {
  title: "Co oferujesz?",
  /** 3.2 — droga „Z listy”. */
  subtitleList: "Wybierz usługi i wpisz swoje ceny. Czas to podpowiedź — popraw, jeśli trzeba.",
  /** 3.3 — droga „Ręcznie”. */
  subtitleManual: (industryType: SalonIndustryType | null | undefined) =>
    `Wpisz usługi, na które ${audienceWords(industryType).nom} mogą się umawiać. Wystarczy jedna — resztę dodasz później.`,
  /** 3.4 — bez „Zdjęcie cennika” (wycięte z 4.0). */
  modeList: "Z listy",
  modeManual: "Ręcznie",
  /** 3.5 */
  nameLabel: "Nazwa usługi",
  priceLabel: "Cena",
  currency: "zł",
  durationOption: (minutes: number) => `${minutes} min`,
  /** 3.6 */
  priceRequired: (industryType: SalonIndustryType | null | undefined) =>
    `Wpisz cenę — ${audienceWords(industryType).nom} zobaczą ją przy rezerwacji.`,
  /** 3.8 — 0 zł. */
  zeroQuestion: "Ta usługa będzie bezpłatna. Na pewno?",
  zeroChange: "Zmień cenę",
  zeroConfirm: "Tak, bezpłatna",
  /** 3.9 */
  addOwn: "+ Dodaj własną usługę",
  addAnother: "+ Dodaj kolejną usługę",
  /** 3.10 */
  submit: (count: number) => `Dodaj usługi (${count})`,
  /** 3.11 — przy zapisanym wierszu. */
  savedBadge: "zapisana",
  retry: (count: number) => `Spróbuj ponownie (${count})`,
  /** 3.12 */
  hoursMissing: (industryType: SalonIndustryType | null | undefined) => {
    const a = audienceWords(industryType);
    return `Żeby ${a.nom} ${a.could} się umówić, potrzebne są też Twoje godziny.`;
  },
  setHours: "Ustaw godziny",
  exitToPanel: HOURS_SCREEN_COPY.exitToPanel,
  retryLoad: HOURS_SCREEN_COPY.retry,
  /** 2.7 — salon ma już usługi i nie zaznaczył nowych: przejście bez zapisu. */
  next: HOURS_SCREEN_COPY.next,
  /** 2.8 */
  offline: SETUP_SCREEN_COPY.offline,
  // Z makiety Mili (ekran 3a), bez numeru w aneksie A. zaakceptowane: Mila, recenzja PR #719.
  modeLegend: "Jak dodać usługi",
  rowSelect: (name: string) => `Dodaj: ${name.trim() || "nowa usługa"}`,
  rowDuration: (name: string) => `Czas: ${name.trim() || "nowa usługa"}`,
  rowPrice: (name: string) => `Cena: ${name.trim() || "nowa usługa"}`,
  // zaakceptowane: Mila, recenzja PR #719 — zdania bez numeru w aneksie A (wzór ekranu 2).
  loading: "Wczytujemy usługi…",
  loadError: `Nie udało się wczytać usług. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
  saving: "Zapisuję…",
  nameRequired: "Podaj nazwę usługi.",
  priceInvalid: "Wpisz cenę liczbą, np. 120 albo 120,50.",
  limitReached: `Naraz możesz dodać najwyżej ${MAX_SELECTED_SERVICES} usług. Resztę dodasz później w panelu.`,
  saveError: `Nie udało się zapisać usług. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
  sessionExpired: "Sesja wygasła. Zaloguj się ponownie i dodaj usługi jeszcze raz.",
  // Droga „Z Twojego cennika” (usługi z darmowego generatora cennika) — teksty
  // spoza aneksu A, do recenzji treści.
  modeImport: "Z Twojego cennika",
  subtitleImport: "To usługi z Twojego cennika. Sprawdź ceny i czas, a to, czego nie chcesz dodać, odznacz.",
  importDiscard: "Nie używaj tego cennika",
  /** Informacja przy wierszu, którego czas zmienił się przy przeniesieniu. */
  importNote: (note: ImportDurationNote, duration: number) => {
    if (note.change === "missing" || note.from === null) {
      return `W cenniku nie było czasu — przyjęliśmy ${duration} min. Popraw, jeśli trzeba.`;
    }
    if (note.change === "capped") {
      return `W cenniku ${note.from} min. Najdłuższy czas tutaj to ${duration} min — popraw, jeśli trzeba.`;
    }
    return `W cenniku ${note.from} min. Tutaj czas ustawia się co ${DURATION_STEP_MINUTES} min — przyjęliśmy ${duration} min.`;
  },
} as const;

/** 3.7 — licznik nad przyciskiem: usługi bez ceny. */
export function servicesMissingPriceCounter(count: number): string {
  if (count === 1) return "Uzupełnij cenę w 1 usłudze, żeby zapisać.";
  return `Uzupełnij cenę w ${count} usługach albo je odznacz.`;
}

/** 3.7 — licznik przy braku zaznaczonych usług. */
export const SERVICES_NONE_SELECTED = "Zaznacz co najmniej jedną usługę.";

/** zaakceptowane: Mila, recenzja PR #719 (wzór licznika ekranów 1 i 2). Pozostałe błędy pól ekranu 3. */
export function servicesErrorCounter(count: number): string {
  return `Popraw ${count} ${fieldsWord(count)}, żeby zapisać usługi.`;
}

/** „1 usługi” / „N usług” (dopełniacz po „z”). */
function servicesGenitive(count: number): string {
  return count === 1 ? "usługi" : "usług";
}

/**
 * 3.11 — zapis częściowy. Jedna brakująca: tekst z aneksu A. Kilka
 * brakujących: druga część — zaakceptowane: Mila, recenzja PR #719.
 */
export function servicesPartialSave(saved: number, total: number, missingNames: readonly string[]): {
  summary: string;
  detail: string;
} {
  const quoted = missingNames.map((name) => `„${name}”`).join(", ");
  return {
    summary: `Zapisano ${saved} z ${total} ${servicesGenitive(total)}.`,
    detail:
      missingNames.length === 1
        ? `Brakuje ${quoted}. Spróbuj ponownie — wyślemy tylko tę jedną.`
        : // zaakceptowane: Mila, recenzja PR #719 — wariant dla kilku brakujących usług.
          `Brakuje ${quoted}. Spróbuj ponownie — wyślemy tylko te ${missingNames.length}.`,
  };
}

/** zaakceptowane: Mila, recenzja PR #719. Powłoka `/dashboard/start` przed wyborem ekranu (tekst dla czytnika). */
export const WIZARD_LOADING = "Wczytujemy kreator…";

/** Ekran 4 — „Gotowe” (aneks A, 4.1–4.8, G1–G4). */
export const READY_SCREEN_COPY = {
  title: "Twój salon jest gotowy na rezerwacje",
  /** 4.2 */
  subtitle: (industryType: SalonIndustryType | null | undefined) => {
    const a = audienceWords(industryType);
    return `To Twój link. ${a.Nom} umówią się przez niego ${a.selves}, o każdej porze.`;
  },
  /** 4.3 */
  linkLabel: "Twój link do rezerwacji",
  /** 4.4 */
  copy: "Kopiuj link",
  copied: "Skopiowano ✓",
  share: "Udostępnij",
  downloadQr: "Pobierz kod QR",
  /** 4.4 — bez strzałki „↗” (ikona obok, ukryta przed czytnikiem). */
  preview: (industryType: SalonIndustryType | null | undefined) =>
    `Zobacz, co widzi ${audienceWords(industryType).one}`,
  goToPanel: "Przejdź do panelu",
  /** 4.5 */
  guidesTitle: (industryType: SalonIndustryType | null | undefined) =>
    `Wklej link tam, gdzie szukają Cię ${audienceWords(industryType).nom}`,
  /** 4.6 — tytuły; kroki z `SOCIAL_GUIDES`. */
  instagramTitle: "Instagram — przycisk „Zarezerwuj”",
  facebookTitle: "Facebook — przycisk „Zarezerwuj”",
  /** G1–G4 */
  googleTitle: "Wizytówka Google — link do rezerwacji",
  googleSteps: (industryType: SalonIndustryType | null | undefined): readonly string[] => [
    "Zaloguj się w Google na konto, które zarządza wizytówką salonu, i wyszukaj nazwę salonu w Google lub w Mapach Google.",
    "Otwórz edycję wizytówki i znajdź pole na link do rezerwacji albo umawiania wizyt.",
    `Wklej swój link i zapisz. Google może potrzebować kilku dni, zanim pokaże przycisk ${audienceWords(industryType).dat}.`,
  ],
  googleNoProfile: "Nie masz jeszcze wizytówki? Załóż ją bezpłatnie w Google — szukaj hasła „Profil Firmy w Google”.",
  /** 4.7 */
  closing: (industryType: SalonIndustryType | null | undefined) =>
    `Gdy ${audienceWords(industryType).one} umówi się przez link, zobaczysz wizytę na ekranie Dziś.`,
  /** 4.8 */
  hoursSkipped: (industryType: SalonIndustryType | null | undefined) =>
    `${audienceWords(industryType).Nom} zobaczą link, ale nie zobaczą wolnych terminów, dopóki nie ustawisz godzin.`,
  setHours: "Ustaw godziny",
  /** Link importu (spec sekcja 3, ekran 4; tylko przy włączonym imporcie). */
  importClients: (industryType: SalonIndustryType | null | undefined) => {
    const a = audienceWords(industryType);
    return `Masz listę ${a.gen}? Zaproś ${a.them}`;
  },
  // zaakceptowane: Mila, recenzja PR #714 — zdania bez numeru w aneksie A.
  loading: "Wczytujemy Twój link…",
  loadError: `Nie udało się wczytać Twojego linku. Spróbuj ponownie albo napisz na ${SUPPORT_CONTACT}.`,
  retry: "Spróbuj ponownie",
  /** Ten sam tekst co na stronie „Link do rezerwacji” w ustawieniach. */
  copyFailed: "Nie udało się skopiować. Zaznacz link i skopiuj go ręcznie.",
} as const;

/** Salon demo na `/dashboard/start` (spec sekcja 4). */
export const WIZARD_DEMO_MESSAGE = "To salon demonstracyjny — kreator jest dla nowych salonów.";
export const WIZARD_GO_TO_PANEL = "Przejdź do panelu";
/** Tryb tylko do odczytu na `/dashboard/start`: przycisk pod `salonReadOnlyMessage`. */
export const WIZARD_GO_TO_SUBSCRIPTION = "Przejdź do subskrypcji";
