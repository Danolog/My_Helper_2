/**
 * Zdanie o utracie pozostałych dni okresu próbnego przy zgodzie na regulamin
 * podczas zakupu planu: widoczne tylko w trwającym okresie próbnym.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import { TRIAL_FORFEIT_ON_PURCHASE_TEXT, trialForfeitApplies } from "@/lib/legal/checkout-consent";
import { TERMS_CONTENT_WITH_PAYMENTS } from "@/lib/legal/content/terms";
import { resolveSalonAccess } from "@/lib/subscription-predicates";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const FUTURE = "2026-12-15T12:00:00.000Z";
const PAST = "2026-12-01T12:00:00.000Z";
const CONSENT = { href: "/terms", version: "2026-12-10" };

function renderField(trialActive?: boolean) {
  return render(
    <CheckoutTermsConsentField
      id="test-accept-terms"
      consent={CONSENT}
      checked={false}
      onCheckedChange={() => {}}
      {...(trialActive === undefined ? {} : { trialActive })}
    />,
  );
}

describe("trialForfeitApplies", () => {
  it("trwający okres próbny: tak", () => {
    expect(trialForfeitApplies("trialing", FUTURE, NOW)).toBe(true);
    expect(trialForfeitApplies("trialing", new Date(FUTURE), NOW)).toBe(true);
  });

  it("okres próbny po terminie (tylko do odczytu): nie", () => {
    expect(trialForfeitApplies("trialing", PAST, NOW)).toBe(false);
  });

  it("koniec okresu dokładnie teraz: nie (koniec wyłącznie)", () => {
    expect(trialForfeitApplies("trialing", NOW.toISOString(), NOW)).toBe(false);
  });

  it("trialing bez daty końca: nie (dostęp liczy taki okres jako wygasły)", () => {
    expect(trialForfeitApplies("trialing", null, NOW)).toBe(false);
  });

  it("nieprawidłowa data końca: nie", () => {
    expect(trialForfeitApplies("trialing", "nie-data", NOW)).toBe(false);
  });

  // Zdanie o przepadających dniach pokazujemy dokładnie wtedy, gdy dostęp
  // salonu jest w trwającym okresie próbnym — jedna reguła w obu miejscach.
  it.each([
    ["po terminie", PAST],
    ["dokładnie teraz", NOW.toISOString()],
    ["przed terminem", FUTURE],
    ["bez daty końca", null],
  ])("zgodne z resolveSalonAccess: %s", (_label, trialEndsAt) => {
    const access = resolveSalonAccess(
      [
        {
          status: "trialing",
          planSlug: "basic",
          trialEndsAt: trialEndsAt === null ? null : new Date(trialEndsAt),
          currentPeriodStart: null,
          currentPeriodEnd: null,
          createdAt: new Date("2026-11-24T12:00:00.000Z"),
          pilotEndsAt: null,
        },
      ],
      NOW,
    );
    expect(trialForfeitApplies("trialing", trialEndsAt, NOW)).toBe(access.state === "trialing");
  });

  it.each(["active", "expired", "past_due", "canceled", "incomplete", ""])("status %s: nie", (status) => {
    expect(trialForfeitApplies(status, FUTURE, NOW)).toBe(false);
  });
});

describe("CheckoutTermsConsentField — zdanie o okresie próbnym", () => {
  it("okres próbny: zdanie widoczne w zgodzie", () => {
    renderField(true);
    expect(screen.getByTestId("checkout-trial-forfeit")).toHaveTextContent(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
    expect(screen.getByTestId("checkout-terms-consent")).toHaveTextContent(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
  });

  it.each([
    ["active", trialForfeitApplies("active", null, NOW)],
    ["expired", trialForfeitApplies("expired", null, NOW)],
    ["okres próbny po terminie", trialForfeitApplies("trialing", PAST, NOW)],
    ["okres próbny bez daty końca", trialForfeitApplies("trialing", null, NOW)],
  ])("%s: zdania nie ma", (_label, trialActive) => {
    renderField(trialActive);
    expect(screen.getByTestId("checkout-terms-consent")).toBeInTheDocument();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
  });

  it("domyślnie (bez propsa) zdania nie ma", () => {
    renderField();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
  });

  it("brak zgody (consent null): nic się nie renderuje, także zdanie", () => {
    const { container } = render(
      <CheckoutTermsConsentField id="x" consent={null} checked={false} onCheckedChange={() => {}} trialActive />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("zgodne z płatnym regulaminem: okres liczony od dnia zakupu, zakup także w okresie próbnym", () => {
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain("liczony od dnia zakupu");
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain("w okresie próbnym albo po nim");
  });
});
