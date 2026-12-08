// @vitest-environment node
/**
 * Adres linku potwierdzenia zgody w SMS-ie (`consentConfirmUrl`), skrót tokenu
 * potwierdzenia (`hashConfirmToken`) i to, że strona „Twoja wizyta” niczego
 * nie potwierdza (jej link z panelu ma w rękach personel).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateConfirmToken, hashConfirmToken, isConfirmTokenShape } from "@/lib/consents/confirm-token";
import { CONSENT_CONFIRM_TOKEN_PATTERN } from "@/lib/consents/constants";
import {
  consentConfirmUrl,
  consentListUnsubscribeHeaders,
  consentOneClickUnsubscribeUrl,
  consentUnsubscribeUrl,
  ONE_CLICK_UNSUBSCRIBE_PATH,
} from "@/lib/consents/links";

const TOKEN = "T".repeat(43);

afterEach(() => vi.unstubAllEnvs());

describe("consentConfirmUrl", () => {
  it("https z naszej domeny → pełny adres /potwierdz/<token>", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid/");
    expect(consentConfirmUrl(TOKEN)).toBe(`https://app.example.invalid/potwierdz/${TOKEN}`);
  });

  it("http poza localhost → null (adres niezdatny do SMS-a)", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.invalid");
    expect(consentConfirmUrl(TOKEN)).toBeNull();
  });

  it.each(["", "krotki", "T".repeat(44), `${"T".repeat(42)}/`])("token o złym kształcie %j → null", (token) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
    expect(consentConfirmUrl(token)).toBeNull();
  });
});

describe("consentUnsubscribeUrl (token we fragmencie)", () => {
  it("https z naszej domeny → /wypisz#<token>, token poza ścieżką adresu", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid/");
    const url = consentUnsubscribeUrl(TOKEN)!;
    expect(url).toBe(`https://app.example.invalid/wypisz#${TOKEN}`);
    expect(new URL(url).pathname).toBe("/wypisz");
    expect(new URL(url).hash).toBe(`#${TOKEN}`);
  });

  it("http poza localhost → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.invalid");
    expect(consentUnsubscribeUrl(TOKEN)).toBeNull();
  });

  it.each(["", "krotki", "T".repeat(44), `${"T".repeat(42)}#`])("token o złym kształcie %j → null", (token) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
    expect(consentUnsubscribeUrl(token)).toBeNull();
  });
});

describe("token potwierdzenia: w bazie tylko skrót", () => {
  it("surowy token: 43 znaki base64url, za każdym razem inny", () => {
    const a = generateConfirmToken();
    const b = generateConfirmToken();
    expect(a).toMatch(CONSENT_CONFIRM_TOKEN_PATTERN);
    expect(a).not.toBe(b);
  });

  it("skrót: SHA-256 base64url, stały dla tokenu, inny niż token, ten sam kształt (CHECK kolumny)", () => {
    const token = generateConfirmToken();
    const hash = hashConfirmToken(token);
    expect(hash).toMatch(CONSENT_CONFIRM_TOKEN_PATTERN);
    expect(hash).not.toBe(token);
    expect(hashConfirmToken(token)).toBe(hash);
    expect(hashConfirmToken(generateConfirmToken())).not.toBe(hash);
    // Znany wektor: SHA-256 z 43 × "T".
    expect(hashConfirmToken(TOKEN)).toBe(createHash("sha256").update(TOKEN).digest("base64url"));
  });

  it.each([null, undefined, 42, "", "krotki", "T".repeat(44)])("kształt tokenu %j → false", (value) => {
    expect(isConfirmTokenShape(value)).toBe(false);
  });
});

describe("strona „Twoja wizyta” nie potwierdza zgody", () => {
  const ROOT = join(__dirname, "..", "..");
  it.each(["src/app/w/[token]/page.tsx", "src/lib/visit-link-view.ts"])("%s nie sięga do rejestru zgód", (path) => {
    const source = readFileSync(join(ROOT, path), "utf8");
    expect(source).not.toMatch(/consents\/|confirmVisitConsent|consent-link-action/);
  });
});

describe("consentOneClickUnsubscribeUrl i consentListUnsubscribeHeaders (RFC 8058)", () => {
  it("https → adres trasy POST z tokenem w zapytaniu, nie w ścieżce", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid/");
    const url = consentOneClickUnsubscribeUrl(TOKEN)!;
    expect(url).toBe(`https://app.example.invalid/api/consents/unsubscribe/one-click?token=${TOKEN}`);
    expect(new URL(url).pathname).toBe(ONE_CLICK_UNSUBSCRIBE_PATH);
    expect(new URL(url).pathname).not.toContain(TOKEN);
  });

  it("nagłówki: List-Unsubscribe w nawiasach ostrych i List-Unsubscribe-Post One-Click", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
    expect(consentListUnsubscribeHeaders(TOKEN)).toEqual({
      "List-Unsubscribe": `<https://app.example.invalid/api/consents/unsubscribe/one-click?token=${TOKEN}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("http poza localhost → null (nagłówków nie ma)", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.invalid");
    expect(consentOneClickUnsubscribeUrl(TOKEN)).toBeNull();
    expect(consentListUnsubscribeHeaders(TOKEN)).toBeNull();
  });

  it.each(["", "krotki", "T".repeat(44), `${"T".repeat(42)}>`, `${"T".repeat(42)}\r`])(
    "token o złym kształcie %j → null (bez wstrzyknięcia w nagłówek)",
    (token) => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
      expect(consentOneClickUnsubscribeUrl(token)).toBeNull();
      expect(consentListUnsubscribeHeaders(token)).toBeNull();
    }
  );
});
