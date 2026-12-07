/**
 * Informacja salonu o przetwarzaniu danych klientów (art. 13 i 14 RODO)
 * hostowana przez MyHelper na polecenie salonu.
 *
 * Moduł czysty: bez bazy, bez sieci, bez HTML. Wynik to struktura sekcji z
 * gotowym tekstem; strona renderuje go wyłącznie jako węzły tekstowe (nigdy
 * dangerouslySetInnerHTML ani parser Markdown), bo zawiera dane wpisane przez
 * salon.
 *
 * Zasady (CRCO):
 * - administratorem jest zawsze salon; MyHelper nigdy nie jest administratorem
 *   ani kontaktem w sprawie danych, więc dane MyHelper w polach salonu
 *   oznaczają brak danych,
 * - bez pełnej nazwy przedsiębiorcy i e-maila informacji nie ma (null);
 *   listę braków daje checkSalonNoticeData,
 * - sekcje bonów, wolnych terminów i zdjęć z wizyt tylko przy włączonym module,
 * - nieznana wersja wzoru = null; opublikowanych wersji się nie edytuje.
 */
import { SALON_NOTICE_V1, SALON_NOTICE_V1_ID } from "./v1";

export type SalonNoticeModule = "freeSlots" | "vouchers" | "visitPhotos";
export type SalonNoticeOptionalField = "address" | "nip" | "phone";

/** Fragment tekstu wzoru; obiekt znika bez danej (`field`) lub modułu. */
export type SalonNoticeSegment =
  | string
  | {
      readonly text: string;
      readonly field?: SalonNoticeOptionalField;
      readonly module?: SalonNoticeModule;
    };
export type SalonNoticeLine = readonly SalonNoticeSegment[];

export type SalonNoticeTemplateBlock =
  | {
      readonly kind: "paragraph";
      readonly module?: SalonNoticeModule;
      readonly text: SalonNoticeLine;
    }
  | {
      readonly kind: "list";
      readonly items: readonly {
        readonly module?: SalonNoticeModule;
        readonly text: SalonNoticeLine;
      }[];
    }
  | {
      readonly kind: "table";
      readonly columns: readonly [string, string];
      readonly rows: readonly {
        readonly module?: SalonNoticeModule;
        readonly cells: readonly [string, string];
      }[];
    };

export type SalonNoticeTemplate = {
  readonly id: string;
  readonly title: string;
  /** Stałe teksty wersji podstawiane jak zmienne (np. {IOD}); część treści wersji. */
  readonly constants: Readonly<Record<string, string>>;
  readonly intro: readonly SalonNoticeLine[];
  readonly sections: readonly {
    readonly heading: string;
    readonly blocks: readonly SalonNoticeTemplateBlock[];
  }[];
  readonly footer: readonly SalonNoticeLine[];
};

export type SalonNoticeData = {
  /** Pełne oznaczenie przedsiębiorcy (CEIDG/KRS). Wymagane. */
  legalName: string | null | undefined;
  /** Nazwa salonu (salons.name). Wymagana. */
  salonName: string | null | undefined;
  /** E-mail salonu do spraw danych. Wymagany. */
  email: string | null | undefined;
  address?: string | null | undefined;
  nip?: string | null | undefined;
  phone?: string | null | undefined;
  /** Data akceptacji wzoru przez właściciela = data wersji. Wymagana. */
  acceptedAt: Date | null | undefined;
};

export type SalonNoticeModules = Readonly<Record<SalonNoticeModule, boolean>>;

export type SalonNoticeBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; columns: [string, string]; rows: [string, string][] };

export type SalonNoticeSection = { heading: string; blocks: SalonNoticeBlock[] };

