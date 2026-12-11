/**
 * Regulamin, polityka prywatności i lista podprocesorów w wersji z płatną
 * subskrypcją (warunek PR otwierającego zakup planu).
 *
 * Dopóki `PAID_TERMS_PUBLISHED` jest wyłączone, strony pokazują wersje bez
 * płatności, a rejestr podaje ich wersje. Wersje płatne sprawdzamy tu wprost:
 * liczby z kodu (ceny, dni łaski), punkty wymagane przed otwarciem zakupu
 * i gotowość do publikacji po przełączeniu flagi.
 */
import { describe, expect, it } from "vitest";
import { PLANS } from "@/lib/constants";
import { LEGAL_CONTENT, type LegalContent } from "@/lib/legal/content";
import { DPA_CONTENT } from "@/lib/legal/content/dpa";
import {
  PRIVACY_CONTENT,
  PRIVACY_CONTENT_WITHOUT_PAYMENTS,
  PRIVACY_CONTENT_WITH_PAYMENTS,
} from "@/lib/legal/content/privacy";
import {
  SUBPROCESSORS_CONTENT,
  SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS,
  SUBPROCESSORS_CONTENT_WITH_PAYMENTS,
} from "@/lib/legal/content/subprocessors";
import {
  PAID_TERMS_PUBLISHED as PAID_FROM_TERMS,
  TERMS_CONTENT,
  TERMS_CONTENT_WITHOUT_PAYMENTS,
  TERMS_CONTENT_WITH_PAYMENTS,
} from "@/lib/legal/content/terms";
import { withLegalChanges } from "@/lib/legal/content/variant";
import {
  LEGAL_DOCUMENTS,
  PAID_DOCS_VERSION,
  PAID_TERMS_PUBLISHED,
  PRIVACY_VERSION_WITH_PAYMENTS,
  PRIVACY_VERSION_WITHOUT_PAYMENTS,
  TERMS_VERSION_WITHOUT_PAYMENTS,
  type LegalDocuments,
} from "@/lib/legal/documents";
import { legalPublicationProblems } from "@/lib/legal/publication";
import { planGrossWithNetText } from "@/lib/plan-price";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { PAST_DUE_GRACE_DAYS } from "@/lib/subscription-predicates";

/** Fragment od nagłówka do następnego nagłówka drugiego poziomu. */
function section(content: string, heading: string): string {
  const start = content.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const end = content.indexOf("\n## ", start + heading.length + 1);
  return content.slice(start, end > start ? end : undefined);
}

/** Wersja „rrrr-mm-dd” z nagłówka „Wersja: dd.mm.rrrr · obowiązuje od: dd.mm.rrrr”. */
function headerVersion(content: string): string {
  const match = /^Wersja: (\d{2})\.(\d{2})\.(\d{4}) · obowiązuje od: (\d{2})\.(\d{2})\.(\d{4})\n/.exec(content);
  expect(match).not.toBeNull();
  const [, d, m, y, ed, em, ey] = match!;
  expect(`${ey}-${em}-${ed}`).toBe(`${y}-${m}-${d}`);
  return `${y}-${m}-${d}`;
}

const paidTerms12 = () => section(TERMS_CONTENT_WITH_PAYMENTS, "## 12. Okres próbny, plany i opłaty (salon)");
const paidTerms14 = () => section(TERMS_CONTENT_WITH_PAYMENTS, "## 14. Odstąpienie od umowy");

