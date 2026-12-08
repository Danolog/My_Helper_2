import { describe, expect, it } from "vitest";
import {
  BILLING_DATA_MISSING_CODE,
  BILLING_FIELD_LABELS,
  BILLING_FIELDS,
  billingDataMessage,
  missingBillingFields,
} from "@/lib/billing-data";
import { missingVoucherSellerFields } from "@/lib/vouchers/seller-data";

/** NIP fikcyjny z poprawną sumą kontrolną. */
const VALID_NIP = "1234563218";
const full = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  settingsJson: { nip: VALID_NIP, sellerLegalName: "Anna Testowa Studio Test" },
};

describe("missingBillingFields: dane firmy salonu do faktury za plan", () => {
  it("komplet: brak braków", () => {
    expect(missingBillingFields(full)).toEqual([]);
  });

  it("NIP z kreskami i przedrostkiem PL jest poprawny", () => {
    expect(missingBillingFields({ ...full, settingsJson: { ...full.settingsJson, nip: "PL 123-456-32-18" } })).toEqual([]);
  });

  it("brak wiersza salonu (null, undefined): wszystkie pola w stałej kolejności", () => {
    expect(missingBillingFields(null)).toEqual(["legalName", "nip", "address"]);
    expect(missingBillingFields(undefined)).toEqual(["legalName", "nip", "address"]);
  });

  it("puste ustawienia i adres: wszystkie pola w stałej kolejności", () => {
    expect(missingBillingFields({ address: null, settingsJson: null })).toEqual(["legalName", "nip", "address"]);
    expect(missingBillingFields({ address: "", settingsJson: [] })).toEqual(["legalName", "nip", "address"]);
  });

  it.each([
    ["brak klucza", { nip: VALID_NIP }],
    ["pusta", { nip: VALID_NIP, sellerLegalName: "   " }],
    ["za krótka", { nip: VALID_NIP, sellerLegalName: "AB" }],
    ["inny typ", { nip: VALID_NIP, sellerLegalName: 123 }],
  ])("pełna nazwa firmy: %s → legalName", (_label, settingsJson) => {
    expect(missingBillingFields({ ...full, settingsJson })).toEqual(["legalName"]);
  });

  it.each([
    ["brak klucza", { sellerLegalName: "Anna Testowa Studio Test" }],
    ["zła suma kontrolna", { nip: "1234563219", sellerLegalName: "Anna Testowa Studio Test" }],
    ["za krótki", { nip: "123", sellerLegalName: "Anna Testowa Studio Test" }],
    ["liczba zamiast tekstu", { nip: 1234563218, sellerLegalName: "Anna Testowa Studio Test" }],
  ])("NIP: %s → nip", (_label, settingsJson) => {
    expect(missingBillingFields({ ...full, settingsJson })).toEqual(["nip"]);
  });

  it.each([null, "", "   "])("adres %j → address", (address) => {
    expect(missingBillingFields({ ...full, address })).toEqual(["address"]);
  });

  it("te same reguły pól co dane sprzedawcy bonów", () => {
    const cases = [
      full,
      { ...full, address: " " },
      { ...full, settingsJson: { nip: "1234563219", sellerLegalName: "X" } },
      { address: null, settingsJson: null },
    ];
    for (const c of cases) {
      const voucher = missingVoucherSellerFields({ ...c, name: "Salon", email: "kontakt@example.com" });
      const common = voucher.filter((f): f is (typeof BILLING_FIELDS)[number] =>
        (BILLING_FIELDS as readonly string[]).includes(f),
      );
      expect([...missingBillingFields(c)].sort()).toEqual([...common].sort());
    }
  });
});

describe("billingDataMessage", () => {
  it("lista braków po polsku w kolejności pól", () => {
    expect(billingDataMessage(["nip", "address"])).toBe(
      "Aby kupić plan, uzupełnij w Ustawienia → Dane salonu: NIP, adres. Te dane trafią na fakturę. Nic nie zostało pobrane.",
    );
  });

  it("etykiety każdego pola i kod błędu", () => {
    expect(BILLING_FIELD_LABELS).toEqual({ legalName: "pełna nazwa firmy", nip: "NIP", address: "adres" });
    expect(BILLING_DATA_MISSING_CODE).toBe("BILLING_DATA_MISSING");
  });
});