export type SalonNotice = {
  templateId: string;
  title: string;
  intro: string[];
  sections: SalonNoticeSection[];
  footer: string[];
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** Rejestr wersji wzoru. Wpisy tylko dochodzą; istniejących się nie zmienia. */
export const SALON_NOTICE_TEMPLATES: Readonly<
  Record<string, SalonNoticeTemplate>
> = deepFreeze({ [SALON_NOTICE_V1_ID]: SALON_NOTICE_V1 });

/** Wersja proponowana do nowej akceptacji. */
export const CURRENT_SALON_NOTICE_TEMPLATE = SALON_NOTICE_V1_ID;

export function getSalonNoticeTemplate(
  templateId: unknown,
): SalonNoticeTemplate | null {
  if (typeof templateId !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(SALON_NOTICE_TEMPLATES, templateId)) {
    return null;
  }
  return SALON_NOTICE_TEMPLATES[templateId] ?? null;
}

const MAX_FIELD_LENGTH = 300;
export const LEGAL_NAME_MIN_LENGTH = 3;
export const LEGAL_NAME_MAX_LENGTH = 200;
/**
 * Nazwy operatora (MyHelper) po ujednoliceniu (operatorKey): bez interpunkcji,
 * symboli i odstępów. Porównanie na równość, nie "zawiera": salon może mieć w
 * nazwie zwykłe słowo, np. "helper".
 */
const OPERATOR_NAME_KEYS = [
  "myhelper",
  "amddariuszgradzik",
  "amddariuszgradzikmyhelper",
  "myhelperamddariuszgradzik",
  "nordsignal",
  "nordsignalcc",
];
export const OPERATOR_EMAIL_DOMAINS = ["nordsignal.cc"];

/** Łamanie wierszy i znaki sterujące C0/C1 oraz LS/PS: zamieniane na spację. */
function isBreakingControl(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

/**
 * Znaki niewidoczne: zerowej szerokości i sterujące kierunkiem tekstu (bidi).
 * Usuwane, bo pozwalają odwrócić albo ukryć widoczny tekst w dokumencie.
 */
function isInvisibleFormat(code: number): boolean {
  return (
    code === 0x00ad ||
    code === 0x061c ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x206f) ||
    code === 0xfeff
  );
}

/**
 * Dane salonu jako jedna linia czystego tekstu: bez znaków sterujących,
 * niewidocznych i łamania wierszy (nie da się dopisać własnego akapitu ani
 * odwrócić kierunku tekstu), z jedną spacją. Pusty albo za długi tekst = brak.
 */
function cleanText(value: unknown, maxLength = MAX_FIELD_LENGTH): string | null {
  if (typeof value !== "string") return null;
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (isInvisibleFormat(code)) continue;
    out += isBreakingControl(code) ? " " : ch;
  }
  out = out.split(" ").filter(Boolean).join(" ").trim();
  if (!out || [...out].length > maxLength) return null;
  return out;
}

/**
 * Reguła pola "pełna nazwa firmy" (decyzja CRCO): po obcięciu odstępów
 * 3–200 znaków, jedna linia bez znaków sterujących i niewidocznych, co
 * najmniej jedna litera. Ta sama reguła dla bramki publikacji i walidacji pola.
 */
export function isValidSalonLegalName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (isBreakingControl(code) || isInvisibleFormat(code)) return false;
  }
  const length = [...trimmed].length;
  if (length < LEGAL_NAME_MIN_LENGTH || length > LEGAL_NAME_MAX_LENGTH) return false;
  return /\p{L}/u.test(trimmed);
}

/** NFKC, małe litery, bez interpunkcji, symboli, odstępów i znaków niewidocznych. */
function operatorKey(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\p{C}\s]/gu, "");
}

function isOperatorName(name: string): boolean {
  return OPERATOR_NAME_KEYS.includes(operatorKey(name));
}

function cleanEmail(value: unknown): { email: string | null; operator: boolean } {
  const text = cleanText(value);
  if (!text || text.includes(" ")) return { email: null, operator: false };
  const at = text.lastIndexOf("@");
  const local = text.slice(0, at);
  // Kropki na końcu domeny ("x@domena.pl.") nic nie znaczą: usuwamy przed
  // porównaniem i w wyniku.
  const rawDomain = text.slice(at + 1).replace(/\.+$/, "");
  if (at <= 0 || !rawDomain) return { email: null, operator: false };
  const domain = rawDomain.normalize("NFKC").toLowerCase();
  if (OPERATOR_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith("." + d))) {
    return { email: null, operator: true };
  }
  return { email: `${local}@${rawDomain}`, operator: false };
}

/** Stabilne kody braków: pole bez poprawnej danej albo dane operatora. */
export type SalonNoticeMissing = "legalName" | "salonName" | "email" | "operator";

export type SalonNoticeCheck = {
  ok: boolean;
  /** Kolejność stała: legalName, salonName, email, operator. */
  missing: SalonNoticeMissing[];
};

type CheckedData = {
  legalName: string | null;
  salonName: string | null;
  email: string | null;
  missing: SalonNoticeMissing[];
};

function checkData(
  data: Pick<SalonNoticeData, "legalName" | "salonName" | "email">,
): CheckedData {
  const missing: SalonNoticeMissing[] = [];
  let operator = false;

  let legalName = isValidSalonLegalName(data.legalName)
    ? cleanText(data.legalName, LEGAL_NAME_MAX_LENGTH)
    : null;
  if (legalName && isOperatorName(legalName)) {
    legalName = null;
    operator = true;
  }
  if (!legalName) missing.push("legalName");

  let salonName = cleanText(data.salonName);
  if (salonName && isOperatorName(salonName)) {
    salonName = null;
    operator = true;
  }
  if (!salonName) missing.push("salonName");

  const email = cleanEmail(data.email);
  if (email.operator) operator = true;
  if (!email.email) missing.push("email");

  if (operator) missing.push("operator");
  return { legalName, salonName, email: email.email, missing };
}

