/**
 * PDF bonu, e-mail z PDF i wysyłka (PR bony 1b-ii, część B): treść bonu (sprzedawca, wartość,
 * data ważności, link rezerwacji, kod tylko w PDF), treść e-maila bez tekstu z formularza i bez
 * kodu, limit wysyłek na adres, porażki bez wyjątku i bez kodu/adresu w logach. Dane fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  readVoucherForDelivery: vi.fn(),
  recordVoucherCodeSent: vi.fn(),
  allowEmailToRecipient: vi.fn(),
  sendEmail: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/server/vouchers", () => ({
  readVoucherForDelivery: h.readVoucherForDelivery,
  recordVoucherCodeSent: h.recordVoucherCodeSent,
}));
vi.mock("@/lib/email-recipient-limit", () => ({ allowEmailToRecipient: h.allowEmailToRecipient }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: h.sendEmail,
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { deliverVoucherPdf, voucherBookingUrl } from "@/lib/server/voucher-delivery";
import { formatGr } from "@/lib/vouchers/money";
import { voucherSellerSentence } from "@/lib/vouchers/sale-texts";
import { renderVoucherPdfEmail } from "@/lib/vouchers/voucher-email";
import {
  formatVoucherValidUntil,
  renderVoucherPdf,
  VOUCHER_PDF_FILE_NAME,
  voucherPdfLines,
  voucherQrMatrix,
} from "@/lib/vouchers/voucher-pdf";

const SALON = "00000000-0000-4000-8000-00000000000a";
const VOUCHER = "66666666-6666-4666-8666-666666666666";
const CODE = "ABCD-EFGH-JKLM-NPQR";
const STAFF = { kind: "staff", userId: "owner-a" } as const;
const BUYER = "kupujaca@example.invalid";
const VALID_UNTIL = new Date("2027-12-07T10:00:00Z");
const SELLER = {
  name: "Salon Ala",
  legalName: "Anna Testowa Salon Ala",
  address: "ul. Testowa 1, 00-001 Warszawa",
  nip: "1234563218",
  email: "salon@example.invalid",
  phone: "+48 500 600 700",
};
const BOOKING = `https://app.example.invalid/salons/${SALON}/book`;
const PDF_INPUT = {
  code: CODE,
  title: "Bon 200 zł",
  kind: "amount" as const,
  serviceName: null,
  valueGr: 20000,
  vatKind: "multi_purpose" as const,
  validUntil: VALID_UNTIL,
  recipientName: "Ola",
  dedication: "Wszystkiego najlepszego!",
  bookingUrl: BOOKING,
  seller: SELLER,
};
const DELIVERY = {
  title: "Bon 200 zł",
  kind: "amount",
  serviceName: null,
  initialValueGr: 20000,
  vatKind: "multi_purpose",
  validUntil: VALID_UNTIL,
  buyerEmail: BUYER,
  recipientName: "Ola",
  dedication: "Sekretna dedykacja <b>",
  seller: SELLER,
};

/** Wydanie kodu jak przy ponownej wysyłce; test sprawdza, kiedy dostawa je woła. */
const obtainCode = vi.fn();

const texts = (lines: { text: string }[]) => lines.map((l) => l.text);
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid/");
  h.readVoucherForDelivery.mockResolvedValue({ ok: true, data: DELIVERY });
  h.recordVoucherCodeSent.mockResolvedValue({ recorded: true });
  h.allowEmailToRecipient.mockResolvedValue(true);
  h.sendEmail.mockResolvedValue({ success: true });
  obtainCode.mockResolvedValue({ ok: true, code: CODE });
});

