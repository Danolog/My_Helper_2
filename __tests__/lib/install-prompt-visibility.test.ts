/**
 * Widoczność dymka „Zainstaluj MyHelper” (recenzja Mili PR #712, K-PWA):
 * ścieżki, na których jest ukryty, położenie nad dolną nawigacją panelu
 * i licznik wyciszeń zgłaszanych przez ekrany.
 */
import { describe, expect, it } from "vitest";
import {
  installPromptPlacement,
  isInstallPromptHiddenPath,
  suppressInstallPrompt,
} from "@/lib/pwa/install-prompt-visibility";

describe("isInstallPromptHiddenPath", () => {
  it.each([
    "/dashboard/start",
    "/dashboard/start/uslugi",
    "/login",
    "/register",
    "/register/owner",
    "/forgot-password",
    "/reset-password",
  ])("%s → ukryty", (path) => {
    expect(isInstallPromptHiddenPath(path)).toBe(true);
  });

  it.each(["/", "/dashboard", "/dashboard/starter", "/dashboard/clients", "/loginx", "/registered", "/salons", null, undefined])(
    "%s → może się pokazać",
    (path) => {
      expect(isInstallPromptHiddenPath(path)).toBe(false);
    }
  );
});

describe("installPromptPlacement", () => {
  it.each(["/dashboard", "/dashboard/clients"])("%s: nad dolną nawigacją na telefonie", (path) => {
    expect(installPromptPlacement(path)).toBe("bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-4");
  });

  it.each(["/", "/salons", "/dashboardx", null])("%s: 16 px od dołu", (path) => {
    expect(installPromptPlacement(path)).toBe("bottom-4");
  });
});

describe("suppressInstallPrompt", () => {
  it("zwolnienie jest jednorazowe: podwójne wywołanie nie zdejmuje cudzego wyciszenia", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useInstallPromptSuppressed } = await import("@/lib/pwa/install-prompt-visibility");
    const { result, rerender } = renderHook(() => useInstallPromptSuppressed());
    expect(result.current).toBe(false);

    const first = suppressInstallPrompt();
    const second = suppressInstallPrompt();
    rerender();
    expect(result.current).toBe(true);

    first();
    first();
    rerender();
    expect(result.current).toBe(true);

    second();
    rerender();
    expect(result.current).toBe(false);
  });
});
