// @vitest-environment node
/**
 * Token wypisania jednym kliknięciem (`src/lib/consents/one-click-token.ts`):
 * podpis HMAC salonu i zgody, osobny od stałego tokenu wypisania, który nigdy
 * nie trafia do adresu z nagłówka List-Unsubscribe.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "@/lib/consents/constants";
import {
  consentListUnsubscribeHeaders,
  issueOneClickToken,
  ONE_CLICK_TOKEN_PATTERN,
  ONE_CLICK_UNSUBSCRIBE_PATH,
  verifyOneClickToken,
} from "@/lib/consents/one-click-token";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONSENT = "0e0e0e0e-0000-4000-8000-00000000000e";
const SECRET = randomBytes(32).toString("hex");

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid/");
});
afterEach(() => vi.unstubAllEnvs());

describe("issueOneClickToken / verifyOneClickToken", () => {
  it("token wraca do salonu i zgody, z których powstał", () => {
    const token = issueOneClickToken(SALON, CONSENT)!;
    expect(token).toMatch(ONE_CLICK_TOKEN_PATTERN);
    expect(verifyOneClickToken(token)).toEqual({ salonId: SALON, consentId: CONSENT });
  });

  it("kształt różny od stałego tokenu wypisania (strona /wypisz go nie przyjmie)", () => {
    const token = issueOneClickToken(SALON, CONSENT)!;
    expect(CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)).toBe(false);
    expect(verifyOneClickToken("A".repeat(43))).toBeNull();
  });

  it("zmieniony podpis albo zamienione id → null", () => {
    const token = issueOneClickToken(SALON, CONSENT)!;
    const body = Buffer.from(token.slice(3), "base64url");
    const badMac = Buffer.from(body);
    badMac[47] = badMac[47]! ^ 1;
    expect(verifyOneClickToken(`o1.${badMac.toString("base64url")}`)).toBeNull();
    const otherConsent = Buffer.from(body);
    otherConsent[20] = otherConsent[20]! ^ 1;
    expect(verifyOneClickToken(`o1.${otherConsent.toString("base64url")}`)).toBeNull();
  });

  it("token z innym sekretem → null", () => {
    const token = issueOneClickToken(SALON, CONSENT)!;
    const other = randomBytes(32).toString("hex");
    vi.stubEnv("BETTER_AUTH_SECRET", other);
    expect(verifyOneClickToken(token)).toBeNull();
  });

  it("bez sekretu (albo krótszego niż 32 znaki) tokenów nie ma i żaden nie przechodzi", () => {
    const token = issueOneClickToken(SALON, CONSENT)!;
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    expect(issueOneClickToken(SALON, CONSENT)).toBeNull();
    expect(verifyOneClickToken(token)).toBeNull();
    const tooShort = randomBytes(8).toString("hex");
    vi.stubEnv("BETTER_AUTH_SECRET", tooShort);
    expect(issueOneClickToken(SALON, CONSENT)).toBeNull();
  });

  it.each([undefined, 7, "", "o1.", `o1.${"A".repeat(63)}`, `o2.${"A".repeat(64)}`, `o1.${"A".repeat(64)}`])(
    "zły albo niepodpisany token %j → null",
    (token) => {
      expect(verifyOneClickToken(token)).toBeNull();
    }
  );

  it("id spoza UUID → brak tokenu", () => {
    expect(issueOneClickToken("salon-1", CONSENT)).toBeNull();
    expect(issueOneClickToken(SALON, "k1")).toBeNull();
  });
});

describe("consentListUnsubscribeHeaders", () => {
  it("https: adres trasy POST z tokenem jednego kliknięcia w zapytaniu i List-Unsubscribe-Post", () => {
    const headers = consentListUnsubscribeHeaders(SALON, CONSENT)!;
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const url = new URL(headers["List-Unsubscribe"]!.slice(1, -1));
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/app\.example\.invalid\/.+>$/);
    expect(url.pathname).toBe(ONE_CLICK_UNSUBSCRIBE_PATH);
    expect(verifyOneClickToken(url.searchParams.get("token"))).toEqual({ salonId: SALON, consentId: CONSENT });
  });

  it("http poza localhost albo brak sekretu → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.invalid");
    expect(consentListUnsubscribeHeaders(SALON, CONSENT)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    expect(consentListUnsubscribeHeaders(SALON, CONSENT)).toBeNull();
  });
});
