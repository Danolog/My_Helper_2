import { describe, expect, it } from "vitest";
import { readHostedNoticeAcceptance } from "@/lib/legal/salon-notice/hosted";
import { readSalonSellerLegalName } from "@/lib/salon-seller-legal-name";

const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

describe("readSalonSellerLegalName", () => {
  it("zwraca nazwę po obcięciu odstępów", () => {
    expect(readSalonSellerLegalName({ sellerLegalName: "  Anna Kowalska Studio Ania " })).toBe(
      "Anna Kowalska Studio Ania"
    );
  });

  it.each([
    ["null", null],
    ["napis zamiast obiektu", "Anna"],
    ["tablica", ["Anna Kowalska"]],
    ["brak klucza", { nip: "1234563218" }],
    ["liczba", { sellerLegalName: 123 }],
    ["za krótka", { sellerLegalName: "AB" }],
    ["bez litery", { sellerLegalName: "12345" }],
    ["za długa", { sellerLegalName: "A".repeat(201) }],
    ["złamanie wiersza", { sellerLegalName: "Anna" + String.fromCodePoint(10) + "Kowalska" }],
    ["znak niewidoczny", { sellerLegalName: "Anna" + ZERO_WIDTH_SPACE + "Kowalska" }],
  ])("null: %s", (_label, settings) => {
    expect(readSalonSellerLegalName(settings)).toBeNull();
  });

  it("granice długości: 3 i 200 znaków przechodzą", () => {
    expect(readSalonSellerLegalName({ sellerLegalName: "Abc" })).toBe("Abc");
    expect(readSalonSellerLegalName({ sellerLegalName: "A".repeat(200) })).toBe("A".repeat(200));
  });
});

describe("readHostedNoticeAcceptance", () => {
  const VALID = { templateId: "klauzula-salonu.v1", acceptedAt: "2026-12-07T10:00:00.000Z", acceptedBy: "owner-a" };

  it("zwraca akceptację", () => {
    expect(readHostedNoticeAcceptance({ hostedNotice: VALID, other: 1 })).toEqual(VALID);
  });

  it.each([
    ["brak ustawień", null],
    ["brak klucza", {}],
    ["null (wycofanie)", { hostedNotice: null }],
    ["napis", { hostedNotice: "tak" }],
    ["tablica", { hostedNotice: [VALID] }],
    ["pusty templateId", { hostedNotice: { ...VALID, templateId: "" } }],
    ["zła data", { hostedNotice: { ...VALID, acceptedAt: "wczoraj" } }],
    ["brak acceptedBy", { hostedNotice: { ...VALID, acceptedBy: undefined } }],
  ])("null: %s", (_label, settings) => {
    expect(readHostedNoticeAcceptance(settings)).toBeNull();
  });
});
