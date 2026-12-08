/**
 * Sprzedaż bonów (PR bony 1b-ii) bez bazy: teksty prawne (strona umowy, zdanie fiskalne,
 * informacje przed zamówieniem), wartość bez VAT dla bonu różnego przeznaczenia, numer BLIK
 * bonów z potwierdzeniem, walidacja zamówienia i działań panelu, e-mail z potwierdzeniem
 * (dane przelewu, sprzedawca, wzór formularza odstąpienia, escapowanie, bez kodu) i tytuł przelewu.
 */
import { describe, expect, it } from "vitest";
import { blikTransferTitle, voucherBlikTransferTitle } from "@/lib/blik-transfer-title";
import { renderVoucherOrderEmail, voucherWithdrawalFormLines, type VoucherOrderEmailInput } from "@/lib/vouchers/order-email";
import { voucherActionSchema, voucherOrderSchema, voucherSellInSalonSchema } from "@/lib/vouchers/order-schema";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";
import {
  readVoucherBlik,
  usableVoucherBlikPhone,
  VOUCHER_FISCAL_SENTENCE,
  VOUCHER_ONLINE_SALE_OPEN,
  voucherPreContractInfo,
  voucherSellerSentence,
  voucherValueNote,
} from "@/lib/vouchers/sale-texts";

const DEF = "44444444-4444-4444-8444-444444444444";
const order = { definitionId: DEF, buyerName: "Anna Kowalska", buyerEmail: "anna@example.invalid", acceptTerms: true };

describe("teksty sprzedaży", () => {
  it("zdanie o stronie umowy i zdanie fiskalne dosłownie (warunki CRCO)", () => {
    expect(voucherSellerSentence("Salon Ala")).toBe("Bon sprzedaje Salon Ala. MyHelper dostarcza salonowi system rezerwacji i nie jest stroną umowy.");
    expect(VOUCHER_FISCAL_SENTENCE).toBe(
      "Sprzedaż bonu rejestrujesz na kasie fiskalnej zgodnie z zasadami VAT. Rodzaj bonu podajemy pomocniczo; w razie wątpliwości zapytaj księgową."
    );
  });

  it("informacje przed zamówieniem: płatność, ważność z liczbą miesięcy, 14 dni, 72 h, brak listy marketingowej", () => {
    const info = voucherPreContractInfo(18).join("\n");
    expect(info).toContain("BLIK");
    expect(info).toContain("ważny 18 miesięcy");
    expect(info).toContain("14 dni");
    expect(info).toContain("72 godzin");
    expect(info).toContain("Nie trafi na żadną listę marketingową");
  });

  it("reklamacje (warunek Ryana dla B2): do salonu, odpowiedź w 14 dni; także w e-mailu zamówienia", () => {
    const complaint =
      "Reklamację bonu (np. bon nie dotarł albo ma błąd) zgłoś salonowi, najlepiej e-mailem na adres salonu z danych sprzedawcy. Salon odpowie w ciągu 14 dni.";
    expect(voucherPreContractInfo(12)).toContain(complaint);
    // E-mail zamówienia pomija tylko pierwsze zdanie (płatność ma własną sekcję).
    expect(voucherPreContractInfo(12).slice(1)).toContain(complaint);
  });

  it("pozasądowe rozwiązywanie sporów (art. 12 ust. 1 pkt 18): zdanie na formularzu i w e-mailu zamówienia", () => {
    const adr =
      "Jeśli salon nie uwzględni reklamacji, możesz skorzystać z pozasądowych sposobów rozwiązywania sporów, np. zwrócić się do miejskiego albo powiatowego rzecznika konsumentów albo do wojewódzkiego inspektoratu Inspekcji Handlowej.";
    expect(voucherPreContractInfo(12)).toContain(adr);
    expect(voucherPreContractInfo(12).slice(1)).toContain(adr);
  });

  it("wyłącznik sprzedaży online otwarty w PR bony B2 (sprzedaż w salonie nadal wymaga modułu, danych i BLIK)", () => {
    expect(VOUCHER_ONLINE_SALE_OPEN).toBe(true);
  });

  it("wartość: różnego przeznaczenia bez dopisku o VAT, jednego przeznaczenia z dopiskiem", () => {
    expect(voucherValueNote("multi_purpose")).toBeNull();
    expect(voucherValueNote("single_purpose")).toBe("Cena zawiera VAT.");
  });
});

