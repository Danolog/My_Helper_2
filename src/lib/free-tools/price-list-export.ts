"use client";

import {
  PRICE_LIST_FOOTER,
  SQUARE_IMAGE,
  formatServiceDuration,
  formatServicePrice,
  priceListFileName,
  priceListTitle,
  squareImageLayout,
  type PriceList,
  type PriceListService,
} from "@/lib/free-tools/price-list";
import { loadReportFonts, registerReportFonts } from "@/lib/pdf-export";

/**
 * Pobranie cennika jako PDF (A4 do druku) i jako grafika kwadratowa na
 * Instagram (PNG). Wszystko powstaje w przeglądarce; jedyne pobrania to pliki
 * czcionki z własnej domeny (PDF). Moduł ładowany dynamicznie po kliknięciu,
 * razem z jsPDF.
 *
 * Funkcje nie rzucają: zwracają `true` po zapisie pliku, `false` przy błędzie —
 * komunikat pokazuje strona.
 */

/** A4 w pionie, mm. */
const PAGE_WIDTH_MM = 210;
const PAGE_HEIGHT_MM = 297;
const MARGIN_MM = 20;
const CONTENT_WIDTH_MM = PAGE_WIDTH_MM - MARGIN_MM * 2;
/** Kolumna ceny po prawej; nazwa usługi zawija się przed nią. */
const PRICE_COLUMN_MM = 40;
const NAME_WIDTH_MM = CONTENT_WIDTH_MM - PRICE_COLUMN_MM - 4;
const FOOTER_SPACE_MM = 18;

const TITLE_FONT_PT = 24;
const SUBTITLE_FONT_PT = 12;
const NAME_FONT_PT = 12;
const DURATION_FONT_PT = 10;
const FOOTER_FONT_PT = 8;
const LINE_HEIGHT_FACTOR = 1.3;
const ROW_GAP_MM = 4;
const PT_TO_MM = 25.4 / 72;

/** Kolory z tokenów jasnego motywu (globals.css): tekst, tekst pomocniczy, akcent, ramka. */
const COLOR_TEXT = "#2A211B";
const COLOR_MUTED = "#6B5D52";
const COLOR_ACCENT = "#A9492A";
const COLOR_BORDER = "#E6DCD0";
const COLOR_BACKGROUND = "#F8F4EE";

type JsPdfDocument = InstanceType<typeof import("jspdf").default>;

function lineHeightMm(fontPt: number): number {
  return fontPt * PT_TO_MM * LINE_HEIGHT_FACTOR;
}

function drawPdfFooter(doc: JsPdfDocument, fontFamily: string): void {
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(FOOTER_FONT_PT);
  doc.setTextColor(COLOR_MUTED);
  doc.text(PRICE_LIST_FOOTER, PAGE_WIDTH_MM / 2, PAGE_HEIGHT_MM - MARGIN_MM / 2, { align: "center" });
}

function drawPdfHeader(doc: JsPdfDocument, fontFamily: string, priceList: PriceList): number {
  let y = MARGIN_MM;
  doc.setTextColor(COLOR_TEXT);
  doc.setFont(fontFamily, "bold");
  doc.setFontSize(TITLE_FONT_PT);
  const titleLines: string[] = doc.splitTextToSize(priceListTitle(priceList), CONTENT_WIDTH_MM);
  doc.text(titleLines, MARGIN_MM, y, { baseline: "top", lineHeightFactor: LINE_HEIGHT_FACTOR });
  y += titleLines.length * lineHeightMm(TITLE_FONT_PT);
  if (priceList.salonName !== "") {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(SUBTITLE_FONT_PT);
    doc.setTextColor(COLOR_MUTED);
    doc.text("Cennik", MARGIN_MM, y, { baseline: "top" });
    y += lineHeightMm(SUBTITLE_FONT_PT);
  }
  return y + ROW_GAP_MM * 2;
}

function pdfRowHeight(doc: JsPdfDocument, fontFamily: string, service: PriceListService): { nameLines: string[]; height: number } {
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(NAME_FONT_PT);
  const nameLines: string[] = doc.splitTextToSize(service.name, NAME_WIDTH_MM);
  const durationHeight = service.duration === null ? 0 : lineHeightMm(DURATION_FONT_PT);
  return { nameLines, height: nameLines.length * lineHeightMm(NAME_FONT_PT) + durationHeight + ROW_GAP_MM * 2 };
}

function drawPdfRow(doc: JsPdfDocument, fontFamily: string, service: PriceListService, nameLines: string[], top: number): void {
  const textTop = top + ROW_GAP_MM;
  doc.setTextColor(COLOR_TEXT);
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(NAME_FONT_PT);
  doc.text(nameLines, MARGIN_MM, textTop, { baseline: "top", lineHeightFactor: LINE_HEIGHT_FACTOR });

  doc.setFont(fontFamily, "bold");
  doc.setTextColor(COLOR_ACCENT);
  doc.text(formatServicePrice(service.price), PAGE_WIDTH_MM - MARGIN_MM, textTop, { align: "right", baseline: "top" });

  if (service.duration !== null) {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(DURATION_FONT_PT);
    doc.setTextColor(COLOR_MUTED);
    const durationTop = textTop + nameLines.length * lineHeightMm(NAME_FONT_PT);
    doc.text(formatServiceDuration(service.duration), MARGIN_MM, durationTop, { baseline: "top" });
  }
}

