/**
 * PDF bonu podarunkowego (PR bony 1b-ii, część B): jedna strona A4 z nazwą bonu, wartością, datą
 * ważności, kodem i kodem QR, danymi salonu (sprzedawcy) i linkiem „Zarezerwuj wizytę”.
 * Powstaje na serwerze po oznaczeniu wpłaty albo przy ponownej wysyłce i idzie wyłącznie jako
 * załącznik e-maila do kupującej (`deliverVoucherPdf`).
 *
 * - Kod bonu jest tylko w PDF (tekst i kod QR z samym kodem). Nie trafia do logów, nazwy pliku,
 *   tematu e-maila ani adresu URL.
 * - Wartość: bon różnego przeznaczenia pokazuje samą kwotę brutto jako wartość bonu, bez VAT;
 *   bon jednego przeznaczenia ma dopisek „Cena zawiera VAT.” (`voucherValueNote`; Ryan, warunek 1b pkt 4).
 * - Data ważności jako konkretna data (czas polski), nie liczba miesięcy.
 * - Imię obdarowanej i dedykacja (tekst z formularza) są tylko tu, jako zwykły tekst PDF.
 *
 * Czcionka: Noto Sans z `public/fonts` (polskie litery; te same pliki co raporty, sumy pilnuje
 * `__tests__/lib/pdf-export-fonts.test.ts`). Bez plików: Helvetica bez polskich liter, żeby bon
 * wyszedł mimo braku czcionki.
 *
 * Tylko serwer (node:fs).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { jsPDF } from "jspdf";
import qrcode from "qrcode-generator";
import { logger } from "@/lib/logger";
import { formatGr } from "./money";
import { voucherSellerSentence, voucherValueNote } from "./sale-texts";
import type { VoucherKind, VoucherVatKind } from "./constants";

export interface VoucherPdfInput {
  /** Kod bonu w postaci do wydruku (ABCD-EFGH-JKLM-NPQR). */
  code: string;
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  valueGr: number;
  vatKind: VoucherVatKind;
  validUntil: Date;
  recipientName: string | null;
  dedication: string | null;
  /** Strona rezerwacji salonu albo null, gdy adres aplikacji nie nadaje się do linku. */
  bookingUrl: string | null;
  /** `name` w nagłówku bonu; `legalName` (pełna nazwa firmy) w danych sprzedawcy i zdaniu o stronie umowy. */
  seller: { name: string; legalName: string; address: string; nip: string; email: string; phone: string | null };
}

/** Nazwa załącznika: bez kodu i bez danych kupującej. */
export const VOUCHER_PDF_FILE_NAME = "bon-podarunkowy.pdf";

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

/** Data ważności na bonie i w e-mailu: „7 grudnia 2027”. */
export function formatVoucherValidUntil(date: Date): string {
  return DATE_PL.format(date);
}

export interface VoucherPdfLine {
  text: string;
  size: number;
  bold?: boolean;
  /** Odstęp przed linią w mm. */
  gapBefore?: number;
}

/** Wiersz wartości bonu (bez VAT przy bonie różnego przeznaczenia). */
export function voucherPdfValueLine(valueGr: number, vatKind: VoucherVatKind): string {
  const note = voucherValueNote(vatKind);
  return `Wartość bonu: ${formatGr(valueGr)}${note ? ` (${note})` : ""}`;
}

/**
 * Treść bonu bez kodu i kodu QR, w kolejności na stronie. Wydzielona, żeby testy sprawdzały
 * zawartość bez parsowania PDF (tekst z osadzoną czcionką jest w PDF zapisany numerami glifów).
 */
export function voucherPdfLines(input: Omit<VoucherPdfInput, "code">): { top: VoucherPdfLine[]; bottom: VoucherPdfLine[] } {
  const { seller } = input;
  const top: VoucherPdfLine[] = [
    { text: "Bon podarunkowy", size: 26, bold: true },
    { text: seller.name, size: 16, gapBefore: 2 },
    { text: input.title, size: 18, bold: true, gapBefore: 8 },
    ...(input.kind === "service" && input.serviceName ? [{ text: `Usługa: ${input.serviceName}`, size: 12 }] : []),
    { text: voucherPdfValueLine(input.valueGr, input.vatKind), size: 14, gapBefore: 2 },
    { text: `Ważny do: ${formatVoucherValidUntil(input.validUntil)}`, size: 14, bold: true },
    ...(input.recipientName ? [{ text: `Dla: ${input.recipientName}`, size: 14, gapBefore: 6 }] : []),
    ...(input.dedication ? [{ text: input.dedication, size: 12, gapBefore: input.recipientName ? 1 : 6 }] : []),
  ];
  const bottom: VoucherPdfLine[] = [
    ...(input.bookingUrl ? [{ text: `Zarezerwuj wizytę: ${input.bookingUrl}`, size: 11 }] : []),
    { text: "Sprzedawca:", size: 10, bold: true, gapBefore: 6 },
    { text: seller.legalName, size: 10 },
    { text: seller.address, size: 10 },
    { text: `NIP: ${seller.nip}`, size: 10 },
    { text: `E-mail: ${seller.email}`, size: 10 },
    ...(seller.phone ? [{ text: `Telefon: ${seller.phone}`, size: 10 }] : []),
    { text: voucherSellerSentence(seller.legalName), size: 9, gapBefore: 4 },
    { text: "Przy rezerwacji albo w salonie podaj kod bonu lub pokaż kod QR.", size: 9 },
  ];
  return { top, bottom };
}

