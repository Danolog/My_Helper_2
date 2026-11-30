/**
 * Motywy wizytówki salonu (zadanie 3.7): mapa w src/lib/salon-themes.ts i reguła
 * [data-motyw] w src/app/globals.css. Każdy motyw ma spełniać WCAG 2.2 AA
 * (≥ 4,5:1, zwykły tekst) na tle i karcie jasnego „Pracownia” i ciemnego
 * „Wieczór” — tło i kartę czytamy z globals.css, więc zmiana tokenów globalnych
 * też przechodzi przez tę bramkę.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SALON_THEME,
  SALON_THEMES,
  SALON_THEME_KEYS,
  isSalonThemeKey,
  resolveSalonTheme,
  salonThemeStyle,
  type SalonThemePalette,
} from "@/lib/salon-themes";

const WCAG_AA_TEXT = 4.5;
const css = fs.readFileSync(path.resolve(__dirname, "../../src/app/globals.css"), "utf8");

function channels(hex: string): [number, number, number] {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Motyw ma mieć kolory #RRGGBB: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Wartość tokenu z pierwszego bloku :root albo .dark w globals.css. */
function globalToken(selector: ":root" | ".dark", name: string): string {
  const block = new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const value = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(block)?.[1]?.trim();
  if (!value) throw new Error(`Brak tokenu --${name} w ${selector}`);
  return value;
}

const SURFACES = {
  light: { background: globalToken(":root", "background"), card: globalToken(":root", "card") },
  dark: { background: globalToken(".dark", "background"), card: globalToken(".dark", "card") },
} as const;

/** Pary [tekst, tło] używane na wizytówce. */
function textPairs(palette: SalonThemePalette, surface: { background: string; card: string }) {
  return [
    ["tekst na akcencie (przycisk rezerwacji)", palette.primaryForeground, palette.primary],
    ["akcent na tle (linki, gwiazdka)", palette.primary, surface.background],
    ["akcent na karcie (panel „Twoja wizyta”)", palette.primary, surface.card],
    ["tekst na akcencie miękkim (numery kroków, inicjały)", palette.secondaryForeground, palette.secondary],
  ] as const;
}

describe("mapa motywów", () => {
  it("ma 5 motywów z makiet 3.1 i terakotę jako domyślny", () => {
    expect([...SALON_THEME_KEYS]).toEqual(["terakota", "szalwia", "sliwka", "granat", "grafit"]);
    expect(Object.keys(SALON_THEMES).sort()).toEqual([...SALON_THEME_KEYS].sort());
    expect(DEFAULT_SALON_THEME).toBe("terakota");
  });

  it("nazwy motywów są po polsku, z ogonkami", () => {
    expect(SALON_THEME_KEYS.map((key) => SALON_THEMES[key].label)).toEqual([
      "Terakota",
      "Szałwia",
      "Śliwka",
      "Granat",
      "Grafit",
    ]);
  });

  it("akcenty jasne są równe makiecie 3.1", () => {
    expect(SALON_THEMES.terakota.light.primary).toBe("#A9492A");
    expect(SALON_THEMES.szalwia.light.primary).toBe("#3F6B4F");
    expect(SALON_THEMES.sliwka.light.primary).toBe("#7A3B69");
    expect(SALON_THEMES.granat.light.primary).toBe("#2B4C8C");
    expect(SALON_THEMES.grafit.light.primary).toBe("#3A3A3A");
  });

  it("terakota jest równa tokenom globalnym w obu trybach (domyślna wizytówka = reszta aplikacji)", () => {
    for (const [mode, selector] of [["light", ":root"], ["dark", ".dark"]] as const) {
      const palette = SALON_THEMES.terakota[mode];
      expect(palette.primary).toBe(globalToken(selector, "primary"));
      expect(palette.primaryForeground).toBe(globalToken(selector, "primary-foreground"));
      expect(palette.secondary).toBe(globalToken(selector, "secondary"));
      expect(palette.secondaryForeground).toBe(globalToken(selector, "secondary-foreground"));
    }
  });
});

describe("resolveSalonTheme", () => {
  it.each(SALON_THEME_KEYS)("przepuszcza znany klucz %s", (key) => {
    expect(resolveSalonTheme(key)).toBe(key);
    expect(isSalonThemeKey(key)).toBe(true);
  });

  it("ignoruje wielkość liter i spacje", () => {
    expect(resolveSalonTheme("  Granat ")).toBe("granat");
  });

  it.each([null, undefined, "", "zielony", "szałwia", 42, {}])(
    "nieznana wartość %j daje motyw domyślny",
    (value) => {
      expect(resolveSalonTheme(value)).toBe(DEFAULT_SALON_THEME);
    },
  );

  it("isSalonThemeKey odrzuca nie-napisy i nieznane klucze", () => {
    expect(isSalonThemeKey(undefined)).toBe(false);
    expect(isSalonThemeKey("TERAKOTA")).toBe(false);
  });
});

describe("salonThemeStyle", () => {
  it("daje zmienne jasne i ciemne wybranego motywu", () => {
    const style = salonThemeStyle("szalwia") as Record<string, string>;
    expect(style["--motyw-primary"]).toBe("#3F6B4F");
    expect(style["--motyw-primary-foreground"]).toBe("#FFFFFF");
    expect(style["--motyw-dark-primary"]).toBe("#A8D5B5");
    expect(style["--motyw-dark-secondary-foreground"]).toBe("#BFE3C9");
    expect(Object.keys(style)).toHaveLength(8);
  });

  it("każda zmienna ze stylu jest użyta w regule [data-motyw] w globals.css", () => {
    for (const name of Object.keys(salonThemeStyle(DEFAULT_SALON_THEME))) {
      expect(css, `brak var(${name}) w globals.css`).toContain(`var(${name})`);
    }
    expect(css).toMatch(/\[data-motyw\]\s*\{[^}]*--primary:\s*var\(--motyw-primary\);/);
    expect(css).toMatch(/\.dark \[data-motyw\]\s*\{[^}]*--primary:\s*var\(--motyw-dark-primary\);/);
  });
});

describe("liczydło kontrastu", () => {
  it("czerń na bieli 21:1, biały na terakocie 5,72:1 (README makiet 3.1)", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrast("#FFFFFF", "#A9492A")).toBeCloseTo(5.72, 2);
  });

  it("odrzuca kolor spoza formatu #RRGGBB", () => {
    expect(() => contrast("#FFF", "#000000")).toThrow(/RRGGBB/);
  });
});

describe.each(SALON_THEME_KEYS)("motyw %s: kontrast AA", (key) => {
  describe.each([
    ["jasny „Pracownia”", "light"],
    ["ciemny „Wieczór”", "dark"],
  ] as const)("tryb %s", (_name, mode) => {
    it.each(textPairs(SALON_THEMES[key][mode], SURFACES[mode]))("%s ≥ 4,5:1", (label, text, surface) => {
      const ratio = contrast(text, surface);
      expect(ratio, `${key}/${mode}: ${label} ${text} na ${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        WCAG_AA_TEXT,
      );
    });
  });
});
