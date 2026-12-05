/**
 * Teksty kreatora zakładania salonu 4.0 (spec 1.1, aneks A). Jedno miejsce
 * tekstów kreatora: komponenty nie wpisują własnych zdań ani warunków
 * „klientki / klienci” — biorą je stąd.
 *
 * Formy neutralne (Z2). Jedyny wariant zależny od branży: dla Barbera
 * „klientki/klientek” → „klienci/klientów” (decyzja Sophii, spec sekcja 10).
 * Kolejne ekrany (PR-1b, PR-2) dopisują swoje zdania tutaj, przez
 * `audienceWords`, bez warunków rozsianych po komponentach.
 *
 * Zdania oznaczone „zaakceptowane: Mila, recenzja PR #712” nie mają numeru w
 * aneksie A (komunikaty błędów pól ekranu 1, licznik nad przyciskiem i
 * podpowiedź przy adresie).
 */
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
}

const FEMALE_AUDIENCE: AudienceWords = { Nom: "Klientki", nom: "klientki", gen: "klientek" };
const MALE_AUDIENCE: AudienceWords = { Nom: "Klienci", nom: "klienci", gen: "klientów" };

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

/** Ekran 2 — tylko zdania używane już w szkielecie PR-1a (reszta w PR-1b). */
export const HOURS_SCREEN_COPY = {
  title: "Kiedy przyjmujesz?",
  /** 2.7 — link wyjścia do panelu (ustawia ciasteczko `mh_wizard_skip`). */
  exitToPanel: "Przejdę do panelu",
  /** 2.9 — ekran 2 zamiast „Wstecz”. */
  changeSalonData: "Zmień dane salonu",
} as const;

/** Salon demo na `/dashboard/start` (spec sekcja 4). */
export const WIZARD_DEMO_MESSAGE = "To salon demonstracyjny — kreator jest dla nowych salonów.";
export const WIZARD_GO_TO_PANEL = "Przejdź do panelu";
/** Tryb tylko do odczytu na `/dashboard/start`: przycisk pod `salonReadOnlyMessage`. */
export const WIZARD_GO_TO_SUBSCRIPTION = "Przejdź do subskrypcji";
