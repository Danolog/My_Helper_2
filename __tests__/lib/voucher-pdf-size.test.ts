/**
 * Rozmiar PDF bonu (dług D-772-2, recenzja Ethana #772): prawdziwy jsPDF i prawdziwe czcionki
 * Noto Sans z `public/fonts`. PDF idzie jako załącznik e-maila i jako base64 w odpowiedzi trasy
 * sprzedaży w salonie, więc musi być mały. Dane fikcyjne.
 */
import { describe, expect, it, vi } from "vitest";
import { renderVoucherPdf, type VoucherPdfInput } from "@/lib/vouchers/voucher-pdf";

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: log }));

/** Próg rozmiaru PDF bonu w bajtach. */
const MAX_PDF_BYTES = 400 * 1024;

const input: VoucherPdfInput = {
  code: "ABCD-EFGH-JKLM-NPQR",
  title: "Bon na strzyżenie i modelowanie",
  kind: "service",
  serviceName: "Strzyżenie damskie lub męskie",
  valueGr: 25000,
  vatKind: "single_purpose",
  validUntil: new Date("2027-12-07T10:00:00Z"),
  recipientName: "Łucja Żółkiewska",
  dedication: "Wszystkiego najlepszego z okazji urodzin! Zażółć gęślą jaźń.",
  bookingUrl: "https://example.invalid/s/salon-testowy",
  seller: {
    name: "Salon Testowy",
    legalName: "Anna Testowa Salon Testowy",
    address: "ul. Testowa 1, 00-001 Warszawa",
    nip: "1234563218",
    email: "salon@example.invalid",
    phone: "+48500600700",
  },
};

describe("renderVoucherPdf: rozmiar", () => {
  it("PDF z osadzoną czcionką Noto Sans ma mniej niż 400 KB", () => {
    const bytes = renderVoucherPdf(input);
    const head = Buffer.from(bytes).toString("latin1");
    // Czcionka naprawdę osadzona (bez awaryjnej Helvetiki), więc pomiar dotyczy pełnego bonu.
    expect(log.warn).not.toHaveBeenCalled();
    expect(head).toContain("NotoSans");
    expect(head.startsWith("%PDF-")).toBe(true);
    // Strumienie skompresowane (compress: true); bez kompresji ten bon ma ok. 221 KB, z nią ok. 87 KB.
    expect(head).toContain("/FlateDecode");
    expect(bytes.length).toBeLessThan(MAX_PDF_BYTES);
  });
});
