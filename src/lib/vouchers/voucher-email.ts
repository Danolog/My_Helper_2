/**
 * E-mail z PDF bonu do kupującej (PR bony 1b-ii, część B), po oznaczeniu wpłaty albo przy
 * ponownej wysyłce z panelu.
 *
 * Treść bez tekstu z formularza (imię kupującej, imię obdarowanej, dedykacja) i bez kodu bonu:
 * adres podała osoba niezalogowana, więc e-mail może trafić do obcej skrzynki (zgłoszenie
 * bezpieczeństwa sec-1b2, zasada z e-maila zamówienia). Imię obdarowanej, dedykacja i kod są tylko
 * w załączonym PDF. Temat ma nazwę salonu, bez kodu (temat trafia do `notifications`).
 */
import { renderEmailButton, renderEmailLayout } from "@/lib/email";
import { escapeHtml, safeHttpUrl } from "@/lib/escape-html";
import { formatGr } from "./money";
import { voucherSellerSentence, voucherValueNote } from "./sale-texts";
import { formatVoucherValidUntil } from "./voucher-pdf";
import type { VoucherVatKind } from "./constants";

export interface VoucherPdfEmailInput {
  title: string;
  valueGr: number;
  vatKind: VoucherVatKind;
  validUntil: Date;
  bookingUrl: string | null;
  /** `name` w temacie i zdaniu o wpłacie; `legalName` (pełna nazwa firmy) jako strona umowy i administrator danych. */
  seller: { name: string; legalName: string; address: string; nip: string; email: string; phone: string | null };
  /**
   * Informacja salonu o przetwarzaniu danych (`settingsJson.privacyNoticeUrl`) przy sprzedaży
   * w salonie: tam kupujący nie widzi formularza z klauzulą, więc link idzie w e-mailu z PDF.
   */
  privacyNoticeUrl?: string | null | undefined;
}

export function renderVoucherPdfEmail(input: VoucherPdfEmailInput): { subject: string; html: string; text: string } {
  const { seller } = input;
  const amount = formatGr(input.valueGr);
  const valueNote = voucherValueNote(input.vatKind);
  const subject = `Bon podarunkowy z ${seller.name}`;
  const intro = `${seller.name} potwierdził wpłatę. W załączniku jest bon „${input.title}” o wartości ${amount}${valueNote ? ` (${valueNote})` : ""}.`;
  const validity = `Bon jest ważny do ${formatVoucherValidUntil(input.validUntil)}. Kod bonu jest w pliku PDF.`;
  const sellerLines = [
    seller.legalName,
    seller.address,
    `NIP: ${seller.nip}`,
    `E-mail: ${seller.email}`,
    ...(seller.phone ? [`Telefon: ${seller.phone}`] : []),
  ];

  const privacyUrl = input.privacyNoticeUrl ? safeHttpUrl(input.privacyNoticeUrl) : null;
  const privacyLabel = `Informacje ${seller.legalName} o przetwarzaniu danych osobowych`;

  const p = (s: string) => `<p style="margin:0 0 12px;">${escapeHtml(s)}</p>`;
  const body = [
    p("Dzień dobry,"),
    p(intro),
    p(validity),
    ...(input.bookingUrl ? [renderEmailButton(input.bookingUrl, "Zarezerwuj wizytę")] : []),
    p(voucherSellerSentence(seller.legalName)),
    p("Sprzedawca:"),
    `<ul style="margin:0 0 16px;padding-left:18px;">${sellerLines.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`,
    ...(privacyUrl
      ? [`<p style="margin:0 0 12px;"><a href="${escapeHtml(privacyUrl)}">${escapeHtml(privacyLabel)}</a></p>`]
      : []),
  ].join("\n");

  const text = [
    "Dzień dobry,",
    intro,
    validity,
    ...(input.bookingUrl ? [`Zarezerwuj wizytę: ${input.bookingUrl}`] : []),
    "",
    voucherSellerSentence(seller.legalName),
    "Sprzedawca:",
    ...sellerLines,
    ...(privacyUrl ? ["", `${privacyLabel}: ${privacyUrl}`] : []),
  ].join("\n");

  return { subject, html: renderEmailLayout(subject, body), text };
}
