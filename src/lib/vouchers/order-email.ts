/**
 * E-mail z potwierdzeniem zamówienia bonu (PR bony 1b-ii): dane przelewu BLIK, dane salonu
 * (sprzedawcy), informacje o umowie i wzór formularza odstąpienia (Ryan, warunek 1b pkt 5;
 * ocena prawna 3.2). Bez kodu bonu: bon w PDF idzie dopiero po oznaczeniu wpłaty.
 *
 * Adres kupującej służy tylko do tego zamówienia: e-mail jest transakcyjny, adres nie trafia
 * na żadną listę marketingową.
 *
 * Bez żadnego tekstu z formularza (imię kupującej, imię obdarowanej, dedykacja): adres podaje
 * osoba niezalogowana, więc e-mail może trafić do obcej skrzynki. Treść składa się wyłącznie
 * z danych salonu i zamówienia (nazwa bonu z oferty salonu, kwota, BLIK, wzór odstąpienia),
 * żeby nie dało się nią przemycić cudzej wiadomości pod szyldem salonu.
 */
import { renderEmailLayout } from "@/lib/email";
import { escapeHtml } from "@/lib/escape-html";
import { formatGr } from "./money";
import { voucherPreContractInfo, voucherSellerSentence, voucherValueNote } from "./sale-texts";
import type { VoucherVatKind } from "./constants";

export interface VoucherOrderEmailInput {
  title: string;
  grossGr: number;
  vatKind: VoucherVatKind;
  validityMonths: number;
  transferTitle: string;
  blikPhone: string;
  orderedAt: Date;
  /** `name` tylko w temacie; strona umowy, adresat odstąpienia i odbiorca wpłaty to `legalName` (pełna nazwa firmy). */
  seller: {
    name: string;
    legalName: string;
    address: string;
    nip: string;
    email: string;
    phone: string | null;
    privacyNoticeUrl: string | null;
  };
}

/**
 * Wzór formularza odstąpienia od umowy (załącznik nr 2 do ustawy z 30 maja 2014 r. o prawach
 * konsumenta) z salonem jako adresatem: pełna nazwa firmy, bo odstąpienie kieruje się do strony umowy.
 */
export function voucherWithdrawalFormLines(seller: { legalName: string; address: string; email: string }): string[] {
  return [
    "Wzór formularza odstąpienia od umowy",
    "(formularz ten należy wypełnić i odesłać tylko w przypadku chęci odstąpienia od umowy)",
    `Adresat: ${seller.legalName}, ${seller.address}, e-mail: ${seller.email}`,
    "Ja/My(*) niniejszym informuję/informujemy(*) o moim/naszym odstąpieniu od umowy sprzedaży następujących rzeczy(*) umowy dostawy następujących rzeczy(*) umowy o dzieło polegającej na wykonaniu następujących rzeczy(*)/o świadczenie następującej usługi(*)",
    "Data zawarcia umowy(*)/odbioru(*)",
    "Imię i nazwisko konsumenta(-ów)",
    "Adres konsumenta(-ów)",
    "Podpis konsumenta(-ów) (tylko jeżeli formularz jest przesyłany w wersji papierowej)",
    "Data",
    "(*) Niepotrzebne skreślić.",
  ];
}

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

export function renderVoucherOrderEmail(input: VoucherOrderEmailInput): { subject: string; html: string; text: string } {
  const { seller } = input;
  const amount = formatGr(input.grossGr);
  const valueNote = voucherValueNote(input.vatKind);
  const subject = `Zamówienie bonu w ${seller.name}: dane do wpłaty`;
  const sellerLines = [
    seller.legalName,
    seller.address,
    `NIP: ${seller.nip}`,
    `E-mail: ${seller.email}`,
    ...(seller.phone ? [`Telefon: ${seller.phone}`] : []),
  ];
  const info = voucherPreContractInfo(input.validityMonths).slice(1);
  const withdrawal = voucherWithdrawalFormLines(seller);
  const transfer = [
    `Numer telefonu BLIK: ${input.blikPhone}`,
    `Odbiorca: ${seller.legalName}`,
    `Kwota: ${amount}`,
    `Tytuł przelewu: ${input.transferTitle}`,
  ];

  const p = (s: string) => `<p style="margin:0 0 12px;">${escapeHtml(s)}</p>`;
  const list = (items: string[]) =>
    `<ul style="margin:0 0 16px;padding-left:18px;">${items.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`;
  const privacy = seller.privacyNoticeUrl
    ? `Informacje o przetwarzaniu danych przez salon: ${seller.privacyNoticeUrl}`
    : null;

  const body = [
    p("Dzień dobry,"),
    p(
      `dziękujemy za zamówienie bonu „${input.title}” o wartości ${amount}${valueNote ? ` (${valueNote})` : ""}, złożone ${DATE_PL.format(input.orderedAt)}.`
    ),
    p("Wpłać kwotę przelewem BLIK na telefon salonu:"),
    list(transfer),
    p(voucherSellerSentence(seller.legalName)),
    p("Sprzedawca:"),
    list(sellerLines),
    list(info),
    ...(privacy ? [p(privacy)] : []),
    `<div style="margin-top:16px;padding:12px;border:1px solid #ddd;font-size:12px;">${withdrawal.map(p).join("")}</div>`,
  ].join("\n");

  const text = [
    "Dzień dobry,",
    `dziękujemy za zamówienie bonu „${input.title}” o wartości ${amount}${valueNote ? ` (${valueNote})` : ""}, złożone ${DATE_PL.format(input.orderedAt)}.`,
    "",
    "Wpłać kwotę przelewem BLIK na telefon salonu:",
    ...transfer,
    "",
    voucherSellerSentence(seller.legalName),
    "Sprzedawca:",
    ...sellerLines,
    "",
    ...info,
    ...(privacy ? ["", privacy] : []),
    "",
    ...withdrawal,
  ].join("\n");

  return { subject, html: renderEmailLayout(subject, body), text };
}
