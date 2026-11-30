/**
 * Motywy kolorystyczne wizytówki salonu (zadanie 3.7, makiety 3.1 „Pracownia”).
 *
 * Motyw to zestaw tokenów (`--primary`, `--secondary` …) nadpisywanych na
 * kontenerze wizytówki, osobno dla jasnego i ciemnego trybu. Reszta strony
 * (tło, karty, tekst) zostaje z `src/app/globals.css`, więc motyw zmienia
 * tylko akcent: przycisk rezerwacji, nagłówki kategorii, wyróżnienia.
 *
 * Tabela salonów nie ma dziś pola na motyw. Wybór motywu przez salon wymaga
 * migracji (osobne zadanie) — do tego czasu każdy salon dostaje
 * `DEFAULT_SALON_THEME`, a `resolveSalonTheme()` jest miejscem, w które
 * trafi wartość z bazy.
 *
 * Każda para tekst/tło spełnia WCAG AA (≥ 4,5:1) na tle i karcie obu trybów —
 * pilnuje __tests__/lib/salon-themes.test.ts.
 */
import type { CSSProperties } from "react";

export const SALON_THEME_KEYS = ["terakota", "szalwia", "sliwka", "granat", "grafit"] as const;

export type SalonThemeKey = (typeof SALON_THEME_KEYS)[number];

export const DEFAULT_SALON_THEME: SalonThemeKey = "terakota";

/** Tokeny nadpisywane przez motyw w jednym trybie (jasnym albo ciemnym). */
export interface SalonThemePalette {
  /** Akcent: przycisk główny, pierścień fokusu. */
  primary: string;
  /** Tekst na akcencie. */
  primaryForeground: string;
  /** „Akcent miękki”: tło wyróżnień (numery kroków, plakietki). */
  secondary: string;
  /** Tekst na akcencie miękkim. */
  secondaryForeground: string;
}

export interface SalonTheme {
  label: string;
  light: SalonThemePalette;
  dark: SalonThemePalette;
}

/*
 * Jasne akcenty z makiety 3.1 (index.html, przełącznik motywu). Akcent miękki
 * w jasnym trybie = 10% akcentu na bieli; w ciemnym = 15% akcentu na karcie
 * „Wieczoru” (#231D27). Terakota w obu trybach jest równa tokenom globalnym,
 * więc domyślna wizytówka wygląda jak reszta aplikacji.
 */
export const SALON_THEMES: Readonly<Record<SalonThemeKey, SalonTheme>> = {
  terakota: {
    label: "Terakota",
    light: { primary: "#A9492A", primaryForeground: "#FFFFFF", secondary: "#F7E8DF", secondaryForeground: "#8E3B20" },
    dark: { primary: "#F0B7A0", primaryForeground: "#2A1810", secondary: "#3A2A2C", secondaryForeground: "#F6C7B4" },
  },
  szalwia: {
    label: "Szałwia",
    light: { primary: "#3F6B4F", primaryForeground: "#FFFFFF", secondary: "#ECF0ED", secondaryForeground: "#2F5340" },
    dark: { primary: "#A8D5B5", primaryForeground: "#0F2418", secondary: "#37393C", secondaryForeground: "#BFE3C9" },
  },
  sliwka: {
    label: "Śliwka",
    light: { primary: "#7A3B69", primaryForeground: "#FFFFFF", secondary: "#F2EBF0", secondaryForeground: "#632F55" },
    dark: { primary: "#E2B3D6", primaryForeground: "#2A1026", secondary: "#403441", secondaryForeground: "#EDCAE4" },
  },
  granat: {
    label: "Granat",
    light: { primary: "#2B4C8C", primaryForeground: "#FFFFFF", secondary: "#EAEDF4", secondaryForeground: "#223D72" },
    dark: { primary: "#A9C2F0", primaryForeground: "#0E1B2E", secondary: "#373645", secondaryForeground: "#C3D5F5" },
  },
  grafit: {
    label: "Grafit",
    light: { primary: "#3A3A3A", primaryForeground: "#FFFFFF", secondary: "#EBEBEB", secondaryForeground: "#2E2E2E" },
    dark: { primary: "#D4D4D4", primaryForeground: "#1C1C1C", secondary: "#3E3841", secondaryForeground: "#E4E4E4" },
  },
};

export function isSalonThemeKey(value: unknown): value is SalonThemeKey {
  return typeof value === "string" && (SALON_THEME_KEYS as readonly string[]).includes(value);
}

/**
 * Klucz motywu z dowolnej wartości (pole salonu w przyszłości, `?motyw=` w
 * podglądzie). Nieznana, pusta albo zła wartość daje motyw domyślny — strona
 * nigdy nie zostaje bez akcentu.
 */
export function resolveSalonTheme(value: unknown): SalonThemeKey {
  if (typeof value !== "string") return DEFAULT_SALON_THEME;
  const normalized = value.trim().toLowerCase();
  return isSalonThemeKey(normalized) ? normalized : DEFAULT_SALON_THEME;
}

/**
 * Zmienne CSS motywu dla kontenera z `data-motyw`. Reguła w globals.css
 * przepisuje je na tokeny: `--motyw-*` w jasnym trybie, `--motyw-dark-*`
 * pod `.dark`. Obie wersje idą w stylu, bo tryb przełącza klasa na <html>.
 */
export function salonThemeStyle(key: SalonThemeKey): CSSProperties {
  const { light, dark } = SALON_THEMES[key];
  return {
    "--motyw-primary": light.primary,
    "--motyw-primary-foreground": light.primaryForeground,
    "--motyw-secondary": light.secondary,
    "--motyw-secondary-foreground": light.secondaryForeground,
    "--motyw-dark-primary": dark.primary,
    "--motyw-dark-primary-foreground": dark.primaryForeground,
    "--motyw-dark-secondary": dark.secondary,
    "--motyw-dark-secondary-foreground": dark.secondaryForeground,
  } as CSSProperties;
}
