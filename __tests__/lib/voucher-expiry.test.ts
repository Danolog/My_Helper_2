/**
 * Przebieg wygasania zamówień bonów (`src/lib/server/voucher-expiry.ts`, PR bony B2) i e-mail
 * o wygaśnięciu (`src/lib/vouchers/expiry-email.ts`): pomijanie salonów tylko do odczytu przed
 * listą zamówień (bez zajmowania limitu przebiegu),
 * zamówienia zmienione w międzyczasie, błąd jednego bonu, limit wysyłek, treść bez tekstu
 * z formularza i bez adresu w logach. Dane fikcyjne. Baza: __tests__/pg/vouchers-order.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  expireVoucherOrder: vi.fn(),
  readSalonWriteAccess: vi.fn(),
  allowEmailToRecipient: vi.fn(),
  sendEmail: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/server/vouchers", () => ({ expireVoucherOrder: h.expireVoucherOrder }));
vi.mock("@/lib/salon-write-access", () => ({ readSalonWriteAccess: h.readSalonWriteAccess }));
vi.mock("@/lib/email-recipient-limit", () => ({ allowEmailToRecipient: h.allowEmailToRecipient }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: h.sendEmail,
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { runVoucherOrdersExpiry, type VoucherExpirySource } from "@/lib/server/voucher-expiry";
import { renderVoucherExpiryEmail, voucherExpiryEmailLines } from "@/lib/vouchers/expiry-email";

const SALON_A = "00000000-0000-4000-8000-00000000000a";
const SALON_B = "00000000-0000-4000-8000-00000000000b";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const V3 = "33333333-3333-4333-8333-333333333333";
const BUYER = "kupujaca@example.invalid";
const NOTICE = {
  title: "Bon 200 zł",
  initialValueGr: 20000,
  vatKind: "multi_purpose" as const,
  orderedAt: new Date("2026-12-01T10:00:00Z"),
  buyerEmail: BUYER,
  seller: { name: "Salon Ala", legalName: "Anna Testowa Salon Ala", email: "salon@example.invalid", phone: null },
};
type Ref = { salonId: string; voucherId: string };

/**
 * Źródło jak wyjścia systemowe: salony z liczbą zamówień, potem zamówienia tylko podanych salonów
 * (kolejność listy, najwyżej `limit`). `listOrders` zapisuje salony, o które pytano.
 */
function sourceOf(refs: readonly Ref[], limit = 200) {
  const askedFor: (readonly string[])[] = [];
  const source: VoucherExpirySource = {
    listSalons: async () => {
      const counts = new Map<string, number>();
      for (const r of refs) counts.set(r.salonId, (counts.get(r.salonId) ?? 0) + 1);
      return [...counts].map(([salonId, count]) => ({ salonId, count }));
    },
    listOrders: async (salonIds) => {
      askedFor.push(salonIds);
      return refs.filter((r) => salonIds.includes(r.salonId)).slice(0, limit);
    },
  };
  return { source, askedFor };
}
const expireVoucherOrders = (refs: readonly Ref[]) => runVoucherOrdersExpiry(sourceOf(refs).source);

const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  vi.clearAllMocks();
  h.readSalonWriteAccess.mockResolvedValue({ mode: "full" });
  h.expireVoucherOrder.mockResolvedValue({ ok: true, notice: NOTICE });
  h.allowEmailToRecipient.mockResolvedValue(true);
  h.sendEmail.mockResolvedValue({ success: true });
});

