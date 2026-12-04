/**
 * Import klientek — własny parser vCard 2.1 / 3.0 / 4.0 (spec sekcja 4, E-1).
 *
 * Czysta funkcja. Czytamy wyłącznie: N (gdy brak imienia — FN), TEL (pierwszy
 * komórkowy, inaczej pierwszy) i EMAIL (pierwszy). NOTE i wszystkie inne pola
 * są ignorowane bezwarunkowo (warunek Ryana R-4). PHOTO pomijamy już w czasie
 * czytania — linie kontynuacji zdjęcia nie są nawet sklejane.
 *
 * Obsługa: zawijanie linii (spacja/tab na początku), miękkie łamanie
 * QUOTED-PRINTABLE („=” na końcu linii) z CHARSET w 2.1, grupy („item1.TEL”),
 * ucieczki 3.0/4.0 („\,” „\;” „\n”), wartości URI w 4.0 („tel:”, „mailto:”).
 */
import {
  ImportReadError,
  READER_LIMITS,
  decodeText,
  finalizeTable,
  type ImportTable,
} from "./decode";

/** Nagłówki wyniku — rozpoznawane przez `detectColumns` z PR-1. */
export const VCARD_HEADERS = ["Imię", "Nazwisko", "Telefon", "E-mail"] as const;

/** Jedyne właściwości, które w ogóle czytamy. */
const READ_PROPS = new Set(["BEGIN", "END", "N", "FN", "TEL", "EMAIL"]);

interface ParsedLine {
  name: string;
  params: Map<string, string[]>;
  value: string;
}

interface CardDraft {
  n: string[] | null;
  fn: string | null;
  phones: { value: string; mobile: boolean }[];
  emails: string[];
}

/** Dzieli tekst po separatorze, pomijając znaki poprzedzone „\”. */
function splitUnescaped(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length) {
      cur += ch + s[i + 1];
      i += 1;
    } else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function unescapeText(s: string): string {
  return s.replace(/\\([\\,;:nN])/g, (_, c: string) => (c === "n" || c === "N" ? " " : c));
}

function textDecoderFor(charset: string | undefined): TextDecoder {
  try {
    return new TextDecoder(charset || "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
}

function decodeQuotedPrintable(s: string, charset: string | undefined): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      // Znaki spoza ASCII w surowym QP nie powinny wystąpić; kodujemy UTF-8.
      for (const b of new TextEncoder().encode(ch)) bytes.push(b);
    }
  }
  return textDecoderFor(charset).decode(new Uint8Array(bytes));
}

/** Pierwszy „:” poza cudzysłowem w części parametrów. */
function findValueColon(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) return i;
  }
  return -1;
}

function parseLine(line: string): ParsedLine | null {
  const colon = findValueColon(line);
  if (colon <= 0) return null;
  const [rawName = "", ...rawParams] = line.slice(0, colon).split(";");
  const dot = rawName.lastIndexOf(".");
  const name = (dot >= 0 ? rawName.slice(dot + 1) : rawName).trim().toUpperCase();
  const params = new Map<string, string[]>();
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    // 2.1: parametry bez nazwy („TEL;CELL”, „;QUOTED-PRINTABLE”).
    const key = (eq >= 0 ? p.slice(0, eq) : bareParamKey(p)).trim().toUpperCase();
    const vals = (eq >= 0 ? p.slice(eq + 1) : p)
      .replace(/"/g, "")
      .split(",")
      .map((v) => v.trim().toUpperCase())
      .filter((v) => v !== "");
    params.set(key, [...(params.get(key) ?? []), ...vals]);
  }
  return { name, params, value: line.slice(colon + 1) };
}

function bareParamKey(p: string): string {
  const v = p.trim().toUpperCase();
  if (v === "QUOTED-PRINTABLE" || v === "BASE64" || v === "8BIT" || v === "7BIT") return "ENCODING";
  return "TYPE";
}

function isQuotedPrintable(line: string): boolean {
  const colon = findValueColon(line);
  return colon > 0 && /QUOTED-PRINTABLE/i.test(line.slice(0, colon));
}

function isPhotoLine(line: string): boolean {
  return /^([^:;]*\.)?PHOTO[;:]/i.test(line);
}

function propNameOf(line: string): string {
  const head = line.split(/[;:]/, 1)[0] ?? "";
  const dot = head.lastIndexOf(".");
  return (dot >= 0 ? head.slice(dot + 1) : head).trim().toUpperCase();
}

/**
 * Składa linie logiczne. Linie kontynuacji (spacja/tab na początku) i miękkie
 * łamania QP doklejamy tylko do właściwości, które czytamy — PHOTO, NOTE i
 * reszta są odrzucane bez sklejania.
 */