describe("numer BLIK bonów", () => {
  it("odczyt odporny na brak klucza i obcy kształt", () => {
    const empty = { blikPhone: null, blikConsentAt: null, blikConsentVersion: null };
    expect(readVoucherBlik(null)).toEqual(empty);
    expect(readVoucherBlik({ vouchers: "x" })).toEqual(empty);
    expect(readVoucherBlik({ vouchers: { blikPhone: "  " } })).toEqual(empty);
    // Numer zadatków nie jest numerem bonów.
    expect(readVoucherBlik({ deposits: { blikPhone: "+48500600700" } })).toEqual(empty);
  });

  it("numer liczy się tylko z czytelną datą potwierdzenia", () => {
    const s = { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00Z", blikConsentVersion: "2026-12-07" };
    expect(usableVoucherBlikPhone(s)).toBe("+48500600700");
    expect(usableVoucherBlikPhone({ ...s, blikConsentAt: null })).toBeNull();
    expect(usableVoucherBlikPhone({ ...s, blikConsentAt: "wczoraj" })).toBeNull();
    expect(usableVoucherBlikPhone({ ...s, blikPhone: null })).toBeNull();
  });
});

describe("voucherOrderSchema", () => {
  it("poprawne zamówienie; puste pola opcjonalne = brak; spacje obcięte", () => {
    const r = voucherOrderSchema.safeParse({ ...order, buyerName: "  Anna  ", recipientName: " ", dedication: "" });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.buyerName).toBe("Anna");
    expect(r.data.recipientName).toBeUndefined();
    expect(r.data.dedication).toBeUndefined();
  });

  it.each([
    ["bez zgody", { ...order, acceptTerms: false }],
    ["zgoda jako napis", { ...order, acceptTerms: "true" }],
    ["zły e-mail", { ...order, buyerEmail: "anna" }],
    ["za krótkie imię", { ...order, buyerName: "A" }],
    ["za długa dedykacja", { ...order, dedication: "x".repeat(301) }],
    ["za długie imię obdarowanej", { ...order, recipientName: "x".repeat(61) }],
    ["zła definicja", { ...order, definitionId: "1" }],
    ["obce pole", { ...order, salonId: DEF }],
  ])("odrzuca: %s", (_name, body) => {
    expect(voucherOrderSchema.safeParse(body).success).toBe(false);
  });

  it("granice długości przechodzą", () => {
    expect(voucherOrderSchema.safeParse({ ...order, dedication: "x".repeat(300), recipientName: "x".repeat(60) }).success).toBe(true);
  });
});

describe("voucherActionSchema", () => {
  it("cztery działania; anulowanie wymaga stanu z listy; przedłużenie wymaga daty ISO ze strefą", () => {
    expect(voucherActionSchema.safeParse({ action: "mark_paid" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "resend" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "cancel", expectedStatus: "pending_payment" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "cancel", expectedStatus: "active" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "cancel" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "cancel", expectedStatus: "expired" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "resend", code: "x" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "extend", validUntil: "2028-01-01T22:59:59.999Z" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "extend", validUntil: "2028-01-01T23:59:59.999+01:00" }).success).toBe(true);
    expect(voucherActionSchema.safeParse({ action: "extend" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "extend", validUntil: "2028-01-01" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "delete" }).success).toBe(false);
    expect(voucherActionSchema.safeParse({ action: "mark_paid", code: "x" }).success).toBe(false);
  });
});

describe("role panelu bonów", () => {
  it("od części B wszystko tylko właściciel (recepcja bez listy i bez oznaczania wpłaty)", () => {
    expect(VOUCHER_PANEL_ROLES.list).toEqual([]);
    expect(VOUCHER_PANEL_ROLES.markPaid).toEqual([]);
    expect(VOUCHER_PANEL_ROLES.resend).toEqual([]);
    expect(VOUCHER_PANEL_ROLES.cancel).toEqual([]);
    expect(VOUCHER_PANEL_ROLES.extend).toEqual([]);
    expect(VOUCHER_PANEL_ROLES.settings).toEqual([]);
  });
});

describe("tytuł przelewu BLIK bonu", () => {
  it("6 znaków id wielkimi literami, inne słowo niż przy zadatku", () => {
    expect(voucherBlikTransferTitle("ab12cd34-0000-4000-8000-000000000000")).toBe("Bon MH-AB12CD");
    expect(blikTransferTitle("ab12cd34-0000-4000-8000-000000000000")).toBe("Zadatek MH-AB12CD");
  });
});

