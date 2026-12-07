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
 * - bez pełnej nazwy przedsiębiorcy i e-maila informacji nie ma (null),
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

const IOD_DEFAULT = "Salon nie wyznaczył inspektora ochrony danych.";
const MAX_FIELD_LENGTH = 300;
const OPERATOR_NAMES = ["myhelper", "amd dariusz gradzik", "nordsignal"];
export const OPERATOR_EMAIL_DOMAINS = ["nordsignal.cc"];

/**
 * Dane salonu jako jedna linia czystego tekstu: bez znaków sterujących i
 * łamania wierszy (nie da się dopisać własnego akapitu), z jedną spacją.
 * Pusty albo za długi tekst = brak danej.
 */
function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const control =
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029;
    out += control ? " " : ch;
  }
  out = out.split(" ").filter(Boolean).join(" ").trim();
  if (!out || out.length > MAX_FIELD_LENGTH) return null;
  return out;
}

function isOperatorName(name: string): boolean {
  const lower = name.toLowerCase();
  return OPERATOR_NAMES.some((n) => lower === n);
}

function cleanEmail(value: unknown): string | null {
  const email = cleanText(value);
  if (!email || email.includes(" ")) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return null;
  const domain = email.slice(at + 1).toLowerCase();
  if (OPERATOR_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith("." + d))) {
    return null;
  }
  return email;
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

  const legalName = cleanText(data.legalName);
  const salonName = cleanText(data.salonName);
  const email = cleanEmail(data.email);
  const versionDate = formatVersionDate(data.acceptedAt);
  if (!legalName || !salonName || !email || !versionDate) return null;
  if (isOperatorName(legalName)) return null;

  const optional: Record<SalonNoticeOptionalField, string | null> = {
    address: cleanText(data.address),
    nip: cleanText(data.nip),
    phone: cleanText(data.phone),
  };
  const values: Record<string, string> = {
    SPRZEDAWCA: legalName,
    NAZWA_SALONU: salonName,
    EMAIL: email,
    ADRES: optional.address ?? "",
    NIP: optional.nip ?? "",
    TELEFON: optional.phone ?? "",
    IOD: IOD_DEFAULT,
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
