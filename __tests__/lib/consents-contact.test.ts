// @vitest-environment node
/**
 * Kontakt zgody (`src/lib/consents/contact.ts`, migracja 0027): normalizacja, skrót
 * i sprawdzenie zgodności zgody z obecnym kontaktem karty przed wysyłką.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  consentContactHash,
  consentContactMatchesCard,
  normalizeConsentContact,
} from "@/lib/consents/contact";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("base64url");

describe("normalizeConsentContact", () => {
  it.each([
    ["600100200", "+48600100200"],
    ["600 100 200", "+48600100200"],
    ["+48 600-100-200", "+48600100200"],
    ["0048600100200", "+48600100200"],
    ["48600100200", "+48600100200"],
    ["(+48) 600.100.200", "+48600100200"],
    ["+49 30 1234567", "+49301234567"],
  ])("sms %s → %s", (raw, e164) => {
    expect(normalizeConsentContact("sms", raw)).toBe(e164);
  });

  it.each([[null], [undefined], [""], ["   "], ["abc"], ["12-34"], ["+48 600 100 20"], ["600100200, 600100201"]])(
    "sms %s → null",
    (raw) => {
      expect(normalizeConsentContact("sms", raw)).toBeNull();
    }
  );

  it.each([
    [" Anna@Example.INVALID ", "anna@example.invalid"],
    ["anna@example.invalid", "anna@example.invalid"],
  ])("email %s → %s", (raw, normalized) => {
    expect(normalizeConsentContact("email", raw)).toBe(normalized);
  });

  it.each([[null], [""], ["  "], ["anna"], ["a@b@c"], ["an na@example.invalid"]])("email %s → null", (raw) => {
    expect(normalizeConsentContact("email", raw)).toBeNull();
  });
});

describe("consentContactHash", () => {
  it("SHA-256 znormalizowanego kontaktu, base64url 43 znaki (kształt CHECK client_consents_contact_hash_format)", () => {
    const hash = consentContactHash("sms", "600 100 200");
    expect(hash).toBe(sha("+48600100200"));
    expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(consentContactHash("email", "Anna@Example.invalid")).toBe(sha("anna@example.invalid"));
  });

  it("różne postaci tego samego numeru → ten sam skrót; inny numer → inny skrót", () => {
    expect(consentContactHash("sms", "+48600100200")).toBe(consentContactHash("sms", "0048 600 100 200"));
    expect(consentContactHash("sms", "+48600100200")).not.toBe(consentContactHash("sms", "+48600100201"));
  });

  it("brak albo zły kontakt → null", () => {
    expect(consentContactHash("sms", null)).toBeNull();
    expect(consentContactHash("email", "brak")).toBeNull();
  });
});

describe("consentContactMatchesCard", () => {
  const card = { phone: "600 100 200", email: "Anna@Example.invalid" };
  const smsHash = consentContactHash("sms", "+48600100200");
  const emailHash = consentContactHash("email", "anna@example.invalid");

  it("kontakt karty ten sam co przy zgodzie (inna postać zapisu) → true", () => {
    expect(consentContactMatchesCard({ channel: "sms", contactHash: smsHash }, card)).toBe(true);
    expect(consentContactMatchesCard({ channel: "email", contactHash: emailHash }, card)).toBe(true);
  });

  it("numer na karcie zmieniony po zgodzie → false", () => {
    expect(consentContactMatchesCard({ channel: "sms", contactHash: smsHash }, { ...card, phone: "+48600100201" })).toBe(false);
  });

  it("skrót innego kanału → false (SMS nie idzie na podstawie zgody e-mailowej)", () => {
    expect(consentContactMatchesCard({ channel: "sms", contactHash: emailHash }, card)).toBe(false);
  });

  it.each([
    ["wiersz bez skrótu (sprzed 0027)", { channel: "sms", contactHash: null }, card],
    ["cel bez kanału", { channel: null, contactHash: smsHash }, card],
    ["nieznany kanał", { channel: "push", contactHash: smsHash }, card],
    ["karta bez numeru", { channel: "sms", contactHash: smsHash }, { ...card, phone: null }],
    ["numer na karcie nie do rozpoznania", { channel: "sms", contactHash: smsHash }, { ...card, phone: "brak" }],
  ])("%s → false", (_label, consent, cardContact) => {
    expect(consentContactMatchesCard(consent, cardContact)).toBe(false);
  });
});

/**
 * Stałe wektory skrótu: wynik zapisany literałem,
 * nie liczony w teście tą samą funkcją. Zmiana normalizacji albo algorytmu
 * rozjedzie skróty zapisanych zgód z kartami — ten test ma to zatrzymać.
 */
describe("consentContactHash — stałe wektory", () => {
  const PHONE_VECTOR = "8aT9kY_OFvQbDce2s04NCG_TmOGwZPGhfo_j7m2j94w";
  const EMAIL_VECTOR = "G3FWRU2pl1Xmq9uEAYQmOtnPctSydsAxG28-_AjPzys";

  it.each(["600100200", "0048600100200", "+48 600-100-200", "48600100200"])("sms %s → wektor +48600100200", (raw) => {
    expect(consentContactHash("sms", raw)).toBe(PHONE_VECTOR);
  });

  it.each(["anna.kowalska@example.com", " ANNA.Kowalska@Example.COM "])("email %s → wektor małymi literami", (raw) => {
    expect(consentContactHash("email", raw)).toBe(EMAIL_VECTOR);
  });

  it("inny numer → inny skrót", () => {
    expect(consentContactHash("sms", "600100201")).not.toBe(PHONE_VECTOR);
  });
});
