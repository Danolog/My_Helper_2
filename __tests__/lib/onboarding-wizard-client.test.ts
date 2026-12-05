/**
 * Operacje przeglądarki kreatora 4.0 (`src/lib/onboarding/wizard-client.ts`):
 * dokąd po założeniu salonu (D1) i wyjście „Przejdę do panelu” — najpierw
 * ciasteczko pominięcia, potem twarde przejście na „Dziś”; miejsce wejścia
 * do kreatora z adresu (zdarzenie `wizard_started`, spec 7.3).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WIZARD_SKIP_COOKIE } from "@/lib/onboarding/wizard-gate";
import { afterSalonCreatedPath, exitWizardToPanel, takeWizardEntry } from "@/lib/onboarding/wizard-client";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/onboarding/track-event", () => ({ trackOnboardingEvent: track }));

afterEach(() => {
  document.cookie = `${WIZARD_SKIP_COOKIE}=; Path=/dashboard; Max-Age=0`;
  window.history.replaceState({}, "", "/");
  track.mockReset();
});

describe("afterSalonCreatedPath", () => {
  it("flaga włączona → kreator z miejscem wejścia, wyłączona → „Dziś”", () => {
    expect(afterSalonCreatedPath(true)).toBe("/dashboard/start?wejscie=po_zalozeniu");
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

  it("z krokiem → wizard_exited z tym krokiem przed nawigacją", () => {
    window.history.replaceState({}, "", "/dashboard/start");
    const navigate = vi.fn(() => {
      expect(track).toHaveBeenCalledWith({ name: "wizard_exited", step: "uslugi" });
    });

    exitWizardToPanel(navigate, "uslugi");

    expect(track).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/dashboard");
  });

  it("bez kroku → bez zdarzenia", () => {
    exitWizardToPanel(vi.fn());
    expect(track).not.toHaveBeenCalled();
  });
});

describe("takeWizardEntry", () => {
  it.each([
    ["po_zalozeniu", "po_zalozeniu"],
    ["przekierowanie", "przekierowanie"],
  ] as const)("?wejscie=%s → %s, parametr zdjęty z adresu (inne zostają)", (value, expected) => {
    window.history.replaceState({}, "", `/dashboard/start?krok=gotowe&wejscie=${value}`);

    expect(takeWizardEntry()).toBe(expected);
    expect(window.location.search).toBe("?krok=gotowe");
  });

  it("brak parametru → reczne (np. odświeżenie po zdjęciu parametru)", () => {
    window.history.replaceState({}, "", "/dashboard/start");
    expect(takeWizardEntry()).toBe("reczne");
    expect(takeWizardEntry()).toBe("reczne");
  });

  it("nieznana wartość → reczne, parametr zdjęty", () => {
    window.history.replaceState({}, "", "/dashboard/start?wejscie=evil%3Cscript%3E");
    expect(takeWizardEntry()).toBe("reczne");
    expect(window.location.search).toBe("");
  });
});