describe("renderVoucherOrderEmail", () => {
  const input: VoucherOrderEmailInput = {
    title: "Bon 200 zł",
    grossGr: 20000,
    vatKind: "multi_purpose",
    validityMonths: 12,
    transferTitle: "Bon MH-AB12CD",
    blikPhone: "+48500600700",
    orderedAt: new Date("2026-12-07T10:00:00Z"),
    seller: {
      name: "Salon <Ala>",
      legalName: "Anna Testowa Salon <Ala>",
      address: "ul. Testowa 1, 00-001 Warszawa",
      nip: "1234563218",
      email: "salon@example.invalid",
      phone: null,
      privacyNoticeUrl: "https://example.invalid/rodo",
    },
  };

  it("dane przelewu, sprzedawca, zdanie o stronie umowy, informacje i wzór formularza odstąpienia", () => {
    const { subject, text } = renderVoucherOrderEmail(input);
    expect(subject).toContain("Salon <Ala>");
    for (const s of [
      "Numer telefonu BLIK: +48500600700",
      "Tytuł przelewu: Bon MH-AB12CD",
      "NIP: 1234563218",
      voucherSellerSentence("Anna Testowa Salon <Ala>"),
      "Odbiorca: Anna Testowa Salon <Ala>",
      "Sprzedawca:\nAnna Testowa Salon <Ala>\n",
      "https://example.invalid/rodo",
      "Wzór formularza odstąpienia od umowy",
      "Adresat: Anna Testowa Salon <Ala>, ul. Testowa 1, 00-001 Warszawa, e-mail: salon@example.invalid",
      "Nie trafi na żadną listę marketingową",
    ]) {
      expect(text, s).toContain(s);
    }
    expect(text).not.toContain("Telefon:");
    // Nazwa handlowa nie zastępuje firmy jako strony umowy ani adresata odstąpienia.
    expect(text).not.toContain(voucherSellerSentence("Salon <Ala>"));
    expect(text).not.toContain("Adresat: Salon <Ala>");
    expect(text).not.toContain("Odbiorca: Salon <Ala>");
  });

  it("bon różnego przeznaczenia bez dopisku o VAT; jednego przeznaczenia z dopiskiem", () => {
    expect(renderVoucherOrderEmail(input).text).not.toContain("VAT");
    expect(renderVoucherOrderEmail({ ...input, vatKind: "single_purpose" }).text).toContain("Cena zawiera VAT.");
  });

  it("HTML escapowany (nazwa salonu)", () => {
    const { html } = renderVoucherOrderEmail(input);
    expect(html).not.toContain("Salon <Ala>");
    expect(html).toContain("Salon &lt;Ala&gt;");
  });

  it("bez tekstu z formularza: powitanie bez imienia, wejście nie przyjmuje imion ani dedykacji", () => {
    const { html, text } = renderVoucherOrderEmail(input);
    expect(text.startsWith("Dzień dobry,\n")).toBe(true);
    expect(html).toContain("Dzień dobry,");
    // Pola formularza nie mają jak trafić do treści: typ wejścia ich nie zna.
    const keys: Array<keyof VoucherOrderEmailInput> = Object.keys(input) as Array<keyof VoucherOrderEmailInput>;
    for (const formField of ["buyerName", "buyerEmail", "recipientName", "dedication"]) {
      expect(keys).not.toContain(formField);
    }
  });

  it("bez linku do klauzuli, gdy salon jej nie podał; formularz zawsze adresowany do salonu", () => {
    const { text } = renderVoucherOrderEmail({ ...input, seller: { ...input.seller, privacyNoticeUrl: null } });
    expect(text).not.toContain("Informacje o przetwarzaniu danych");
    expect(voucherWithdrawalFormLines(input.seller)[2]).toMatch(/^Adresat: Anna Testowa Salon <Ala>, /);
  });
});

describe("sprzedaż w salonie: uprawnienia i walidacja", () => {
  it("sprzedaje tylko właściciel (recepcja dopiero z rejestrem sprzedawców); pracownik nie", () => {
    const roles: readonly string[] = VOUCHER_PANEL_ROLES.sellInSalon;
    expect(roles).toEqual([]);
  });

  it("sam bon → poprawne; bez danych kupującego, bez wysyłki", () => {
    expect(voucherSellInSalonSchema.parse({ definitionId: DEF })).toEqual({ definitionId: DEF, sendEmail: false });
  });

  it("puste imię i e-mail = brak; komplet danych przycięty", () => {
    expect(voucherSellInSalonSchema.parse({ definitionId: DEF, buyerName: " ", buyerEmail: "" })).toEqual({ definitionId: DEF, sendEmail: false });
    expect(
      voucherSellInSalonSchema.parse({
        definitionId: DEF,
        buyerName: " Jan Nowak ",
        buyerEmail: " jan@example.invalid ",
        recipientName: "Ola",
        dedication: "Na urodziny",
        sendEmail: true,
      })
    ).toEqual({ definitionId: DEF, buyerName: "Jan Nowak", buyerEmail: "jan@example.invalid", recipientName: "Ola", dedication: "Na urodziny", sendEmail: true });
  });

  it("wysyłka e-mailem bez adresu → błąd przy polu e-mail", () => {
    const r = voucherSellInSalonSchema.safeParse({ definitionId: DEF, sendEmail: true });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({ path: ["buyerEmail"], message: "Podaj adres e-mail, na który wysłać bon" });
  });

  it("odmowy: zły id bonu, zły e-mail, za krótkie i za długie imię, nieznane pole, sendEmail nie boolean", () => {
    const bad = [
      { definitionId: "x" },
      { definitionId: DEF, buyerEmail: "nie-email" },
      { definitionId: DEF, buyerEmail: `${"a".repeat(250)}@example.invalid` },
      { definitionId: DEF, buyerName: "J" },
      { definitionId: DEF, buyerName: "J".repeat(121) },
      { definitionId: DEF, recipientName: "O".repeat(61) },
      { definitionId: DEF, dedication: "D".repeat(301) },
      { definitionId: DEF, acceptTerms: true },
      { definitionId: DEF, sendEmail: "tak" },
    ];
    for (const body of bad) expect(voucherSellInSalonSchema.safeParse(body).success, JSON.stringify(body).slice(0, 60)).toBe(false);
  });
});