describe("runVoucherOrdersExpiry", () => {
  it("wygasza każdy bon w jego salonie i wysyła e-mail do kupującej; adres nie w logach", async () => {
    const r = await expireVoucherOrders([
      { salonId: SALON_A, voucherId: V1 },
      { salonId: SALON_B, voucherId: V2 },
      { salonId: SALON_A, voucherId: V3 },
    ]);
    expect(r).toEqual({ found: 3, expired: 3, skippedReadOnly: 0, skippedChanged: 0, failed: 0, emailsSent: 3, emailsNotSent: 0 });
    expect(h.expireVoucherOrder.mock.calls).toEqual([[SALON_A, V1], [SALON_A, V3], [SALON_B, V2]]);
    // Dostęp salonu czytany raz na salon.
    expect(h.readSalonWriteAccess.mock.calls).toEqual([[SALON_A], [SALON_B]]);
    expect(h.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: BUYER, salonId: SALON_A, subject: "Zamówienie bonu w Salon Ala wygasło" }));
    expect(logged()).not.toContain(BUYER);
  });

  it("salon tylko do odczytu (albo błąd odczytu dostępu) → pominięty przed listą zamówień, warn, bez zmiany i bez e-maila", async () => {
    h.readSalonWriteAccess.mockImplementation(async (salonId: string) => ({ mode: salonId === SALON_A ? "read_only" : "full" }));
    const { source, askedFor } = sourceOf([
      { salonId: SALON_A, voucherId: V1 },
      { salonId: SALON_A, voucherId: V3 },
      { salonId: SALON_B, voucherId: V2 },
    ]);
    const r = await runVoucherOrdersExpiry(source);
    expect(r).toMatchObject({ found: 1, expired: 1, skippedReadOnly: 2 });
    // Zamówienia czytane tylko dla salonów z pełnym dostępem.
    expect(askedFor).toEqual([[SALON_B]]);
    expect(h.expireVoucherOrder.mock.calls).toEqual([[SALON_B, V2]]);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith("[Vouchers] Expiry skipped, salon read-only", { salonId: SALON_A, count: 2 });
  });

  it("salony tylko do odczytu z większą liczbą zamówień niż limit nie zajmują limitu przebiegu (recenzja #743)", async () => {
    h.readSalonWriteAccess.mockImplementation(async (salonId: string) => ({ mode: salonId === SALON_A ? "read_only" : "full" }));
    // Najstarsze: 5 zamówień salonu tylko do odczytu, limit przebiegu 3; zamówienie salonu B na końcu.
    const readOnlyRefs = Array.from({ length: 5 }, (_, i) => ({ salonId: SALON_A, voucherId: `ro-${i}` }));
    const { source } = sourceOf([...readOnlyRefs, { salonId: SALON_B, voucherId: V2 }], 3);
    const r = await runVoucherOrdersExpiry(source);
    expect(r).toMatchObject({ found: 1, expired: 1, skippedReadOnly: 5 });
    expect(h.expireVoucherOrder.mock.calls).toEqual([[SALON_B, V2]]);
  });

  it("tylko salony tylko do odczytu → zamówienia czytane dla pustej listy salonów, zera poza skippedReadOnly", async () => {
    h.readSalonWriteAccess.mockResolvedValue({ mode: "read_only" });
    const { source, askedFor } = sourceOf([{ salonId: SALON_A, voucherId: V1 }]);
    expect(await runVoucherOrdersExpiry(source)).toEqual({ found: 0, expired: 0, skippedReadOnly: 1, skippedChanged: 0, failed: 0, emailsSent: 0, emailsNotSent: 0 });
    expect(askedFor).toEqual([[]]);
    expect(h.expireVoucherOrder).not.toHaveBeenCalled();
  });

  it("błąd odczytu listy salonów albo zamówień → rzuca (trasa zwraca 500), bez wygaszeń", async () => {
    const failingSalons: VoucherExpirySource = { listSalons: async () => { throw new Error("db"); }, listOrders: async () => [] };
    await expect(runVoucherOrdersExpiry(failingSalons)).rejects.toThrow("db");
    const failingOrders: VoucherExpirySource = { listSalons: async () => [{ salonId: SALON_A, count: 1 }], listOrders: async () => { throw new Error("db2"); } };
    await expect(runVoucherOrdersExpiry(failingOrders)).rejects.toThrow("db2");
    expect(h.expireVoucherOrder).not.toHaveBeenCalled();
  });

  it("bon opłacony albo anulowany w międzyczasie → skippedChanged, bez e-maila", async () => {
    h.expireVoucherOrder.mockResolvedValueOnce({ ok: false, error: "invalid_state" }).mockResolvedValueOnce({ ok: false, error: "not_found" });
    const r = await expireVoucherOrders([
      { salonId: SALON_A, voucherId: V1 },
      { salonId: SALON_A, voucherId: V2 },
    ]);
    expect(r).toMatchObject({ expired: 0, skippedChanged: 2, failed: 0 });
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("błąd bazy przy jednym bonie → failed, reszta dalej; log bez treści błędu", async () => {
    h.expireVoucherOrder.mockRejectedValueOnce(new Error(`db ${BUYER}`));
    const r = await expireVoucherOrders([
      { salonId: SALON_A, voucherId: V1 },
      { salonId: SALON_A, voucherId: V2 },
    ]);
    expect(r).toMatchObject({ expired: 1, failed: 1, emailsSent: 1 });
    expect(logged()).not.toContain(BUYER);
  });

  it("limit wysyłek, błąd limitu, odmowa dostawcy i wyjątek e-maila → wygaśnięcie zostaje, emailsNotSent", async () => {
    h.allowEmailToRecipient.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("redis"));
    h.sendEmail.mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("smtp"));
    const r = await expireVoucherOrders([V1, V2, V3, V1].map((voucherId) => ({ salonId: SALON_A, voucherId })));
    expect(r).toMatchObject({ expired: 4, emailsSent: 0, emailsNotSent: 4 });
    const reasons = h.logger.warn.mock.calls.map(([, meta]) => (meta as { reason: string }).reason);
    expect(reasons).toEqual(["recipient_limit", "recipient_limit", "send_failed", "error"]);
  });

  it("pusta lista salonów → zera, bez odczytu dostępu i zamówień", async () => {
    const { source, askedFor } = sourceOf([]);
    expect(await runVoucherOrdersExpiry(source)).toEqual({ found: 0, expired: 0, skippedReadOnly: 0, skippedChanged: 0, failed: 0, emailsSent: 0, emailsNotSent: 0 });
    expect(h.readSalonWriteAccess).not.toHaveBeenCalled();
    expect(askedFor).toEqual([]);
  });
});