/**
 * Sprawdza dane salonu wymagane do publikacji informacji (bez daty akceptacji,
 * którą nadaje dopiero akceptacja). Dane MyHelpera w polu oznaczają brak tego
 * pola i dodatkowo kod "operator". Ta sama reguła, z której korzysta
 * buildSalonNotice, więc odpowiedź 409 i lista braków w panelu się nie rozjadą.
 */
export function checkSalonNoticeData(
  data: Pick<SalonNoticeData, "legalName" | "salonName" | "email">,
): SalonNoticeCheck {
  const { missing } = checkData(data);
  return { ok: missing.length === 0, missing };
}

function formatVersionDate(date: unknown): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("pl-PL", {
    timeZone: "Europe/Warsaw",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  const day = get("day");
  const month = get("month");
  const year = get("year");
  if (!day || !month || !year) return null;
  return `${day}.${month}.${year}`;
}

const TOKEN = /\{([A-Z_]+)\}/g;

/**
 * Składa informację salonu z wersji wzoru, danych salonu i stanu modułów.
 * Zwraca null, gdy wersja jest nieznana albo brakuje danych wymaganych
 * (pełna nazwa przedsiębiorcy, nazwa salonu, e-mail, data akceptacji).
 */
export function buildSalonNotice(
  templateId: string,
  data: SalonNoticeData,
  modules: SalonNoticeModules,
): SalonNotice | null {
  const template = getSalonNoticeTemplate(templateId);
  if (!template) return null;

  const checked = checkData(data);
  const { legalName, salonName, email } = checked;
  const versionDate = formatVersionDate(data.acceptedAt);
  if (checked.missing.length > 0 || !legalName || !salonName || !email) return null;
  if (!versionDate) return null;

  const optional: Record<SalonNoticeOptionalField, string | null> = {
    address: cleanText(data.address),
    nip: cleanText(data.nip),
    phone: cleanText(data.phone),
  };
  const values: Record<string, string> = {
    ...template.constants,
    SPRZEDAWCA: legalName,
    NAZWA_SALONU: salonName,
    EMAIL: email,
    ADRES: optional.address ?? "",
    NIP: optional.nip ?? "",
    TELEFON: optional.phone ?? "",
    DATA_WERSJI_KLAUZULI: versionDate,
    ID_WZORU: template.id,
  };

  const enabled = (module: SalonNoticeModule | undefined) =>
    module === undefined || modules[module] === true;

  // Jedno przejście po tekście wzoru: wstawiona dana nie jest ponownie
  // przeszukiwana, więc "{EMAIL}" w nazwie salonu zostaje dosłownie.
  const fill = (text: string) =>
    text.replace(TOKEN, (match: string, key: string) => {
      const value = values[key];
      if (value === undefined) {
        throw new Error(`Nieznana zmienna wzoru klauzuli: ${match}`);
      }
      return value;
    });

  const line = (segments: SalonNoticeLine): string =>
    segments
      .map((segment) => {
        if (typeof segment === "string") return fill(segment);
        if (!enabled(segment.module)) return "";
        if (segment.field && !optional[segment.field]) return "";
        return fill(segment.text);
      })
      .join("");

  const sections: SalonNoticeSection[] = [];
  for (const section of template.sections) {
    const blocks: SalonNoticeBlock[] = [];
    for (const block of section.blocks) {
      if (block.kind === "paragraph") {
        if (enabled(block.module)) {
          blocks.push({ kind: "paragraph", text: line(block.text) });
        }
      } else if (block.kind === "list") {
        const items = block.items
          .filter((item) => enabled(item.module))
          .map((item) => line(item.text));
        if (items.length > 0) blocks.push({ kind: "list", items });
      } else {
        const rows = block.rows
          .filter((row) => enabled(row.module))
          .map((row): [string, string] => [fill(row.cells[0]), fill(row.cells[1])]);
        if (rows.length > 0) {
          blocks.push({
            kind: "table",
            columns: [block.columns[0], block.columns[1]],
            rows,
          });
        }
      }
    }
    sections.push({ heading: fill(section.heading), blocks });
  }

  return {
    templateId: template.id,
    title: fill(template.title),
    intro: template.intro.map(line),
    sections,
    footer: template.footer.map(line),
  };
}