describe("voucherPdfLines (treść bonu)", () => {
  it("bon na kwotę różnego przeznaczenia: wartość bez VAT, data jako data, dla kogo, dedykacja, sprzedawca, link", () => {
    const { top, bottom } = voucherPdfLines(PDF_INPUT);
    const all = [...texts(top), ...texts(bottom)];
    expect(all).toContain("Bon podarunkowy");
    expect(all).toContain(`Wartość bonu: ${formatGr(20000)}`);
    expect(all.join(" ")).not.toMatch(/VAT/);
    expect(all).toContain(`Ważny do: ${formatVoucherValidUntil(VALID_UNTIL)}`);
    expect(formatVoucherValidUntil(VALID_UNTIL)).toBe("7 grudnia 2027");
    expect(all).toContain("Dla: Ola");
    expect(all).toContain("Wszystkiego najlepszego!");
    expect(all).toEqual(expect.arrayContaining([SELLER.legalName, SELLER.address, `NIP: ${SELLER.nip}`, `E-mail: ${SELLER.email}`, `Telefon: ${SELLER.phone}`]));
    expect(all).toContain(`Zarezerwuj wizytę: ${BOOKING}`);
    expect(all).toContain(voucherSellerSentence(SELLER.legalName));
  });

  it("pełna nazwa firmy w bloku sprzedawcy i zdaniu o stronie umowy; nazwa salonu tylko w nagłówku", () => {
    const { top, bottom } = voucherPdfLines(PDF_INPUT);
    expect(texts(top)[1]).toBe(SELLER.name);
    const b = texts(bottom);
    expect(b[b.indexOf("Sprzedawca:") + 1]).toBe(SELLER.legalName);
    expect(b).toContain(voucherSellerSentence(SELLER.legalName));
    expect(b).not.toContain(SELLER.name);
    expect(b.join(" ")).not.toContain(voucherSellerSentence(SELLER.name));
  });

  it("bon na usługę jednego przeznaczenia: nazwa usługi i dopisek o VAT", () => {
    const all = texts(voucherPdfLines({ ...PDF_INPUT, kind: "service", serviceName: "Manicure", vatKind: "single_purpose" }).top);
    expect(all).toContain("Usługa: Manicure");
    expect(all.find((t) => t.startsWith("Wartość bonu"))).toBe(`Wartość bonu: ${formatGr(20000)} (Cena zawiera VAT.)`);
  });

  it("brzegi: bez obdarowanej, dedykacji, telefonu i linku → bez tych wierszy", () => {
    const { top, bottom } = voucherPdfLines({ ...PDF_INPUT, recipientName: null, dedication: null, bookingUrl: null, seller: { ...SELLER, phone: null } });
    const all = [...texts(top), ...texts(bottom)];
    expect(all.some((t) => t.startsWith("Dla:") || t.startsWith("Telefon:") || t.startsWith("Zarezerwuj"))).toBe(false);
  });
});

describe("renderVoucherPdf", () => {
  it("PDF z czcionką (polskie litery), kod QR z samym kodem; nazwa pliku bez kodu", () => {
    const pdf = renderVoucherPdf(PDF_INPUT);
    const head = Buffer.from(pdf.subarray(0, 5)).toString("latin1");
    expect(head).toBe("%PDF-");
    expect(Buffer.from(pdf).toString("latin1")).toContain("NotoSans");
    expect(VOUCHER_PDF_FILE_NAME).not.toContain(CODE);
    const matrix = voucherQrMatrix(CODE);
    expect(matrix.length).toBeGreaterThanOrEqual(21 + 8);
    expect(matrix[0]!.every((d) => !d)).toBe(true);
    expect(matrix[4]![4]).toBe(true);
  });

  it("długa dedykacja i tytuł zawijają się bez błędu", () => {
    const long = "Bardzo długa dedykacja ".repeat(20);
    expect(() => renderVoucherPdf({ ...PDF_INPUT, dedication: long, title: long.slice(0, 120) })).not.toThrow();
  });
});