/**
 * PDF A4: tytuł, usługi w wierszach (nazwa i czas po lewej, cena po prawej),
 * kolejne strony przy długim cenniku, dopisek w stopce każdej strony. Bez
 * czcionki z polskimi literami pliku nie robimy: wydruk bez ogonków wisiałby
 * w salonie latami.
 */
export async function downloadPriceListPdf(priceList: PriceList): Promise<boolean> {
  try {
    const [{ default: jsPDF }, fonts] = await Promise.all([import("jspdf"), loadReportFonts()]);
    if (!fonts) return false;
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const fontFamily = registerReportFonts(doc, fonts);

    let y = drawPdfHeader(doc, fontFamily, priceList);
    for (const service of priceList.services) {
      const { nameLines, height } = pdfRowHeight(doc, fontFamily, service);
      if (y + height > PAGE_HEIGHT_MM - FOOTER_SPACE_MM) {
        drawPdfFooter(doc, fontFamily);
        doc.addPage();
        y = MARGIN_MM;
      }
      drawPdfRow(doc, fontFamily, service, nameLines, y);
      y += height;
      doc.setDrawColor(COLOR_BORDER);
      doc.setLineWidth(0.2);
      doc.line(MARGIN_MM, y, PAGE_WIDTH_MM - MARGIN_MM, y);
    }
    drawPdfFooter(doc, fontFamily);
    doc.save(priceListFileName(priceList.salonName, "pdf"));
    return true;
  } catch {
    return false;
  }
}

/** Tekst przycięty z wielokropkiem do zadanej szerokości (nazwy usług na grafice). */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** Krój strony (zmienna CSS fontu aplikacji), z bezszeryfowym zapasowym. */
function pageFontFamily(): string {
  return getComputedStyle(document.body).fontFamily || "sans-serif";
}

function drawSquareImage(ctx: CanvasRenderingContext2D, priceList: PriceList): void {
  const { size, padding, headerHeight } = SQUARE_IMAGE;
  const layout = squareImageLayout(priceList.services.length);
  const font = pageFontFamily();
  const contentWidth = size - padding * 2;

  ctx.fillStyle = COLOR_BACKGROUND;
  ctx.fillRect(0, 0, size, size);

  ctx.textBaseline = "middle";
  ctx.fillStyle = COLOR_TEXT;
  ctx.font = `700 64px ${font}`;
  ctx.textAlign = "left";
  ctx.fillText(fitText(ctx, priceListTitle(priceList), contentWidth), padding, padding + 60);
  if (priceList.salonName !== "") {
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = `400 32px ${font}`;
    ctx.fillText("Cennik", padding, padding + 130);
  }

  const priceWidth = 260;
  let y = padding + headerHeight;
  for (const service of priceList.services.slice(0, layout.visibleCount)) {
    const centerY = y + layout.rowHeight / 2;
    ctx.textAlign = "left";
    ctx.fillStyle = COLOR_TEXT;
    ctx.font = `400 ${layout.fontSize}px ${font}`;
    const label = service.duration === null ? service.name : `${service.name} · ${formatServiceDuration(service.duration)}`;
    ctx.fillText(fitText(ctx, label, contentWidth - priceWidth), padding, centerY);

    ctx.textAlign = "right";
    ctx.fillStyle = COLOR_ACCENT;
    ctx.font = `700 ${layout.fontSize}px ${font}`;
    ctx.fillText(formatServicePrice(service.price), size - padding, centerY);

    y += layout.rowHeight;
    ctx.fillStyle = COLOR_BORDER;
    ctx.fillRect(padding, y - 1, contentWidth, 2);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = COLOR_MUTED;
  ctx.font = `400 24px ${font}`;
  ctx.fillText(PRICE_LIST_FOOTER, size / 2, size - padding / 2 - 10);
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Zwolnienie adresu po starcie pobierania; od razu przerwałoby je w części przeglądarek.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** PNG 1080 × 1080 z usługami, które się mieszczą (`squareImageLayout`). */
export async function downloadPriceListImage(priceList: PriceList): Promise<boolean> {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SQUARE_IMAGE.size;
    canvas.height = SQUARE_IMAGE.size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    // Krój strony musi być wczytany, inaczej canvas narysuje tekst krojem zapasowym.
    await document.fonts?.ready;
    drawSquareImage(ctx, priceList);
    const blob = await canvasToPngBlob(canvas);
    if (!blob) return false;
    saveBlob(blob, priceListFileName(priceList.salonName, "png"));
    return true;
  } catch {
    return false;
  }
}