// ─── Rysowanie ────────────────────────────────────────────────────────────────

const PAGE_WIDTH_MM = 210;
const MARGIN_MM = 20;
const CONTENT_WIDTH_MM = PAGE_WIDTH_MM - 2 * MARGIN_MM;
const PT_TO_MM = 25.4 / 72;
const LINE_HEIGHT_FACTOR = 1.3;
/** Kod QR (bez strefy ciszy): ok. 4 cm, czytelny z telefonu. */
const QR_SIZE_MM = 40;
const QR_MARGIN_MODULES = 4;
/** Poziom korekcji błędów M, jak kod QR linku salonu. */
const QR_ERROR_CORRECTION = "M";
const CODE_FONT_PT = 20;

const FONT_FAMILY = "NotoSans";
const FONT_FILES = [
  { style: "normal", fileName: "NotoSans-Regular.ttf" },
  { style: "bold", fileName: "NotoSans-Bold.ttf" },
] as const;

const POLISH_TO_ASCII: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
};

let fontCache: Array<{ style: string; fileName: string; base64: string }> | undefined;
let fontFallbackLogged = false;

/**
 * Pliki czcionki z `public/fonts`; null = brak plików, awaryjna Helvetica. Zapamiętujemy tylko
 * udany odczyt: chwilowy błąd nie daje bonów bez polskich liter aż do restartu procesu. Pierwszy
 * brak idzie do logu jednym ostrzeżeniem, bez treści błędu (zalecenie Leo i Ethana, PR #742).
 */
function loadFonts(): Array<{ style: string; fileName: string; base64: string }> | null {
  if (fontCache !== undefined) return fontCache;
  try {
    fontCache = FONT_FILES.map((f) => ({
      ...f,
      base64: readFileSync(path.join(process.cwd(), "public", "fonts", f.fileName)).toString("base64"),
    }));
    return fontCache;
  } catch {
    if (!fontFallbackLogged) {
      fontFallbackLogged = true;
      logger.warn("[Vouchers] PDF font files unavailable, using Helvetica fallback");
    }
    return null;
  }
}

/** Macierz kodu QR ze strefą ciszy (`true` = ciemny moduł), treść = dokładnie `text`. */
export function voucherQrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, QR_ERROR_CORRECTION);
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const size = count + QR_MARGIN_MODULES * 2;
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => {
      const r = row - QR_MARGIN_MODULES;
      const c = col - QR_MARGIN_MODULES;
      return r >= 0 && r < count && c >= 0 && c < count && qr.isDark(r, c);
    })
  );
}

/** PDF bonu jako bajty (załącznik e-maila). */
export function renderVoucherPdf(input: VoucherPdfInput): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  const fonts = loadFonts();
  let family = "helvetica";
  if (fonts) {
    for (const f of fonts) {
      doc.addFileToVFS(f.fileName, f.base64);
      doc.addFont(f.fileName, FONT_FAMILY, f.style);
    }
    family = FONT_FAMILY;
  }
  const pdfText = fonts ? (t: string) => t : (t: string) => t.replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, (l) => POLISH_TO_ASCII[l] ?? l);

  let y = MARGIN_MM;
  const draw = (line: VoucherPdfLine) => {
    doc.setFont(family, line.bold ? "bold" : "normal");
    doc.setFontSize(line.size);
    const lineMm = line.size * PT_TO_MM * LINE_HEIGHT_FACTOR;
    y += line.gapBefore ?? 0;
    const wrapped = doc.splitTextToSize(pdfText(line.text), CONTENT_WIDTH_MM) as string[];
    for (const part of wrapped) {
      y += lineMm;
      doc.text(part, MARGIN_MM, y);
    }
  };

  const { top, bottom } = voucherPdfLines(input);
  top.forEach(draw);

  // Kod: duży, w ramce, obok kod QR z samym kodem.
  y += 10;
  const boxTop = y;
  const matrix = voucherQrMatrix(input.code);
  const moduleMm = QR_SIZE_MM / (matrix.length - QR_MARGIN_MODULES * 2);
  doc.setFillColor(0, 0, 0);
  matrix.forEach((cells, row) => {
    cells.forEach((dark, col) => {
      if (dark) {
        doc.rect(
          MARGIN_MM + (col - QR_MARGIN_MODULES) * moduleMm,
          boxTop + (row - QR_MARGIN_MODULES) * moduleMm,
          moduleMm,
          moduleMm,
          "F"
        );
      }
    });
  });
  const codeLeft = MARGIN_MM + QR_SIZE_MM + 10;
  doc.setFont(family, "normal");
  doc.setFontSize(11);
  doc.text("Kod bonu", codeLeft, boxTop + 14);
  doc.setFont(family, "bold");
  doc.setFontSize(CODE_FONT_PT);
  doc.text(input.code, codeLeft, boxTop + 24);
  y = boxTop + QR_SIZE_MM + 6;

  bottom.forEach((line) => {
    draw(line);
    if (input.bookingUrl && line.text.endsWith(input.bookingUrl)) {
      // Klikalny tylko nasz link do rezerwacji (tekst z formularza nie tworzy linków).
      doc.link(MARGIN_MM, y - line.size * PT_TO_MM, CONTENT_WIDTH_MM, line.size * PT_TO_MM * LINE_HEIGHT_FACTOR, {
        url: input.bookingUrl,
      });
    }
  });

  doc.setProperties({ title: "Bon podarunkowy", creator: "MyHelper" });
  return new Uint8Array(doc.output("arraybuffer"));
}
