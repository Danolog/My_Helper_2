/**
 * Kreator 4.0 (PR-1a): flaga `ONBOARDING_WIZARD` i decyzja `shouldOpenWizard`.
 *
 * Flaga serwerowa jak `isAIInPlanOpen`: włączona tylko przy wartości dokładnie
 * "on", domyślnie wyłączona — bez zmiennej zachowanie produkcji bez zmian
 * (kreator nigdy się nie otwiera sam).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isOnboardingWizardOn, ONBOARDING_WIZARD_ON_VALUE } from "@/lib/features";
import {
  isWizardPath,
  shouldOpenWizard,
  WIZARD_PATH,
  WIZARD_SKIP_COOKIE,
  wizardSkipCookieString,
  type WizardGateInput,
} from "@/lib/onboarding/wizard-gate";
import { PRIVACY_CONTENT } from "@/lib/legal/content/privacy";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isOnboardingWizardOn — flaga ONBOARDING_WIZARD", () => {
  it('włączona tylko przy wartości dokładnie "on"', () => {
    expect(ONBOARDING_WIZARD_ON_VALUE).toBe("on");
    vi.stubEnv("ONBOARDING_WIZARD", "on");
    expect(isOnboardingWizardOn()).toBe(true);
  });

  it.each([
    ["brak zmiennej", undefined],
    ["pusty napis", ""],
    ["wielka litera", "On"],
    ["spacja na brzegu", " on"],
    ["true", "true"],
    ["1", "1"],
  ])("wyłączona: %s", (_label, value) => {
    vi.stubEnv("ONBOARDING_WIZARD", value);
    expect(isOnboardingWizardOn()).toBe(false);
  });

  it("czytana przy każdym wywołaniu (bez kopii z chwili startu)", () => {
    vi.stubEnv("ONBOARDING_WIZARD", "on");
    expect(isOnboardingWizardOn()).toBe(true);
    vi.stubEnv("ONBOARDING_WIZARD", "off");
    expect(isOnboardingWizardOn()).toBe(false);
  });
});

describe("shouldOpenWizard — przekierowanie z „Dziś” do kreatora", () => {
  /** Właścicielka nowego salonu: jedyny przypadek, w którym kreator się otwiera. */
  const NEW_OWNER: WizardGateInput = {
    wizardOn: true,
    role: "owner",
    isDemo: false,
    writable: true,
    hasServices: false,
    skipCookie: undefined,
  };

  it("właścicielka, salon bez usług, flaga włączona, bez ciasteczka → tak", () => {
    expect(shouldOpenWizard(NEW_OWNER)).toBe(true);
  });

  it.each<[string, Partial<WizardGateInput>]>([
    ["flaga wyłączona (produkcja bez zmian)", { wizardOn: false }],
    ["pracownik", { role: "employee" }],
    ["recepcja", { role: "receptionist" }],
    ["brak roli (konto bez salonu)", { role: null }],
    ["salon demo", { isDemo: true }],
    ["salon tylko do odczytu", { writable: false }],
    ["salon ma już usługi", { hasServices: true }],
    ["ciasteczko pominięcia", { skipCookie: "1" }],
    ["ciasteczko pominięcia z inną wartością", { skipCookie: "x" }],
    ["ciasteczko pominięcia puste", { skipCookie: "" }],
  ])("%s → nie", (_label, override) => {
    expect(shouldOpenWizard({ ...NEW_OWNER, ...override })).toBe(false);
  });

  it("flaga wyłączona przeważa nad każdym innym warunkiem", () => {
    expect(shouldOpenWizard({ ...NEW_OWNER, wizardOn: false })).toBe(false);
  });

  it("adres kreatora i nazwa ciasteczka", () => {
    expect(WIZARD_PATH).toBe("/dashboard/start");
    expect(WIZARD_SKIP_COOKIE).toBe("mh_wizard_skip");
  });
});

describe("polityka prywatności — ciasteczko mh_wizard_skip na liście niezbędnych (sekcja 8)", () => {
  const section8 = () => {
    const start = PRIVACY_CONTENT.indexOf("## 8.");
    const end = PRIVACY_CONTENT.indexOf("## 9.");
    return PRIVACY_CONTENT.slice(start, end);
  };

  it("sekcja 8 wymienia ciasteczko pod nazwą ze stałej, w części „Cookie niezbędne”", () => {
    const s8 = section8();
    const necessary = s8.slice(s8.indexOf("**Cookie niezbędne:**"), s8.indexOf("**Pamięć przeglądarki"));
    expect(necessary).toContain(`\`${WIZARD_SKIP_COOKIE}\``);
    expect(necessary).toMatch(/zamknięciu przeglądarki/);
  });
});

describe("isWizardPath — powłoka kreatora bez nawigacji panelu (D3)", () => {
  it.each(["/dashboard/start", "/dashboard/start/uslugi"])("%s → kreator", (path) => {
    expect(isWizardPath(path)).toBe(true);
  });

  it.each(["/dashboard", "/dashboard/clients", "/dashboard/starter", "/start", "", null, undefined])(
    "%s → nie kreator",
    (path) => {
      expect(isWizardPath(path)).toBe(false);
    }
  );
});

describe("wizardSkipCookieString — ciasteczko „Przejdę do panelu”", () => {
  it("sesyjne (bez Max-Age i Expires), wartość 1, Path=/dashboard, SameSite=Lax", () => {
    const cookie = wizardSkipCookieString(false);
    expect(cookie).toBe(`${WIZARD_SKIP_COOKIE}=1; Path=/dashboard; SameSite=Lax`);
    expect(cookie).not.toMatch(/Max-Age|Expires/i);
  });

  it("na https dochodzi Secure", () => {
    expect(wizardSkipCookieString(true)).toBe(`${WIZARD_SKIP_COOKIE}=1; Path=/dashboard; SameSite=Lax; Secure`);
  });
});
