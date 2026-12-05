import { useEffect, useSyncExternalStore } from "react";
import { isWizardPath } from "@/lib/onboarding/wizard-gate";

/**
 * Kiedy dymek „Zainstaluj MyHelper” (`InstallPrompt`) nie może się pokazać
 * (recenzja Mili PR #712, K-PWA): przy 375 px zasłaniał pola i przyklejony
 * przycisk zakładania salonu.
 *
 * - ścieżki: kreator (`/dashboard/start`), logowanie, rejestracja,
 *   przypomnienie i ustawienie hasła;
 * - ekrany bez własnej ścieżki: ekran 1 kreatora (`SalonSetupScreen`) żyje
 *   pod dowolnym adresem panelu, więc sam zgłasza wyciszenie
 *   (`useSuppressInstallPrompt`) na czas, gdy jest na ekranie.
 *
 * W panelu dymek stoi nad dolną nawigacją telefonu (`installPromptPlacement`).
 */

const AUTH_PATHS = ["/login", "/register", "/forgot-password", "/reset-password"] as const;

function matchesPath(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** Ścieżka, na której dymek instalacji jest zawsze ukryty. */
export function isInstallPromptHiddenPath(pathname: string | null | undefined): boolean {
  const path = pathname ?? "";
  return isWizardPath(path) || AUTH_PATHS.some((base) => matchesPath(path, base));
}

/**
 * Położenie dymka: w panelu (`/dashboard…`) na telefonie nad dolną nawigacją
 * (56 px + strefa bezpieczna + 16 px odstępu), od `md` — jak wszędzie, 16 px
 * od dołu (panel nie ma tam dolnej nawigacji).
 */
export function installPromptPlacement(pathname: string | null | undefined): string {
  return matchesPath(pathname ?? "", "/dashboard")
    ? "bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-4"
    : "bottom-4";
}

let suppressors = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Wycisza dymek do wywołania zwróconej funkcji (wielokrotne wywołanie — bez skutku). */
export function suppressInstallPrompt(): () => void {
  suppressors += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    suppressors -= 1;
    emit();
  };
}

/** Czy któryś ekran wycisza teraz dymek. */
export function useInstallPromptSuppressed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => suppressors > 0,
    () => false
  );
}

/** Wycisza dymek, dopóki komponent jest na ekranie. */
export function useSuppressInstallPrompt(): void {
  useEffect(() => suppressInstallPrompt(), []);
}