describe("renderVoucherPdfEmail", () => {
  it("bez kodu, imienia obdarowanej i dedykacji; ze sprzedawcą, datą, linkiem; temat bez kodu", () => {
    const email = renderVoucherPdfEmail({
      title: "Bon 200 zł",
      valueGr: 20000,
      vatKind: "multi_purpose",
      validUntil: VALID_UNTIL,
      bookingUrl: BOOKING,
      seller: SELLER,
    });
    expect(email.subject).toBe("Bon podarunkowy z Salon Ala");
    const all = email.subject + email.html + email.text;
    expect(all).not.toContain(CODE);
    expect(all).not.toContain("Ola");
    expect(email.text).toContain("ważny do 7 grudnia 2027");
    expect(email.text).toContain(`Zarezerwuj wizytę: ${BOOKING}`);
    expect(email.text).toContain(`NIP: ${SELLER.nip}`);
    // Strona umowy: pełna nazwa firmy w danych sprzedawcy i zdaniu; nazwa salonu w temacie.
    expect(email.text).toContain(`Sprzedawca:\n${SELLER.legalName}\n`);
    expect(email.text).toContain(voucherSellerSentence(SELLER.legalName));
    expect(email.text).not.toContain(voucherSellerSentence(SELLER.name));
    expect(email.html).toContain(SELLER.legalName);
    expect(email.html).toContain("Zarezerwuj wizytę");
    expect(email.text).not.toMatch(/VAT/);
  });

  it("nazwa salonu i tytuł bonu są escapowane w HTML", () => {
    const email = renderVoucherPdfEmail({
      title: "<img src=x>",
      valueGr: 100,
      vatKind: "single_purpose",
      validUntil: VALID_UNTIL,
      bookingUrl: null,
      seller: { ...SELLER, name: "A&B <script>" },
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img src=x>");
    expect(email.text).not.toContain("Zarezerwuj");
    expect(email.text).toMatch(/VAT/);
  });
});

describe("renderVoucherPdfEmail: informacja salonu o danych osobowych", () => {
  const base = { title: "Bon 200 zł", valueGr: 20000, vatKind: "multi_purpose" as const, validUntil: VALID_UNTIL, bookingUrl: null, seller: SELLER };

  it("z adresem informacji → link w HTML i w tekście", () => {
    const email = renderVoucherPdfEmail({ ...base, privacyNoticeUrl: "https://salon.example.invalid/rodo" });
    expect(email.html).toContain('href="https://salon.example.invalid/rodo"');
    expect(email.text).toContain("Informacje Anna Testowa Salon Ala o przetwarzaniu danych osobowych: https://salon.example.invalid/rodo");
  });

  it("bez adresu albo z adresem spoza http(s) → bez linku", () => {
    for (const privacyNoticeUrl of [undefined, null, "javascript:alert(1)"]) {
      const email = renderVoucherPdfEmail({ ...base, privacyNoticeUrl });
      expect(email.text).not.toContain("o przetwarzaniu danych osobowych");
      expect(email.html).not.toContain("javascript:");
    }
  });
});

describe("voucherBookingUrl", () => {
  it("adres aplikacji bez końcowego ukośnika; adres nie-http → null", () => {
    expect(voucherBookingUrl(SALON)).toBe(BOOKING);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "javascript:alert(1)");
    expect(voucherBookingUrl(SALON)).toBeNull();
  });
});

describe("deliverVoucherPdf", () => {
  it("adres informacji salonu z opcji trafia do e-maila; bez opcji e-mail bez linku", async () => {
    await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF, { privacyNoticeUrl: "https://salon.example.invalid/rodo" });
    expect(h.sendEmail.mock.calls[0]![0].text).toContain("https://salon.example.invalid/rodo");
    await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF);
    expect(h.sendEmail.mock.calls[1]![0].text).not.toContain("o przetwarzaniu danych osobowych");
  });

  it("wysyłka: PDF w załączniku do kupującej, zdarzenie code_sent; kod i adres nie w logach", async () => {
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: true });
    expect(h.allowEmailToRecipient).toHaveBeenCalledWith(BUYER);
    const msg = h.sendEmail.mock.calls[0]![0];
    expect(msg).toMatchObject({ to: BUYER, salonId: SALON, subject: "Bon podarunkowy z Salon Ala" });
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0].filename).toBe(VOUCHER_PDF_FILE_NAME);
    expect(Buffer.from(msg.attachments[0].content.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(msg.html + msg.text + msg.subject).not.toContain(CODE);
    expect(msg.html + msg.text).not.toContain("Sekretna dedykacja");
    // Zdarzenie dostaje wysłany kod do porównania ze skrótem w bazie (warunek Ethana, PR #742).
    expect(h.recordVoucherCodeSent).toHaveBeenCalledWith(SALON, VOUCHER, STAFF, CODE);
    expect(logged()).not.toContain(CODE);
    expect(logged()).not.toContain(BUYER);
  });

  it("kolejność: odczyt i limit przed wydaniem kodu, kod przed wysyłką", async () => {
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: true });
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
    expect(order(h.readVoucherForDelivery)).toBeLessThan(order(h.allowEmailToRecipient));
    expect(order(h.allowEmailToRecipient)).toBeLessThan(order(obtainCode));
    expect(order(obtainCode)).toBeLessThan(order(h.sendEmail));
  });

  it("recipient_limit i seller_data_missing: bez wydania kodu (stary kod działa dalej)", async () => {
    h.allowEmailToRecipient.mockResolvedValue(false);
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "recipient_limit" });
    h.allowEmailToRecipient.mockResolvedValue(true);
    h.readVoucherForDelivery.mockResolvedValue({ ok: false, error: "seller_data_missing" });
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "seller_data_missing" });
    expect(obtainCode).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it.each(["not_found", "invalid_state"] as const)("wydanie kodu %s (zmiana w międzyczasie) → bez wysyłki", async (error) => {
    obtainCode.mockResolvedValue({ ok: false, error });
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: error });
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.recordVoucherCodeSent).not.toHaveBeenCalled();
  });

  it("limit wysyłek na adres albo błąd limitu → recipient_limit, bez wysyłki i zdarzenia", async () => {
    h.allowEmailToRecipient.mockResolvedValue(false);
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "recipient_limit" });
    h.allowEmailToRecipient.mockRejectedValue(new Error("redis down"));
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "recipient_limit" });
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.recordVoucherCodeSent).not.toHaveBeenCalled();
  });

  it.each(["not_found", "invalid_state", "seller_data_missing"] as const)("odczyt %s → bez wysyłki", async (error) => {
    h.readVoucherForDelivery.mockResolvedValue({ ok: false, error });
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: error });
    expect(h.allowEmailToRecipient).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("dostawca odrzucił → send_failed bez zdarzenia; wyjątek → error bez rzucania", async () => {
    h.sendEmail.mockResolvedValue({ success: false, error: "x" });
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "send_failed" });
    expect(h.recordVoucherCodeSent).not.toHaveBeenCalled();
    h.readVoucherForDelivery.mockRejectedValue(new Error(`boom ${CODE}`));
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason: "error" });
    expect(JSON.stringify(h.logger.warn.mock.calls)).toContain(VOUCHER);
  });

  it.each(["code_superseded", "invalid_state", "not_found"] as const)(
    "e-mail wyszedł, ale kod już nie działa (%s) → sent: false, bez zdarzenia, powód w logu bez kodu",
    async (reason) => {
      h.recordVoucherCodeSent.mockResolvedValue({ recorded: false, reason });
      expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: false, reason });
      expect(h.sendEmail).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(h.logger.warn.mock.calls)).toContain(reason);
      expect(logged()).not.toContain(CODE);
      expect(logged()).not.toContain(BUYER);
    }
  );

  it("e-mail wyszedł, zapis zdarzenia padł → nadal sent: true, błąd w logu", async () => {
    h.recordVoucherCodeSent.mockRejectedValue(new Error("db"));
    expect(await deliverVoucherPdf(SALON, VOUCHER, obtainCode, STAFF)).toEqual({ sent: true });
    expect(h.logger.error).toHaveBeenCalled();
  });
});