function* logicalLines(text: string): Generator<string> {
  const physical = text.split(/\r\n|\r|\n/);
  let current: string | null = null;
  let keep = false;
  let qpSoft = false;

  for (const line of physical) {
    if (qpSoft) {
      // Poprzednia linia QP kończyła się „=” — ta jest jej dalszym ciągiem.
      if (keep && current !== null) current = current.slice(0, -1) + line;
      qpSoft = keep && current !== null ? current.endsWith("=") : line.endsWith("=");
      continue;
    }
    if ((line.startsWith(" ") || line.startsWith("\t")) && current !== null) {
      if (keep) current += line.slice(1);
      continue;
    }
    if (current !== null && keep) yield current;
    current = line;
    keep = !isPhotoLine(line) && READ_PROPS.has(propNameOf(line));
    qpSoft = isQuotedPrintable(line) && line.endsWith("=");
  }
  if (current !== null && keep) yield current;
}

function decodeValue(pl: ParsedLine): string {
  const enc = pl.params.get("ENCODING") ?? [];
  if (enc.includes("QUOTED-PRINTABLE")) {
    return decodeQuotedPrintable(pl.value, pl.params.get("CHARSET")?.[0]?.toLowerCase());
  }
  return pl.value;
}

function splitName(full: string): [string, string] {
  const parts = full.trim().split(/\s+/).filter((p) => p !== "");
  if (parts.length === 0) return ["", ""];
  return [parts[0] ?? "", parts.slice(1).join(" ")];
}

function cardToRow(card: CardDraft): string[] | null {
  let first = "";
  let last = "";
  if (card.n) {
    last = card.n[0]?.trim() ?? "";
    first = card.n[1]?.trim() ?? "";
  }
  if (first === "" && card.fn) {
    [first, last] = splitName(card.fn);
  } else if (first === "" && last !== "") {
    first = last;
    last = "";
  }
  const phone = (card.phones.find((p) => p.mobile) ?? card.phones[0])?.value ?? "";
  const email = card.emails[0] ?? "";
  if ([first, last, phone, email].every((v) => v === "")) return null;
  return [first, last, phone, email];
}

const MOBILE_TYPES = new Set(["CELL", "MOBILE", "IPHONE"]);

/** Parsuje tekst vCard (wiele kontaktów) do tabeli Imię/Nazwisko/Telefon/E-mail. */
export function parseVCardText(text: string): ImportTable {
  const rows: string[][] = [];
  let card: CardDraft | null = null;

  for (const line of logicalLines(text)) {
    const pl = parseLine(line);
    if (!pl) continue;
    const upperValue = pl.value.trim().toUpperCase();

    if (pl.name === "BEGIN" && upperValue === "VCARD") {
      card = { n: null, fn: null, phones: [], emails: [] };
      continue;
    }
    if (pl.name === "END" && upperValue === "VCARD") {
      const row = card ? cardToRow(card) : null;
      if (row) {
        rows.push(row);
        if (rows.length > READER_LIMITS.maxRows) throw new ImportReadError("TOO_MANY_ROWS");
      }
      card = null;
      continue;
    }
    if (!card) continue;

    const value = decodeValue(pl);
    switch (pl.name) {
      case "N":
        if (!card.n) card.n = splitUnescaped(value, ";").map(unescapeText);
        break;
      case "FN":
        if (card.fn === null) card.fn = unescapeText(value).trim();
        break;
      case "TEL": {
        const tel = unescapeText(value).trim().replace(/^tel:/i, "");
        if (tel === "") break;
        const types = pl.params.get("TYPE") ?? [];
        card.phones.push({ value: tel, mobile: types.some((t) => MOBILE_TYPES.has(t)) });
        break;
      }
      case "EMAIL": {
        const email = unescapeText(value).trim().replace(/^mailto:/i, "");
        if (email !== "") card.emails.push(email);
        break;
      }
      default:
        break;
    }
  }

  if (rows.length === 0) throw new ImportReadError("EMPTY_FILE");
  return finalizeTable([...VCARD_HEADERS], rows);
}

/** Plik .vcf jako bajty: limit 25 MB, dekodowanie, parsowanie. */
export function readVCardBytes(bytes: Uint8Array): ImportTable {
  if (bytes.length > READER_LIMITS.maxVCardBytes) throw new ImportReadError("FILE_TOO_LARGE");
  if (bytes.length === 0) throw new ImportReadError("EMPTY_FILE");
  return parseVCardText(decodeText(bytes));
}
