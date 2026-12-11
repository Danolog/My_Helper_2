/**
 * Dokumenty prawne serwisu: adresy stron, wersje treści i flaga publikacji.
 *
 * Moduł bez importów — bezpieczny dla klienta i serwera (stopka, strony
 * dokumentów).
 *
 * Dopóki dokument nie jest opublikowany, jego strona odpowiada 404, a stopka
 * do niej nie linkuje. Scalenie zmian oznacza wdrożenie, więc strona nie może
 * pokazać zdania, które w dniu wdrożenia nie jest jeszcze prawdziwe.
 */

/**
 * Jedna flaga dla wszystkich stron prawnych (także kontaktu). Zmiana na `true`
 * wymaga recenzji bezpieczeństwa i zgody właściciela produktu na treść
 * wszystkich dokumentów.
 */
export const LEGAL_DOCS_PUBLISHED: boolean = true;

/**
 * Regulamin, polityka prywatności i lista podprocesorów w wersji z płatną
 * subskrypcją. Dopóki `false`, strony i akceptacje używają wersji bez płatności.
 * Na `true` przełącza PR otwierający zakup planu, razem z
 * otwarciem zakupu w `isPlanPurchaseOpen()`. Przed przełączeniem `PAID_DOCS_VERSION` i daty
 * w nagłówkach wersji płatnych ustawia się na dzień wdrożenia, i pnpm pomoc:pdf (PDF pomocy
 * ma treść dla bieżącej flagi).
 */
export const PAID_TERMS_PUBLISHED: boolean = true;

/**
 * Wersja (data) regulaminu z płatną subskrypcją. Jej zmiana wymaga ponownej akceptacji przy zakupie.
 * Dzień wdrożenia: ta sama data stoi w nagłówku „Wersja: …” regulaminu płatnego
 * (`PAID_TERMS_CHANGES` w `src/lib/legal/content/terms.ts`); zgodność pilnuje
 * `__tests__/lib/legal-paid-terms-version-date.test.ts`. Przesunięcie wdrożenia =
 * zmiana tych dwóch miejsc (oraz oczekiwanej daty w
 * `__tests__/lib/legal-privacy-salon-contact.test.tsx`); `pnpm pomoc:pdf` nie jest
 * potrzebne (PDF nie zawiera daty regulaminu).
 */
export const PAID_DOCS_VERSION = "2026-12-11"; // dzień wdrożenia

/**
 * Wersja (data) polityki prywatności z płatną subskrypcją. Osobna od regulaminu: polityki się
 * nie akceptuje, więc jej podbicie nie zmienia wersji regulaminu i nie daje 409 przy zakupie.
 */
export const PRIVACY_VERSION_WITH_PAYMENTS = "2026-12-10"; // dzień wdrożenia

/** Wersje obowiązujące, dopóki płatna subskrypcja nie jest opublikowana. */
export const TERMS_VERSION_WITHOUT_PAYMENTS = "2026-12-10";
export const PRIVACY_VERSION_WITHOUT_PAYMENTS = "2026-12-10";

export type LegalDocumentKey =
  | "privacy"
  | "terms"
  | "dpa"
  | "subprocessors"
  | "contact";

export type LegalDocument = {
  /** Adres strony dokumentu. */
  readonly href: string;
  /** Tytuł strony i etykieta odnośnika w stopce. */
  readonly title: string;
  /**
   * Czy dokument ma wersję treści. Akceptuje się tylko wersjonowany tekst,
   * więc taki dokument bez wersji nie jest gotowy do publikacji.
   */
  readonly requiresVersion: boolean;
  /** Wersja treści (np. data). `null` = treść jeszcze nie ustalona. */
  readonly version: string | null;
};

export type LegalDocuments = Readonly<Record<LegalDocumentKey, LegalDocument>>;

