"use client";

import { toast } from "sonner";
import { logger } from "@/lib/logger";

export interface PDFReportOptions {
  title: string;
  subtitle?: string;
  dateRange?: { from: string; to: string } | undefined;
  summaryCards?: Array<{ label: string; value: string }>;
  tables?: Array<{
    title: string;
    headers: string[];
    rows: string[][];
    footerRow?: string[];
  }>;
  filename: string;
}

/**
 * Czcionka raportu z polskimi literami. Wbudowana Helvetica w jsPDF ma tylko
 * WinAnsi, więc „ą”, „ł”, „ż” wychodziły w PDF jako krzaki. Pliki TTF leżą
 * w `public/fonts/` (Noto Sans, licencja OFL — `public/fonts/OFL.txt`) i są
 * pobierane z własnej domeny przy generowaniu (CSP: connect-src 'self').
 * Sumy sha256 plików pilnuje `__tests__/lib/pdf-export-fonts.test.ts`.
 */
const REPORT_FONT_FAMILY = "NotoSans";
const FALLBACK_FONT_FAMILY = "helvetica";

const REPORT_FONT_FILES = [
  { style: "normal", fileName: "NotoSans-Regular.ttf" },
  { style: "bold", fileName: "NotoSans-Bold.ttf" },
] as const;

const REPORT_FONT_BASE_URL = "/fonts/";

type FontStyle = (typeof REPORT_FONT_FILES)[number]["style"];

export interface LoadedFontFile {
  style: FontStyle;
  fileName: string;
  base64: string;
}

/** Zamiana polskich liter dla awaryjnej Helvetiki (bez nich PDF ma krzaki). */
const POLISH_TO_ASCII: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
};

const POLISH_LETTERS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g;

function stripPolishLetters(text: string): string {
  return text.replace(POLISH_LETTERS, (letter) => POLISH_TO_ASCII[letter] ?? letter);
}

/** Bajty TTF → base64 dla `addFileToVFS` (porcjami, by nie przekroczyć limitu argumentów). */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

/**
 * Sygnatura sfnt pliku TrueType (wersja 1.0: bajty 00 01 00 00). Odpowiedź 200,
 * która nie jest TTF (strona błędu hostingu, przepisana ścieżka), nie wywołuje
 * wyjątku w jsPDF — psuje tylko tekst w PDF, więc sprawdzamy ją przed rejestracją.
 */
const TRUETYPE_SIGNATURE = [0x00, 0x01, 0x00, 0x00] as const;

function hasTrueTypeSignature(buffer: ArrayBuffer): boolean {
  const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, TRUETYPE_SIGNATURE.length));
  return (
    header.length === TRUETYPE_SIGNATURE.length &&
    TRUETYPE_SIGNATURE.every((byte, index) => header[index] === byte)
  );
}

