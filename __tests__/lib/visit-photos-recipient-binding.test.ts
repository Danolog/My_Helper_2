// @vitest-environment node
/**
 * SEC-A4b-1: token linku decyzji powiązany ze zdjęciem i adresem e-mail karty
 * (src/lib/visit-photos/recipient-binding.ts). Zachowanie na bazie (zmiana adresu na karcie
 * unieważnia link): __tests__/pg/visit-photo-consents.pg.test.ts, część 4.
 */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONSENT_CONFIRM_TOKEN_PATTERN } from "@/lib/consents/constants";
import {
  issueBoundPhotoLinkToken,
  photoLinkTokenBoundTo,
  photoRecipientHash,
} from "@/lib/visit-photos/recipient-binding";

const PHOTO = "22222222-2222-4222-8222-222222222222";
const OTHER_PHOTO = "33333333-3333-4333-8333-333333333333";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("issueBoundPhotoLinkToken / photoLinkTokenBoundTo", () => {
  it("token ma kształt dotychczasowego tokenu (43 znaki base64url) i jest losowy", () => {
    const a = issueBoundPhotoLinkToken(PHOTO, "ania@example.pl");
    const b = issueBoundPhotoLinkToken(PHOTO, "ania@example.pl");
    expect(a).toMatch(CONSENT_CONFIRM_TOKEN_PATTERN);
    expect(a).not.toBe(b);
  });

  it("pasuje do tego samego adresu po normalizacji (wielkość liter, spacje)", () => {
    const token = issueBoundPhotoLinkToken(PHOTO, "  Ania@Example.PL ");
    expect(photoLinkTokenBoundTo(token, PHOTO, "ania@example.pl")).toBe(true);
    expect(photoLinkTokenBoundTo(token, PHOTO, "ANIA@EXAMPLE.PL")).toBe(true);
  });

  it("inny adres, inne zdjęcie, brak adresu → false", () => {
    const token = issueBoundPhotoLinkToken(PHOTO, "ania@example.pl");
    expect(photoLinkTokenBoundTo(token, PHOTO, "personel@example.pl")).toBe(false);
    expect(photoLinkTokenBoundTo(token, OTHER_PHOTO, "ania@example.pl")).toBe(false);
    expect(photoLinkTokenBoundTo(token, PHOTO, null)).toBe(false);
    expect(photoLinkTokenBoundTo(token, PHOTO, "bez-malpy")).toBe(false);
  });

  it("token losowy (sprzed powiązania) albo zły kształt → false", () => {
    expect(photoLinkTokenBoundTo("A".repeat(43), PHOTO, "ania@example.pl")).toBe(false);
    expect(photoLinkTokenBoundTo("krótki", PHOTO, "ania@example.pl")).toBe(false);
  });

  it("zmieniony fragment tokenu → false", () => {
    const token = issueBoundPhotoLinkToken(PHOTO, "ania@example.pl");
    const flipped = (token[0] === "A" ? "B" : "A") + token.slice(1);
    expect(photoLinkTokenBoundTo(flipped, PHOTO, "ania@example.pl")).toBe(false);
  });

  it("inny sekret serwera → token nieważny (klucz z BETTER_AUTH_SECRET)", () => {
    // Losowe wartości ze zmiennych: literał sekretu w repo zatrzymałby secret-guard.
    const [first, second] = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
    vi.stubEnv("BETTER_AUTH_SECRET", first);
    const token = issueBoundPhotoLinkToken(PHOTO, "ania@example.pl");
    vi.stubEnv("BETTER_AUTH_SECRET", second);
    expect(photoLinkTokenBoundTo(token, PHOTO, "ania@example.pl")).toBe(false);
  });

  it("niepoprawny adres przy wydaniu → błąd (wołający sprawdza adres wcześniej)", () => {
    expect(() => issueBoundPhotoLinkToken(PHOTO, "bez-malpy")).toThrow();
  });
});

describe("photoRecipientHash", () => {
  it("skrót do śladu: 43 znaki, stały po normalizacji, bez adresu, różny od tokenu", () => {
    const hash = photoRecipientHash("Ania@Example.PL");
    expect(hash).toMatch(CONSENT_CONFIRM_TOKEN_PATTERN);
    expect(photoRecipientHash(" ania@example.pl ")).toBe(hash);
    expect(photoRecipientHash("ola@example.pl")).not.toBe(hash);
    expect(hash).not.toContain("ania");
    expect(photoRecipientHash(null)).toBeNull();
  });
});