export const LEGAL_DOCUMENTS: LegalDocuments = {
  privacy: {
    href: "/privacy",
    title: "Polityka prywatności",
    requiresVersion: true,
    version: PAID_TERMS_PUBLISHED ? PRIVACY_VERSION_WITH_PAYMENTS : PRIVACY_VERSION_WITHOUT_PAYMENTS,
  },
  terms: {
    href: "/terms",
    title: "Regulamin",
    requiresVersion: true,
    version: PAID_TERMS_PUBLISHED ? PAID_DOCS_VERSION : TERMS_VERSION_WITHOUT_PAYMENTS,
  },
  dpa: {
    href: "/dpa",
    title: "Umowa powierzenia przetwarzania danych",
    requiresVersion: true,
    version: "2026-12-10",
  },
  subprocessors: {
    href: "/podprocesorzy",
    title: "Podprocesorzy",
    requiresVersion: false,
    version: null,
  },
  contact: {
    href: "/contact",
    title: "Kontakt",
    requiresVersion: false,
    version: null,
  },
};

/** Kolejność odnośników w stopce. */
export const LEGAL_DOCUMENT_KEYS: readonly LegalDocumentKey[] = [
  "privacy",
  "terms",
  "dpa",
  "subprocessors",
  "contact",
];

export type LegalLink = {
  readonly key: LegalDocumentKey;
  readonly href: string;
  readonly title: string;
};

/**
 * Czy strona dokumentu jest opublikowana. Stan (flaga i rejestr) przychodzi
 * domyślnie z tego modułu; parametry istnieją, żeby test sprawdzał regułę
 * przy obu wartościach flagi bez atrapy modułu.
 */
export function isLegalPagePublished(
  key: LegalDocumentKey,
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): boolean {
  if (!published) return false;
  const document = documents[key];
  return !document.requiresVersion || document.version !== null;
}

/** Odnośniki do opublikowanych dokumentów; przy wyłączonej fladze pusta lista. */
export function publishedLegalLinks(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): LegalLink[] {
  return LEGAL_DOCUMENT_KEYS.filter((key) =>
    isLegalPagePublished(key, published, documents),
  ).map((key) => ({
    key,
    href: documents[key].href,
    title: documents[key].title,
  }));
}

// ---------------------------------------------------------------------------
// Akceptacja przy zakładaniu salonu i informacja przy rezerwacji gościa (UI)
// ---------------------------------------------------------------------------

/**
 * Kod odpowiedzi 400 trasy zakładającej salon przy braku akceptacji. Stała jest
 * tutaj, a nie w module serwera, żeby formularz w przeglądarce nie importował
 * schematu bazy.
 */
export const LEGAL_ACCEPTANCE_REQUIRED_CODE = "LEGAL_ACCEPTANCE_REQUIRED";

/**
 * Miejsce, z którego formularz wysyła akceptację (etykieta deklarowana przez klienta).
 * `registration` to wartość historyczna: rejestracja już jej nie wysyła, ale stare
 * wpisy mogą ją mieć, więc zostaje w typie i w CHECK.
 */
export type LegalAcceptanceFormSource = "registration" | "create_salon";

/** Dokument do zaakceptowania w formularzu: odnośnik i wersja, którą formularz wyśle. */
export type AcceptableLegalDocument = LegalLink & { readonly version: string };

/** Pola akceptacji w formularzu: regulamin i DPA, każdy osobno. */
export type LegalAcceptanceForm = {
  readonly terms: AcceptableLegalDocument;
  readonly dpa: AcceptableLegalDocument;
};

/** Zaznaczenia w formularzu, osobno dla każdego dokumentu. */
export type LegalAcceptanceChecks = { readonly terms: boolean; readonly dpa: boolean };

/** Pola treści żądania zakładającego salon (pusty obiekt, gdy nie ma czego wysłać). */
export type LegalAcceptanceRequestFields =
  | Record<string, never>
  | {
      termsVersion: string;
      dpaVersion: string;
      acceptanceSource: LegalAcceptanceFormSource;
    };

function acceptableDocument(
  key: "terms" | "dpa",
  published: boolean,
  documents: LegalDocuments,
): AcceptableLegalDocument | null {
  const document = documents[key];
  if (!isLegalPagePublished(key, published, documents) || document.version === null) {
    return null;
  }
  return { key, href: document.href, title: document.title, version: document.version };
}

