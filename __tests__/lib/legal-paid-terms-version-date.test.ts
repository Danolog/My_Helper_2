/**
 * Data w nagłówku regulaminu płatnego = `PAID_DOCS_VERSION` (recenzja #874, D1).
 *
 * Wersja regulaminu płatnego (rejestr dokumentów, akceptacja przy zakupie) i data
 * „Wersja: … · obowiązuje od: …” w treści regulaminu to ten sam dzień wdrożenia.
 * Przesunięcie wdrożenia zmienia oba miejsca naraz; rozjazd = czerwony test, zanim
 * salon zaakceptuje wersję, której data nie zgadza się z treścią.
 */
import { describe, expect, it } from "vitest";
import { TERMS_CONTENT_WITH_PAYMENTS } from "@/lib/legal/content/terms";
import { LEGAL_DOCUMENTS, PAID_DOCS_VERSION, PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";

const HEADER = /^Wersja: (\d{2})\.(\d{2})\.(\d{4}) · obowiązuje od: (\d{2})\.(\d{2})\.(\d{4})\n/;

/** Nagłówek regulaminu płatnego jako dwie daty ISO (wersja, obowiązuje od). */
function headerDates(content: string): { version: string; effective: string } {
  const m = HEADER.exec(content);
  if (!m) throw new Error("Brak nagłówka „Wersja: DD.MM.RRRR · obowiązuje od: DD.MM.RRRR” w regulaminie płatnym");
  return { version: `${m[3]}-${m[2]}-${m[1]}`, effective: `${m[6]}-${m[5]}-${m[4]}` };
}

describe("regulamin płatny: data nagłówka sprzężona z PAID_DOCS_VERSION", () => {
  it("PAID_DOCS_VERSION to data ISO RRRR-MM-DD", () => {
    expect(PAID_DOCS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("wersja i data obowiązywania w nagłówku = PAID_DOCS_VERSION", () => {
    expect(headerDates(TERMS_CONTENT_WITH_PAYMENTS)).toEqual({ version: PAID_DOCS_VERSION, effective: PAID_DOCS_VERSION });
  });

  it("rejestr dokumentów podaje tę samą wersję regulaminu (plany i płatności włączone)", () => {
    expect(PAID_TERMS_PUBLISHED).toBe(true);
    expect(LEGAL_DOCUMENTS.terms.version).toBe(PAID_DOCS_VERSION);
  });

  it("parser odrzuca nagłówek z inną datą (kontrola fałszywej zieleni)", () => {
    const shifted = TERMS_CONTENT_WITH_PAYMENTS.replace(/^Wersja: \d{2}\.\d{2}\.\d{4}/, "Wersja: 01.01.2030");
    expect(headerDates(shifted).version).not.toBe(PAID_DOCS_VERSION);
  });
});
