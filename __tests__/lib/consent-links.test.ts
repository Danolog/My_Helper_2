// @vitest-environment node
/**
 * Adres linku potwierdzenia zgody w SMS-ie (`consentConfirmUrl`) i reguła, które
 * linki „Twoja wizyta” mogą potwierdzić zgodę (`visitTokenConfirmsConsent`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { consentConfirmUrl } from "@/lib/consents/links";
import { visitTokenConfirmsConsent } from "@/lib/visit-link-view";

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

describe("visitTokenConfirmsConsent", () => {
  it("tylko link wysłany przez salon (panel); link z ekranu po rezerwacji nie potwierdza", () => {
    expect(visitTokenConfirmsConsent("panel")).toBe(true);
    expect(visitTokenConfirmsConsent("booking")).toBe(false);
    expect(visitTokenConfirmsConsent("")).toBe(false);
  });
});