/**
 * Pola akceptacji regulaminu i DPA przy zakładaniu salonu (okno w panelu; rejestracja zakłada samo konto).
 *
 * Zwraca `null`, dopóki strona regulaminu albo DPA nie jest opublikowana: formularz
 * nie pokazuje wtedy pól ani odnośników do stron, które odpowiadają 404, a trasa
 * akceptacji nie wymaga. Flaga włączona przy dokumencie bez wersji też daje `null`:
 * trasa odpowiada wtedy 500 (błąd konfiguracji), a formularz pokazuje ten błąd.
 */
export function legalAcceptanceForm(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): LegalAcceptanceForm | null {
  const terms = acceptableDocument("terms", published, documents);
  const dpa = acceptableDocument("dpa", published, documents);
  if (terms === null || dpa === null) return null;
  return { terms, dpa };
}

/** Czy formularz może wysłać żądanie: bez pól zawsze, z polami po zaznaczeniu obu. */
export function isLegalAcceptanceComplete(
  form: LegalAcceptanceForm | null,
  checks: LegalAcceptanceChecks,
): boolean {
  return form === null || (checks.terms && checks.dpa);
}

/**
 * Pola akceptacji do treści żądania. Wersje pochodzą z rejestru dokumentów (tego
 * samego, który sprawdza trasa), nigdy z literałów w komponencie. Bez pól albo bez
 * obu zaznaczeń: pusty obiekt (po publikacji trasa odpowie wtedy 400).
 */
export function legalAcceptanceRequestFields(
  form: LegalAcceptanceForm | null,
  checks: LegalAcceptanceChecks,
  source: LegalAcceptanceFormSource,
): LegalAcceptanceRequestFields {
  if (form === null || !checks.terms || !checks.dpa) return {};
  return {
    termsVersion: form.terms.version,
    dpaVersion: form.dpa.version,
    acceptanceSource: source,
  };
}

/** Odnośniki w informacji przy rezerwacji gościa. */
export type BookingLegalNotice = {
  readonly terms: LegalLink;
  readonly privacy: LegalLink;
};

/**
 * Informacja przy rezerwacji gościa (regulamin i polityka prywatności).
 * `null`, dopóki któraś z tych stron nie jest opublikowana: nie ma wtedy zdania
 * ani odnośników do stron 404.
 */
export function bookingLegalNotice(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): BookingLegalNotice | null {
  return termsAndPrivacyLinks(published, documents);
}

// ---------------------------------------------------------------------------
// Informacja przy formularzu opinii klienta (UI)
// ---------------------------------------------------------------------------

/** Zdanie przy formularzu opinii, dosłownie z regulaminu (pkt 8.3). */
export const REVIEW_PUBLICITY_SENTENCE =
  "Opinia jest publiczna z imieniem i pierwszą literą nazwiska autora.";

/** Informacja przy formularzu opinii: zdanie i odnośnik do regulaminu. */
export type ReviewLegalNotice = {
  readonly sentence: string;
  readonly terms: LegalLink;
};

/**
 * Informacja przy formularzu opinii klienta. Regulamin zapowiada, że klient
 * zobaczy ją przy formularzu, więc pojawia się razem z regulaminem.
 * `null`, dopóki strona regulaminu nie jest opublikowana: bez zdania
 * i bez odnośnika do strony 404.
 */
export function reviewLegalNotice(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): ReviewLegalNotice | null {
  if (!isLegalPagePublished("terms", published, documents)) return null;
  return {
    sentence: REVIEW_PUBLICITY_SENTENCE,
    terms: { key: "terms", href: documents.terms.href, title: documents.terms.title },
  };
}

// ---------------------------------------------------------------------------
// Akceptacja przy zakładaniu konta klienta (UI, bez zapisu w bazie)
// ---------------------------------------------------------------------------

/** Odnośniki przy zakładaniu konta klienta: pole wyboru i zdanie przy Google. */
export type ClientAccountLegalNotice = {
  readonly terms: LegalLink;
  readonly privacy: LegalLink;
};

/**
 * Akceptacja regulaminu i polityki prywatności przy zakładaniu konta klienta
 * (formularz e-mailowy i przycisk Google). Nic nie trafia do bazy.
 * `null`, dopóki któraś z tych stron nie jest opublikowana: bez pola wyboru,
 * bez zdania i bez blokady rejestracji.
 */