describe("przełącznik wersji płatnej", () => {
  it("flaga włączona przez PR otwierający zakup (PR5); terms.ts eksportuje tę samą flagę", () => {
    expect(PAID_TERMS_PUBLISHED).toBe(true);
    expect(PAID_FROM_TERMS).toBe(PAID_TERMS_PUBLISHED);
  });

  it("przy włączonej fladze strony i rejestr pokazują wersje płatne", () => {
    expect(TERMS_CONTENT).toBe(TERMS_CONTENT_WITH_PAYMENTS);
    expect(PRIVACY_CONTENT).toBe(PRIVACY_CONTENT_WITH_PAYMENTS);
    expect(SUBPROCESSORS_CONTENT).toBe(SUBPROCESSORS_CONTENT_WITH_PAYMENTS);
    expect(LEGAL_DOCUMENTS.terms.version).toBe(PAID_DOCS_VERSION);
    expect(LEGAL_DOCUMENTS.privacy.version).toBe(PRIVACY_VERSION_WITH_PAYMENTS);
    expect(LEGAL_DOCUMENTS.terms.version).not.toBe(TERMS_VERSION_WITHOUT_PAYMENTS);
    expect(PRIVACY_CONTENT_WITH_PAYMENTS).not.toBe(PRIVACY_CONTENT_WITHOUT_PAYMENTS);
    expect(SUBPROCESSORS_CONTENT).not.toBe(SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS);
  });

  // Wersje porównuje się wyłącznie równością (requiredLegalVersions, checkLegalAcceptance,
  // getDpaAcceptanceState, trasa zakupu), nie porządkiem dat: wersja płatna z dniem wdrożenia
  // (09.12.2026) może być wcześniejsza datą od wersji bez płatności (10.12.2026).
  it("wersja płatna różni się od obu wersji bez płatności (zgoda na inną wersję dostaje 409)", () => {
    expect(PAID_DOCS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(PAID_DOCS_VERSION).not.toBe(TERMS_VERSION_WITHOUT_PAYMENTS);
    // Polityki się nie akceptuje, więc jej wersja może być równa wersji bez płatności.
    expect(PRIVACY_VERSION_WITH_PAYMENTS).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("nagłówki wersji płatnych zgodne z rejestrem (regulamin PAID_DOCS_VERSION, polityka PRIVACY_VERSION_WITH_PAYMENTS)", () => {
    expect(headerVersion(TERMS_CONTENT_WITH_PAYMENTS)).toBe(PAID_DOCS_VERSION);
    expect(headerVersion(PRIVACY_CONTENT_WITH_PAYMENTS)).toBe(PRIVACY_VERSION_WITH_PAYMENTS);
    expect(headerVersion(TERMS_CONTENT_WITHOUT_PAYMENTS)).toBe(TERMS_VERSION_WITHOUT_PAYMENTS);
    expect(headerVersion(PRIVACY_CONTENT_WITHOUT_PAYMENTS)).toBe(PRIVACY_VERSION_WITHOUT_PAYMENTS);
    const [y, m, d] = PRIVACY_VERSION_WITH_PAYMENTS.split("-");
    expect(SUBPROCESSORS_CONTENT_WITH_PAYMENTS.startsWith(`Stan na: ${d}.${m}.${y}\n`)).toBe(true);
  });

  it("po przełączeniu flagi bramka publikacji przepuszcza wersje płatne", () => {
    const documents: LegalDocuments = {
      ...LEGAL_DOCUMENTS,
      terms: { ...LEGAL_DOCUMENTS.terms, version: PAID_DOCS_VERSION },
      privacy: { ...LEGAL_DOCUMENTS.privacy, version: PRIVACY_VERSION_WITH_PAYMENTS },
    };
    const content: LegalContent = {
      ...LEGAL_CONTENT,
      terms: TERMS_CONTENT_WITH_PAYMENTS,
      privacy: PRIVACY_CONTENT_WITH_PAYMENTS,
      subprocessors: SUBPROCESSORS_CONTENT_WITH_PAYMENTS,
    };
    expect(legalPublicationProblems(documents, content)).toEqual([]);
  });

  it("umowa powierzenia nie zmienia się z płatną subskrypcją", () => {
    expect(LEGAL_DOCUMENTS.dpa.version).toBe("2026-12-10");
    expect(DPA_CONTENT.startsWith("Wersja: 10.12.2026 · obowiązuje od: 10.12.2026\n")).toBe(true);
  });
});

describe("regulamin z płatną subskrypcją", () => {
  it("bez zdań o pilotażu i braku opłat", () => {
    expect(TERMS_CONTENT_WITH_PAYMENTS).not.toMatch(/pilota/);
    expect(TERMS_CONTENT_WITH_PAYMENTS).not.toContain("nie ma płatności do zwrotu");
    expect(TERMS_CONTENT_WITH_PAYMENTS).not.toContain("pkt 12.4–12.9");
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain(
      "funkcje AI według planu salonu (pkt 12.4–12.8; zakres planów Basic i Pro opisują pkt 12.5 i 12.6)",
    );
  });

  it("pkt 12.4: ceny brutto z rozbiciem, w formacie opisu strony", () => {
    const text = paidTerms12();
    expect(text).toContain(`Cena planu Basic to ${planGrossWithNetText(PLANS.basic.priceMonthly)} miesięcznie`);
    expect(text).toContain(`a planu Pro ${planGrossWithNetText(PLANS.pro.priceMonthly)} miesięcznie`);
    expect(planGrossWithNetText(PLANS.basic.priceMonthly)).toBe("60,27 zł brutto (49 zł netto + 23% VAT)");
    expect(planGrossWithNetText(PLANS.pro.priceMonthly)).toBe("97,17 zł brutto (79 zł netto + 23% VAT)");
  });

  it("pkt 12.3 i 12.9: Stripe, odnowienie co miesiąc, dni łaski z kodu, dane zostają", () => {
    const text = paidTerms12();
    expect(text).toContain("Płatność kartą obsługuje operator płatności Stripe.");
    expect(text).toContain("Subskrypcja odnawia się automatycznie co miesiąc");
    expect(text).toContain("liczony od dnia zakupu. Zakup planu w okresie próbnym kończy okres próbny.");
    expect(TERMS_CONTENT_WITHOUT_PAYMENTS).not.toContain("Zakup planu w okresie próbnym kończy okres próbny.");
    expect(text).toContain("Nie obciążymy salonu żadną opłatą bez jego wyraźnej zgody na cenę i warunki płatności.");
    expect(text).toContain(`salon ma ${PAST_DUE_GRACE_DAYS} dni na zapłatę`);
    expect(text).toContain("Potem panel przechodzi w tryb tylko do odczytu, a dane salonu zostają.");
  });

  it("pkt 12.10: obie zmiany planu e-mailem, nowa cena i wyraźna zgoda, od kolejnego okresu", () => {
    const text = paidTerms12();
    expect(text).toContain("10. **Zmiana planu.** W okresie próbnym salon ma funkcje planu Pro");
    expect(text).toContain(
      `Zmianę planu w opłaconej subskrypcji, z Basic na Pro albo z Pro na Basic, salon zgłasza e-mailem na ${SUPPORT_CONTACT}.`,
    );
    expect(text).toContain(
      "Przed zmianą wysyłamy e-mail z nową ceną i datą, od której obowiązuje, a przy zmianie na Basic także z listą funkcji, których salon nie będzie miał.",
    );
    expect(text).toContain("Plan zmieniamy dopiero po wyraźnej zgodzie salonu");
    expect(text).toContain("Nowy plan i nowa cena obowiązują od kolejnego okresu rozliczeniowego.");
    expect(text).toContain("Nie pobieramy dopłat i nie zwracamy części opłaty za bieżący okres.");
  });

  it("pkt 12.10: bez obietnicy zmiany planu w panelu (panel kieruje do kontaktu)", () => {
    const text = paidTerms12();
    expect(text).not.toContain("salon ustawia w panelu");
    expect(text).not.toContain("kwotą do zapłaty");
    expect(TERMS_CONTENT_WITH_PAYMENTS).not.toMatch(/Pro na Basic[^.]*w panelu/);
  });

  it("pkt 6.6: faktury i historia płatności zostają 5 lat po końcu umowy, jak w polityce", () => {
    const pkt6 = section(TERMS_CONTENT_WITH_PAYMENTS, "## 6. Zawarcie i rozwiązanie umowy");
    expect(pkt6).toContain(
      "Wyjątek: faktury za plan i historię płatności przechowujemy 5 lat od końca roku, w którym minął termin zapłaty podatku z danej faktury",
    );
    expect(PRIVACY_CONTENT_WITH_PAYMENTS).toContain(
      "5 lat od końca roku, w którym minął termin zapłaty podatku z danej faktury",
    );
    expect(TERMS_CONTENT_WITHOUT_PAYMENTS).not.toContain("historię płatności");
  });

  it("pkt 12.11 i 12.12: rezygnacja na koniec okresu, faktura VAT e-mailem w terminie ustawowym", () => {
    const text = paidTerms12();
    expect(text).toContain("11. **Rezygnacja.**");
    expect(text).toContain("Subskrypcja kończy się z końcem opłaconego okresu");
    expect(text).toContain("12. **Faktura.** Za każdą opłatę wystawiamy fakturę VAT");
    expect(text).toContain("Wysyłamy ją e-mailem na adres konta właściciela, w terminie z ustawy o VAT.");
    expect(text).toContain("Potwierdzenie płatności w Aplikacji nie jest fakturą.");
  });

  it("pkt 14: odstąpienie także dla przedsiębiorcy na prawach konsumenta, zwrot płatności w 14 dni", () => {
    const text = paidTerms14();
    expect(text).toContain("Konsument oraz przedsiębiorca na prawach konsumenta");
    expect(text).toContain("Przy zakupie planu termin liczymy od dnia zakupu.");
    expect(text).toContain("Zwracamy wszystkie płatności otrzymane na jej podstawie niezwłocznie, najpóźniej w ciągu 14 dni");
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain("[konto salonu / plan salonu Basic albo Pro / konto klienta](*)");
  });

  it("bez nowych adresów e-mail poza adresem kontaktowym", () => {
    const emails = new Set(TERMS_CONTENT_WITH_PAYMENTS.match(/[\w.+-]+@[\w.-]+\.[a-z]+/g));
    expect([...emails]).toEqual([SUPPORT_CONTACT]);
  });
});

describe("polityka prywatności i podprocesorzy z płatną subskrypcją", () => {
  it("cel „faktura za plan” z obowiązkiem prawnym i przechowywanie 5 lat", () => {
    const pkt3 = section(PRIVACY_CONTENT_WITH_PAYMENTS, "## 3. Po co przetwarzamy dane i na jakiej podstawie");
    expect(pkt3).toContain("| Faktura za plan: wystawienie, wysłanie e-mailem i przechowywanie faktur i dowodów płatności | art. 6 ust. 1 lit. c");
    const pkt6 = section(PRIVACY_CONTENT_WITH_PAYMENTS, "## 6. Jak długo przechowujemy dane");
    expect(pkt6).toContain("- **Faktury za plan i historia płatności:** 5 lat od końca roku");
  });

  it("Stripe i Fakturownia jako odbiorcy, z przekazaniem do USA", () => {
    const pkt4 = section(PRIVACY_CONTENT_WITH_PAYMENTS, "## 4. Komu przekazujemy dane");
    expect(pkt4).toContain("| Stripe (Stripe Payments Europe, Limited, Dublin, Irlandia) |");
    expect(pkt4).toContain("| Fakturownia (Fakturownia sp. z o.o., Warszawa) |");
    expect(pkt4).toContain("płatności kartą za zadatki są wyłączone");
    const pkt5 = section(PRIVACY_CONTENT_WITH_PAYMENTS, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    expect(pkt5).toContain("- **Stripe, Inc.**");
    expect(pkt5).toContain("- **podwykonawcy Fakturowni**");
    expect(PRIVACY_CONTENT_WITH_PAYMENTS).toContain("### Płatny plan salonu (odpowiada MyHelper)");
  });

  it("lista podprocesorów: Stripe i Fakturownia poza załącznikiem A umowy powierzenia", () => {
    const rows = SUBPROCESSORS_CONTENT_WITH_PAYMENTS.split("\n");
    expect(rows.some((row) => row.startsWith("| Stripe (Stripe Payments Europe, Limited"))).toBe(true);
    expect(rows.some((row) => row.startsWith("| Fakturownia (Fakturownia sp. z o.o."))).toBe(true);
    expect(SUBPROCESSORS_CONTENT_WITH_PAYMENTS).toContain("Płatności kartą za zadatki,");
    expect(DPA_CONTENT).not.toContain("Stripe");
    expect(DPA_CONTENT).not.toContain("Fakturownia");
  });
});

describe("withLegalChanges", () => {
  it("zamienia fragment występujący dokładnie raz", () => {
    expect(withLegalChanges("a b c", [["b", "x"]])).toBe("a x c");
  });

  it("brak fragmentu albo dwa wystąpienia: błąd", () => {
    expect(() => withLegalChanges("a b c", [["z", "x"]])).toThrow();
    expect(() => withLegalChanges("a b b", [["b", "x"]])).toThrow();
  });
});
