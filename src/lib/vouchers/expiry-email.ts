/**
 * E-mail do kupującej o wygaśnięciu zamówienia bonu bez potwierdzonej wpłaty (PR bony B2, cron
 * `/api/cron/voucher-orders-expiry`). Informacja przed zamówieniem zapowiada wygaśnięcie po
 * `VOUCHER_ORDER_EXPIRY_HOURS` i zwrot wpłaty przez salon (`voucherPreContractInfo`); ten e-mail
 * mówi kupującej, że to nastąpiło i do kogo się zwrócić.
 *
 * Bez żadnego tekstu z formularza (imię kupującej, imię obdarowanej, dedykacja), jak e-mail
 * zamówienia: adres podała osoba niezalogowana, więc treść składa się wyłącznie z danych salonu
 * i bonu z oferty salonu. Wysyłka idzie przez ten sam limit na adres odbiorcy.
 */
import { renderEmailLayout } from "@/lib/email";
import { escapeHtml } from "@/lib/escape-html";
import { formatGr } from "./money";
import { VOUCHER_ORDER_EXPIRY_HOURS, VOUCHER_WITHDRAWAL_DAYS, voucherSellerSentence, voucherValueNote } from "./sale-texts";
import type { VoucherVatKind } from "./constants";

export interface VoucherExpiryEmailInput {
  title: string;
  grossGr: number;
  vatKind: VoucherVatKind;
  orderedAt: Date;
  seller: { name: string; legalName: string | null; email: string | null; phone: string | null };
}

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

/** Zdania e-maila w kolejności (wspólne dla HTML i tekstu). */
export function voucherExpiryEmailLines(input: VoucherExpiryEmailInput): { intro: string[]; contact: string[]; outro: string[] } {
  const { seller } = input;
  // Wyjątek od zasady „bez podstawiania” nazwy salonu za pełną nazwę firmy (decyzja Ryana, PR #794):
  // ten e-mail informuje o niezawarciu umowy i zwrocie wpłaty, zamówienie jest już anulowane
  // w transakcji, a e-maila nie da się wysłać ponownie, więc wstrzymanie go przy pustym polu
  // odcięłoby kupującą od informacji. Nie kopiować do PDF bonu ani e-maila zamówienia: tam brak
  // firmy blokuje wysyłkę (`seller_data_missing`). Temat zostaje z nazwą salonu.
  const party = seller.legalName ?? seller.name;
  const valueNote = voucherValueNote(input.vatKind);
  return {
    intro: [
      "Dzień dobry,",
      `zamówienie bonu „${input.title}” o wartości ${formatGr(input.grossGr)}${valueNote ? ` (${valueNote})` : ""}, złożone ${DATE_PL.format(input.orderedAt)}, wygasło, bo salon nie potwierdził wpłaty w ciągu ${VOUCHER_ORDER_EXPIRY_HOURS} godzin.`,
      "Bon nie zostanie wysłany.",
      `Jeśli wpłata została już wysłana, salon zwróci ją w ciągu ${VOUCHER_WITHDRAWAL_DAYS} dni tym samym sposobem. W sprawie wpłaty albo nowego zamówienia skontaktuj się z salonem:`,
    ],
    contact: [
      party,
      ...(seller.email ? [`E-mail: ${seller.email}`] : []),
      ...(seller.phone ? [`Telefon: ${seller.phone}`] : []),
    ],
    outro: [voucherSellerSentence(party)],
  };
}

export function renderVoucherExpiryEmail(input: VoucherExpiryEmailInput): { subject: string; html: string; text: string } {
  const subject = `Zamówienie bonu w ${input.seller.name} wygasło`;
  const { intro, contact, outro } = voucherExpiryEmailLines(input);

  const p = (s: string) => `<p style="margin:0 0 12px;">${escapeHtml(s)}</p>`;
  const list = (items: string[]) =>
    `<ul style="margin:0 0 16px;padding-left:18px;">${items.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`;

  const body = [...intro.map(p), list(contact), ...outro.map(p)].join("\n");
  const text = [...intro, ...contact, "", ...outro].join("\n");
  return { subject, html: renderEmailLayout(subject, body), text };
}