export function clientAccountLegalNotice(
  published: boolean = LEGAL_DOCS_PUBLISHED,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): ClientAccountLegalNotice | null {
  return termsAndPrivacyLinks(published, documents);
}

/** Czy formularz konta klienta może wysłać żądanie: bez pola zawsze, z polem po zaznaczeniu. */
export function isClientAccountAcceptanceComplete(
  notice: ClientAccountLegalNotice | null,
  accepted: boolean,
): boolean {
  return notice === null || accepted;
}

function termsAndPrivacyLinks(
  published: boolean,
  documents: LegalDocuments,
): { terms: LegalLink; privacy: LegalLink } | null {
  if (
    !isLegalPagePublished("terms", published, documents) ||
    !isLegalPagePublished("privacy", published, documents)
  ) {
    return null;
  }
  const link = (key: "terms" | "privacy"): LegalLink => ({
    key,
    href: documents[key].href,
    title: documents[key].title,
  });
  return { terms: link("terms"), privacy: link("privacy") };
}

/**
 * Komunikat dla użytkownika, gdy trasa zakładająca salon odrzuci akceptację
 * (np. dokument zmienił się, gdy formularz był otwarty).
 */
export const LEGAL_ACCEPTANCE_REQUIRED_MESSAGE =
  "Zaakceptuj aktualny regulamin i umowę powierzenia przetwarzania danych. Jeśli dokumenty zmieniły się w trakcie, odśwież stronę.";

/**
 * Komunikat, gdy trasa zakładająca salon podała nowsze wersje dokumentów
 * (`requiredVersions`) niż te w otwartym formularzu: formularz bierze je od razu,
 * więc odświeżanie strony jest zbędne.
 */
export const LEGAL_DOCUMENTS_CHANGED_MESSAGE =
  "Regulamin albo umowa powierzenia zmieniły się, gdy strona była otwarta. Przeczytaj aktualną wersję i zaznacz akceptację ponownie.";

/** Najdłuższa wersja dokumentu przyjęta z odpowiedzi serwera (wersje to daty RRRR-MM-DD). */
const MAX_DOCUMENT_VERSION_LENGTH = 64;

/**
 * Wersja dokumentu z odpowiedzi serwera, jeśli nadaje się do pokazania i odesłania:
 * niepusty napis bez białych znaków na brzegach, nie dłuższy niż 64 znaki. Inaczej `null`
 * (formularz zostaje przy wersji z rejestru, a użytkownik może odświeżyć stronę).
 * Serwer i tak porównuje odesłaną wersję z bieżącą, więc to tylko filtr śmieci.
 */
export function documentVersionFromResponse(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed !== value || value.length > MAX_DOCUMENT_VERSION_LENGTH) return null;
  return value;
}

/** Formularz akceptacji z wersjami z odpowiedzi serwera i informacja, które dokumenty się zmieniły. */
export type LegalAcceptanceFormUpdate = {
  readonly form: LegalAcceptanceForm;
  readonly changed: LegalAcceptanceChecks;
};

/**
 * Formularz z wersjami `requiredVersions` z odmowy 400 `LEGAL_ACCEPTANCE_REQUIRED`
 * trasy zakładającej salon. `null`, gdy odpowiedź nie ma poprawnych wersji obu
 * dokumentów albo żadna nie różni się od formularza (wtedy zostaje dotychczasowy
 * komunikat). Odnośniki i tytuły zostają z formularza.
 */
export function legalAcceptanceFormWithVersions(
  form: LegalAcceptanceForm | null,
  requiredVersions: unknown,
): LegalAcceptanceFormUpdate | null {
  if (form === null || typeof requiredVersions !== "object" || requiredVersions === null) return null;
  const { terms, dpa } = requiredVersions as { terms?: unknown; dpa?: unknown };
  const termsVersion = documentVersionFromResponse(terms);
  const dpaVersion = documentVersionFromResponse(dpa);
  if (termsVersion === null || dpaVersion === null) return null;
  const changed = { terms: termsVersion !== form.terms.version, dpa: dpaVersion !== form.dpa.version };
  if (!changed.terms && !changed.dpa) return null;
  return {
    form: { terms: { ...form.terms, version: termsVersion }, dpa: { ...form.dpa, version: dpaVersion } },
    changed,
  };
}
