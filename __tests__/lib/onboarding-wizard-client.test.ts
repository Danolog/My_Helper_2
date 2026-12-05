/**
 * Operacje przeglądarki kreatora 4.0 (`src/lib/onboarding/wizard-client.ts`):
 * dokąd po założeniu salonu (D1) i wyjście „Przejdę do panelu” — najpierw
 * ciasteczko pominięcia, potem twarde przejście na „Dziś”.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WIZARD_SKIP_COOKIE } from "@/lib/onboarding/wizard-gate";
import { afterSalonCreatedPath, exitWizardToPanel } from "@/lib/onboarding/wizard-client";

afterEach(() => {
  document.cookie = `${WIZARD_SKIP_COOKIE}=; Path=/dashboard; Max-Age=0`;
  window.history.replaceState({}, "", "/");
});

describe("afterSalonCreatedPath", () => {
  it("flaga włączona → kreator, wyłączona → „Dziś”", () => {
    expect(afterSalonCreatedPath(true)).toBe("/dashboard/start");
    expect(afterSalonCreatedPath(false)).toBe("/dashboard");
  });
});

describe("exitWizardToPanel", () => {
  it("ustawia ciasteczko pominięcia (widoczne pod /dashboard), potem przejście na /dashboard", () => {
    window.history.replaceState({}, "", "/dashboard/start");
    const navigate = vi.fn(() => {
      // W chwili przejścia ciasteczko już jest.
      expect(document.cookie).toContain(`${WIZARD_SKIP_COOKIE}=1`);
    });

    exitWizardToPanel(navigate);

    expect(navigate).toHaveBeenCalledWith("/dashboard");
  });

  it("ciasteczko ma Path=/dashboard: poza panelem niewidoczne", () => {
    window.history.replaceState({}, "", "/dashboard/start");
    exitWizardToPanel(vi.fn());
    window.history.replaceState({}, "", "/appointments");

    expect(document.cookie).not.toContain(WIZARD_SKIP_COOKIE);
  });
});