describe("renderVoucherExpiryEmail", () => {
  const input = { title: "Bon 200 zł", grossGr: 20000, vatKind: "multi_purpose" as const, orderedAt: NOTICE.orderedAt, seller: NOTICE.seller };

  it("treść: bon, data, 72 h, zwrot w 14 dni, kontakt salonu, zdanie o stronie umowy", () => {
    const { text } = renderVoucherExpiryEmail(input);
    expect(text).toContain("„Bon 200 zł”");
    expect(text).toContain("1 grudnia 2026");
    expect(text).toContain("w ciągu 72 godzin");
    expect(text).toContain("salon zwróci ją w ciągu 14 dni");
    expect(text).toContain("E-mail: salon@example.invalid");
    expect(text).not.toContain("Telefon:");
    expect(text).toContain("MyHelper dostarcza salonowi system rezerwacji i nie jest stroną umowy.");
  });

  it("bon jednego przeznaczenia: dopisek o VAT; telefon salonu, gdy jest", () => {
    const { text } = renderVoucherExpiryEmail({ ...input, vatKind: "single_purpose", seller: { ...input.seller, phone: "+48 500 600 700" } });
    expect(text).toContain("(Cena zawiera VAT.)");
    expect(text).toContain("Telefon: +48 500 600 700");
  });

  it("HTML escapowany (nazwa bonu i salonu z danych salonu); bez linków", () => {
    const { html } = renderVoucherExpiryEmail({ ...input, title: "<b>Bon</b>", seller: { ...input.seller, name: "Salon <script>" } });
    expect(html).not.toContain("<b>Bon</b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;Bon&lt;/b&gt;");
    expect(voucherExpiryEmailLines(input).intro.join(" ")).not.toMatch(/https?:/);
  });

  it("z pełną nazwą firmy: zdanie o sprzedawcy i pierwsza linia kontaktu z firmą, temat z nazwą salonu", () => {
    const { subject, text } = renderVoucherExpiryEmail(input);
    const lines = voucherExpiryEmailLines(input);
    expect(subject).toBe("Zamówienie bonu w Salon Ala wygasło");
    expect(lines.contact[0]).toBe("Anna Testowa Salon Ala");
    expect(lines.outro.join(" ")).toContain("Anna Testowa Salon Ala");
    expect(text).toContain("Anna Testowa Salon Ala");
  });

  it("bez pełnej nazwy firmy: e-mail wychodzi, zdanie i kontakt z nazwą salonu (wyjątek tylko dla tego e-maila)", () => {
    const noLegal = { ...input, seller: { ...input.seller, legalName: null } };
    const { subject, text } = renderVoucherExpiryEmail(noLegal);
    const lines = voucherExpiryEmailLines(noLegal);
    expect(subject).toBe("Zamówienie bonu w Salon Ala wygasło");
    expect(lines.contact[0]).toBe("Salon Ala");
    expect(lines.outro.join(" ")).toContain("Salon Ala");
    expect(text).not.toContain("Anna Testowa");
  });
});