/**
 * Imię obdarowanej i dedykacja to dowolny tekst z formularza (Zod ogranicza tylko długość). Wyjątek
 * w renderze = bon zapłacony, którego nigdy nie da się wysłać (recenzja Leo, PR #742), więc PDF ma
 * powstać także z emoji, znakami spoza BMP i Latin-1, znakami sterującymi i bardzo długimi wyrazami.
 */
describe("renderVoucherPdf: nietypowe znaki z formularza", () => {
  const LONG_WORD = "Najserdeczniejszegożyczenia".repeat(12);
  const ODD_TEXT = {
    recipientName: `Оля 🎉 ${"Ż".repeat(60)}`.slice(0, 60),
    dedication: `Wszystkiego 🎂🌸 najlepszego! 𝒜𝓁𝒶 中文 Привет\nnowa linia\tTab ${LONG_WORD}`.slice(0, 300),
  };
  const isPdf = (pdf: Uint8Array) => Buffer.from(pdf.subarray(0, 5)).toString("latin1") === "%PDF-";

  it("rozmiar PDF z osadzonymi czcionkami: poniżej 2 MB (limit skrzynek i dostawcy)", () => {
    expect(renderVoucherPdf({ ...PDF_INPUT, ...ODD_TEXT }).byteLength).toBeLessThan(2 * 1024 * 1024);
  });

  it("z czcionką Noto Sans: nie rzuca i zwraca PDF", () => {
    expect(isPdf(renderVoucherPdf({ ...PDF_INPUT, ...ODD_TEXT }))).toBe(true);
    expect(isPdf(renderVoucherPdf({ ...PDF_INPUT, recipientName: LONG_WORD.slice(0, 60), dedication: LONG_WORD.slice(0, 300) }))).toBe(true);
  });

  it("bez plików czcionki (awaryjna Helvetica): nie rzuca i zwraca PDF", async () => {
    // Świeży moduł (pusta pamięć czcionek) i katalog roboczy bez public/fonts.
    vi.resetModules();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue("/nonexistent-voucher-fonts");
    try {
      const fallback = await import("@/lib/vouchers/voucher-pdf");
      const pdf = fallback.renderVoucherPdf({ ...PDF_INPUT, ...ODD_TEXT });
      expect(isPdf(pdf)).toBe(true);
      expect(Buffer.from(pdf).toString("latin1")).not.toContain("NotoSans");
      // Jedno ostrzeżenie na proces, bez treści błędu (ścieżki pliku).
      fallback.renderVoucherPdf(PDF_INPUT);
      const fontWarnings = h.logger.warn.mock.calls.filter(([m]) => String(m).includes("font"));
      expect(fontWarnings).toHaveLength(1);
      expect(JSON.stringify(fontWarnings)).not.toContain("nonexistent");
      // Porażka nie jest zapamiętana: po powrocie plików ten sam moduł wraca do Noto Sans.
      cwd.mockRestore();
      expect(Buffer.from(fallback.renderVoucherPdf(PDF_INPUT)).toString("latin1")).toContain("NotoSans");
    } finally {
      cwd.mockRestore();
      vi.resetModules();
    }
  });
});