async function fetchReportFonts(): Promise<LoadedFontFile[] | null> {
  try {
    return await Promise.all(
      REPORT_FONT_FILES.map(async ({ style, fileName }) => {
        const url = `${REPORT_FONT_BASE_URL}${fileName}`;
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Pobranie czcionki ${url} nie powiodło się (HTTP ${response.status})`);
        }
        const buffer = await response.arrayBuffer();
        if (!hasTrueTypeSignature(buffer)) {
          throw new Error(`Plik ${url} nie jest czcionką TrueType (zła sygnatura)`);
        }
        return { style, fileName, base64: arrayBufferToBase64(buffer) };
      })
    );
  } catch (error) {
    logger.warn(
      "PDF: nie udało się pobrać czcionki Noto Sans, raport powstaje w Helvetice bez polskich liter",
      { error }
    );
    return null;
  }
}

/**
 * Pobrane czcionki na czas życia strony. VFS jsPDF jest osobny dla każdego
 * dokumentu, więc rejestracja się powtarza, ale pobranie i base64 (~1 MB) nie.
 * Nieudane pobranie nie zostaje w pamięci: kolejny eksport próbuje od nowa.
 */
let reportFontsCache: Promise<LoadedFontFile[] | null> | null = null;

/**
 * Pobiera oba kroje czcionki. Zwraca `null`, gdy którykolwiek się nie pobierze
 * albo nie jest plikiem TTF: raport i tak powstaje (Helvetica bez polskich liter),
 * a powód trafia do logu.
 */
export function loadReportFonts(): Promise<LoadedFontFile[] | null> {
  if (!reportFontsCache) {
    reportFontsCache = fetchReportFonts().then((fonts) => {
      if (!fonts) reportFontsCache = null;
      return fonts;
    });
  }
  return reportFontsCache;
}

/**
 * Rejestruje pobrane kroje w dokumencie (VFS jsPDF jest osobny dla każdego
 * dokumentu) i zwraca nazwę rodziny do `setFont`.
 */
export function registerReportFonts(
  doc: Pick<InstanceType<typeof import("jspdf").default>, "addFileToVFS" | "addFont">,
  fonts: LoadedFontFile[]
): string {
  for (const font of fonts) {
    doc.addFileToVFS(font.fileName, font.base64);
    doc.addFont(font.fileName, REPORT_FONT_FAMILY, font.style);
  }
  return REPORT_FONT_FAMILY;
}

/**
 * Generate a PDF report from structured data.
 * Uses jsPDF + jspdf-autotable for table rendering.
 *
 * jsPDF (~150 KB gzip) jest ladowany dynamicznie dopiero przy kliknieciu
 * eksportu — statyczny import wciagal go do initial bundle ~13 tras raportow.
 * Funkcja sama obsluguje bledy (toast), bo synchroniczne try/catch w call-site'ach
 * nie zlapie odrzuconej obietnicy.
 */
export async function generateReportPDF(options: PDFReportOptions): Promise<void> {
  try {
    const [{ default: jsPDF }, { default: autoTable }, fonts] = await Promise.all([
      import("jspdf"),
      import("jspdf-autotable"),
      loadReportFonts(),
    ]);
    renderReportPDF(jsPDF, autoTable, options, fonts);
  } catch (error) {
    logger.error("PDF export failed", { error });
    toast.error("Nie udało się wygenerować pliku PDF");
  }
}

function renderReportPDF(
  jsPDF: typeof import("jspdf").default,
  autoTable: typeof import("jspdf-autotable").default,
  options: PDFReportOptions,
  fonts: LoadedFontFile[] | null
): void {
  const {
    title,
    subtitle,
    dateRange,
    summaryCards,
    tables,
    filename,
  } = options;

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  // Rejestracja czcionki z polskimi literami; bez niej tekst traci ogonki,
  // bo Helvetica i tak by ich nie narysowała.
  const fontFamily = fonts ? registerReportFonts(doc, fonts) : FALLBACK_FONT_FAMILY;
  const pdfText = fonts ? (text: string) => text : stripPolishLetters;
  doc.setFont(fontFamily, "normal");

  const pageWidth = doc.internal.pageSize.getWidth();
  let yPos = 15;

  // Title
  doc.setFontSize(18);
  doc.setFont(fontFamily, "bold");
  doc.text(pdfText(title), pageWidth / 2, yPos, { align: "center" });
  yPos += 8;

  // Subtitle
  if (subtitle) {
    doc.setFontSize(11);
    doc.setFont(fontFamily, "normal");
    doc.setTextColor(100, 100, 100);
    doc.text(pdfText(subtitle), pageWidth / 2, yPos, { align: "center" });
    doc.setTextColor(0, 0, 0);
    yPos += 6;
  }

  // Date range
  if (dateRange) {
    doc.setFontSize(10);
    doc.setFont(fontFamily, "normal");
    doc.setTextColor(80, 80, 80);
    const dateText = `Okres: ${formatDatePL(dateRange.from)} - ${formatDatePL(dateRange.to)}`;
    doc.text(pdfText(dateText), pageWidth / 2, yPos, { align: "center" });
    doc.setTextColor(0, 0, 0);
    yPos += 4;
  }

  // Generation timestamp
  doc.setFontSize(8);
  doc.setTextColor(140, 140, 140);
  doc.text(
    `Wygenerowano: ${new Date().toLocaleString("pl-PL")}`,
    pageWidth / 2,
    yPos,
    { align: "center" }
  );
  doc.setTextColor(0, 0, 0);
  yPos += 8;

  // Separator line
  doc.setDrawColor(200, 200, 200);
  doc.setLineWidth(0.5);
  doc.line(14, yPos, pageWidth - 14, yPos);
  yPos += 8;

  // Summary cards
  if (summaryCards && summaryCards.length > 0) {
    doc.setFontSize(12);
    doc.setFont(fontFamily, "bold");
    doc.text("Podsumowanie", 14, yPos);
    yPos += 6;

    const cardWidth = (pageWidth - 28 - (summaryCards.length - 1) * 4) / Math.min(summaryCards.length, 4);
    const cardsPerRow = Math.min(summaryCards.length, 4);

    for (let i = 0; i < summaryCards.length; i += cardsPerRow) {
      const rowCards = summaryCards.slice(i, i + cardsPerRow);

      for (const card of rowCards) {
        const j = rowCards.indexOf(card);
        const x = 14 + j * (cardWidth + 4);

        // Card background
        doc.setFillColor(245, 245, 245);
        doc.roundedRect(x, yPos, cardWidth, 18, 2, 2, "F");

        // Card label
        doc.setFontSize(8);
        doc.setFont(fontFamily, "normal");
        doc.setTextColor(100, 100, 100);
        doc.text(pdfText(card.label), x + cardWidth / 2, yPos + 6, { align: "center" });

        // Card value
        doc.setFontSize(11);
        doc.setFont(fontFamily, "bold");
        doc.setTextColor(0, 0, 0);
        doc.text(pdfText(card.value), x + cardWidth / 2, yPos + 14, { align: "center" });
      }

      yPos += 24;
    }

    yPos += 4;
  }

  // Tables
  if (tables && tables.length > 0) {
    for (const table of tables) {
      // Check if we need a new page
      if (yPos > 250) {
        doc.addPage();
        yPos = 15;
      }

      // Table title
      doc.setFontSize(12);
      doc.setFont(fontFamily, "bold");
      doc.setTextColor(0, 0, 0);
      doc.text(pdfText(table.title), 14, yPos);
      yPos += 4;

      // Generate table
      autoTable(doc, {
        startY: yPos,
        head: [table.headers.map(pdfText)],
        body: table.rows.map((row) => row.map(pdfText)),
        ...(table.footerRow ? { foot: [table.footerRow.map(pdfText)] } : {}),
        theme: "striped",
        styles: {
          font: fontFamily,
        },
        headStyles: {
          fillColor: [41, 128, 185],
          textColor: [255, 255, 255],
          fontStyle: "bold",
          fontSize: 9,
          halign: "center",
        },
        bodyStyles: {
          fontSize: 9,
          cellPadding: 3,
        },
        footStyles: {
          fillColor: [220, 220, 220],
          textColor: [0, 0, 0],
          fontStyle: "bold",
          fontSize: 9,
        },
        alternateRowStyles: {
          fillColor: [248, 249, 250],
        },
        columnStyles: getColumnStyles(table.headers.length),
        margin: { left: 14, right: 14 },
        didDrawPage: () => {
          // Footer on each page
          const pageCount = doc.getNumberOfPages();
          doc.setFontSize(8);
          doc.setTextColor(150, 150, 150);
          doc.text(
            `Strona ${pageCount}`,
            pageWidth / 2,
            doc.internal.pageSize.getHeight() - 10,
            { align: "center" }
          );
          doc.text(
            "MyHelper - Raport",
            14,
            doc.internal.pageSize.getHeight() - 10
          );
        },
      });

      // Get the final Y position after the table
       
      yPos = (doc as any).lastAutoTable?.finalY + 10 || yPos + 40;
    }
  }

  // Save
  doc.save(filename);
}

function formatDatePL(dateStr: string): string {
  if (!dateStr) return "-";
  try {
    return new Date(dateStr + "T12:00:00").toLocaleDateString("pl-PL", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return dateStr;
  }
}

function getColumnStyles(columnCount: number): Record<number, { halign: "left" | "center" | "right" }> {
  const styles: Record<number, { halign: "left" | "center" | "right" }> = {};
  // First column left-aligned, rest right-aligned
  styles[0] = { halign: "left" };
  for (let i = 1; i < columnCount; i++) {
    styles[i] = { halign: "right" };
  }
  return styles;
}
