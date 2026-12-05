"use client";

import { toast } from "sonner";
import { QR_MARGIN_MODULES, buildQrMatrix } from "@/components/dashboard/booking-link-qr";
import { INVITE_CARD_PDF_ERROR, INVITE_CARD_SENTENCE } from "@/lib/client-import/invite-texts";
import { loadReportFonts, registerReportFonts } from "@/lib/pdf-export";

/**
 * Kartki do druku (Mila M-3): jedna strona A4 z czterema kartkami A6 do
 * wycięcia. Na każdej kartce tekst B, kod QR i link. Bez logo, bez nazwy
 * salonu i bez danych klientek — generator dostaje tylko publiczny krótki
 * adres salonu (do kodu i podpisu) i slug (do nazwy pliku).
 *
 * Moduł ładowany dynamicznie po kliknięciu, razem z jsPDF. Wszystko powstaje
 * w przeglądarce; jedyne pobrania to pliki czcionki z własnej domeny.
 */

/** A4 w pionie, mm. */
const PAGE_WIDTH_MM = 210;
const PAGE_HEIGHT_MM = 297;

/** Kartki A6: 2 × 2 na stronie A4. */
const CARD_COLUMNS = 2;
const CARD_ROWS = 2;
const CARD_WIDTH_MM = PAGE_WIDTH_MM / CARD_COLUMNS;
const CARD_HEIGHT_MM = PAGE_HEIGHT_MM / CARD_ROWS;

/** Bok kodu QR (bez strefy ciszy): ok. 5 cm, czytelny z ok. 50 cm. */
export const INVITE_CARD_QR_MM = 50;

/** Tekst B: duży, czytelny z fotela. */
const SENTENCE_FONT_PT = 18;
/** Link: co najmniej 12 pt (Mila M-3). */
const LINK_FONT_PT = 12;

/** Margines treści od krawędzi kartki — wystarcza też drukarkom bez druku do krawędzi. */
const CARD_PADDING_MM = 10;
/** Odstęp między zdaniem, kodem i linkiem. */
const BLOCK_GAP_MM = 8;
const LINE_HEIGHT_FACTOR = 1.25;
const PT_TO_MM = 25.4 / 72;

/** Linie cięcia: cienkie, szare, przerywane. */
const CUT_LINE_WIDTH_MM = 0.2;
const CUT_LINE_GRAY = 160;
const CUT_LINE_DASH_MM = [2, 2];

type JsPdfDocument = InstanceType<typeof import("jspdf").default>;

export function inviteCardsPdfFileName(slug: string): string {
  return `kartki-${slug}.pdf`;
}

function textBlockHeight(lines: number, fontPt: number): number {
  return lines * fontPt * PT_TO_MM * LINE_HEIGHT_FACTOR;
}

/** Ciemne moduły kodu wierszami, jako ciągi sąsiednich modułów (mniej prostokątów w PDF). */
function drawQr(doc: JsPdfDocument, url: string, left: number, top: number): void {
  const matrix = buildQrMatrix(url);
  const codeModules = matrix.length - QR_MARGIN_MODULES * 2;
  const moduleMm = INVITE_CARD_QR_MM / codeModules;
  doc.setFillColor(0, 0, 0);
  matrix.forEach((cells, row) => {
    let col = 0;
    while (col < cells.length) {
      if (!cells[col]) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < cells.length && cells[col]) col += 1;
      doc.rect(
        left + (start - QR_MARGIN_MODULES) * moduleMm,
        top + (row - QR_MARGIN_MODULES) * moduleMm,
        (col - start) * moduleMm,
        moduleMm,
        "F"
      );
    }
  });
}

/** Jedna kartka: zdanie, kod QR i link, wyśrodkowane w pionie i poziomie. */
function drawCard(doc: JsPdfDocument, url: string, fontFamily: string, cardLeft: number, cardTop: number): void {
  const centerX = cardLeft + CARD_WIDTH_MM / 2;
  const textWidth = CARD_WIDTH_MM - CARD_PADDING_MM * 2;

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(SENTENCE_FONT_PT);
  const sentenceLines: string[] = doc.splitTextToSize(INVITE_CARD_SENTENCE, textWidth);
  const sentenceHeight = textBlockHeight(sentenceLines.length, SENTENCE_FONT_PT);

  doc.setFont(fontFamily, "normal");
  doc.setFontSize(LINK_FONT_PT);
  const linkLines: string[] = doc.splitTextToSize(url, textWidth);
  const linkHeight = textBlockHeight(linkLines.length, LINK_FONT_PT);

  const contentHeight = sentenceHeight + BLOCK_GAP_MM + INVITE_CARD_QR_MM + BLOCK_GAP_MM + linkHeight;
  const top = cardTop + (CARD_HEIGHT_MM - contentHeight) / 2;
  const qrTop = top + sentenceHeight + BLOCK_GAP_MM;
  const linkTop = qrTop + INVITE_CARD_QR_MM + BLOCK_GAP_MM;

  doc.setTextColor(0, 0, 0);
  doc.setFont(fontFamily, "bold");
  doc.setFontSize(SENTENCE_FONT_PT);
  doc.text(sentenceLines, centerX, top, { align: "center", baseline: "top", lineHeightFactor: LINE_HEIGHT_FACTOR });

  drawQr(doc, url, centerX - INVITE_CARD_QR_MM / 2, qrTop);

  doc.setFont(fontFamily, "normal");
  doc.setFontSize(LINK_FONT_PT);
  doc.text(linkLines, centerX, linkTop, { align: "center", baseline: "top", lineHeightFactor: LINE_HEIGHT_FACTOR });
}

function drawCutLines(doc: JsPdfDocument): void {
  doc.setDrawColor(CUT_LINE_GRAY, CUT_LINE_GRAY, CUT_LINE_GRAY);
  doc.setLineWidth(CUT_LINE_WIDTH_MM);
  doc.setLineDashPattern(CUT_LINE_DASH_MM, 0);
  doc.line(CARD_WIDTH_MM, 0, CARD_WIDTH_MM, PAGE_HEIGHT_MM);
  doc.line(0, CARD_HEIGHT_MM, PAGE_WIDTH_MM, CARD_HEIGHT_MM);
  doc.setLineDashPattern([], 0);
}

/**
 * Pobiera PDF z czterema kartkami. Zwraca true po zapisie pliku. Przy błędzie
 * pokazuje toast i zwraca false — bez logowania (kliknięcia w sekcji zaproszeń
 * niczego nie logują). Gdy czcionka z polskimi literami się nie pobierze,
 * kartek nie robimy: wydruk bez ogonków wisiałby w salonie latami.
 */
export async function downloadInviteCardsPdf({ url, slug }: { url: string; slug: string }): Promise<boolean> {
  try {
    const [{ default: jsPDF }, fonts] = await Promise.all([import("jspdf"), loadReportFonts()]);
    if (!fonts) {
      toast.error(INVITE_CARD_PDF_ERROR);
      return false;
    }
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const fontFamily = registerReportFonts(doc, fonts);
    for (let row = 0; row < CARD_ROWS; row += 1) {
      for (let col = 0; col < CARD_COLUMNS; col += 1) {
        drawCard(doc, url, fontFamily, col * CARD_WIDTH_MM, row * CARD_HEIGHT_MM);
      }
    }
    drawCutLines(doc);
    doc.save(inviteCardsPdfFileName(slug));
    return true;
  } catch {
    toast.error(INVITE_CARD_PDF_ERROR);
    return false;
  }
}
