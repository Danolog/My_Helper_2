/**
 * Kontrast tokenów motywu (zadanie 3.3): jasny „Pracownia” (:root) i ciemny
 * „Wieczór” (.dark) w src/app/globals.css. Każda para tekst/tło, której
 * używają komponenty shadcn, musi mieć co najmniej 4,5:1 (WCAG 2.2 AA,
 * zwykły tekst). Test czyta plik CSS, więc zmiana wartości tokenu, która
 * psuje kontrast, zatrzymuje się na tej bramce, a nie w przeglądarce.
 *
 * Liczydło obsługuje formaty używane w pliku: #RGB, #RRGGBB i oklch(L C H).
 * Wartość z kryciem (np. "oklch(... / 40%)") nie jest kolorem tekstu ani
 * tła i jest odrzucana — taki token nie może być w parze tekstowej.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STATUS_STYLES } from "../../src/components/dashboard/dashboard-types";
import { STATUS_BADGE, TINT_BADGE } from "../../src/lib/status-tint";
import { PRIORITY_BADGE_STYLES as DAILY_PRIORITY_BADGE_STYLES } from "../../src/components/dashboard/daily-recommendations";
import {
  PRIORITY_BADGE_STYLES as WEEKLY_PRIORITY_BADGE_STYLES,
  WEEKLY_TYPE_COLORS,
} from "../../src/components/dashboard/weekly-recommendations";
import { TRIAL_TONES } from "../../src/components/subscription/trial-tone";

const WCAG_AA_TEXT = 4.5;
const CSS_PATH = path.resolve(__dirname, "../../src/app/globals.css");

type Rgb = [number, number, number];

function parseHex(value: string): Rgb {
  const hex = value.slice(1);
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Nieobsługiwany kolor hex: ${value}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255) as Rgb;
}

/** oklch → sRGB (0–1, z przycięciem do gamutu) według CSS Color 4. */
function parseOklch(value: string): Rgb {
  const match = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/i.exec(value);
  if (!match) throw new Error(`Nieobsługiwany kolor oklch (albo z kryciem): ${value}`);
  const l = Number(match[1]) / (match[2] ? 100 : 1);
  const c = Number(match[3]);
  const h = (Number(match[4]) * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);

  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;

  const linear = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return linear.map((v) => {
    const clamped = Math.min(1, Math.max(0, v));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function parseColor(value: string): Rgb {
  const v = value.trim();
  if (v.startsWith("#")) return parseHex(v);
  if (/^oklch\(/i.test(v)) return parseOklch(v);
  throw new Error(`Nieobsługiwany format koloru: ${value}`);
}

function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(parseColor(a));
  const lb = relativeLuminance(parseColor(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Zmienne z wszystkich bloków o danym selektorze (później zdefiniowane wygrywają). */
function readTokens(css: string, selector: ":root" | ".dark"): Record<string, string> {
  const escaped = selector.replace(".", "\\.");
  const blockRe = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g");
  const tokens: Record<string, string> = {};
  for (const block of css.matchAll(blockRe)) {
    const body = (block[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const decl of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
      const [, name, value] = decl;
      if (name && value) tokens[name] = value.trim();
    }
  }
  return tokens;
}

/** Wartość tokenu; brak tokenu to błąd testu, nie „undefined” w obliczeniu. */
function token(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (!value) throw new Error(`Brak tokenu --${name}`);
  return value;
}

/** Pary [tekst, tło] używane przez komponenty shadcn i szablon strony. */
const TEXT_PAIRS: ReadonlyArray<[string, string]> = [
  ["foreground", "background"],
  ["foreground", "card"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["primary", "background"],
  ["primary", "card"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["accent-foreground", "accent"],
  ["destructive-foreground", "destructive"],
  ["destructive", "background"],
  ["destructive", "card"],
  ["sidebar-foreground", "sidebar"],
  ["muted-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["success", "background"],
  ["success", "card"],
  ["success-foreground", "success"],
  ["warning", "background"],
  ["warning", "card"],
  ["warning-foreground", "warning"],
  ["info", "background"],
  ["info", "card"],
  ["info-foreground", "info"],
  ["chart-4", "background"],
  ["chart-4", "card"],
  // Panel wartości obok logowania i rejestracji (zadanie 3.8): nagłówek i opis
  // punktów na tle --secondary, ikona --primary na kółku --card.
  ["foreground", "secondary"],
  ["muted-foreground", "secondary"],
  // Tekst na wypełnionym tokenie (słupki raportów, toasty, plakietki): w ciemnym
  // motywie tokeny są jasne, więc biały tekst by tu nie przeszedł (zob. PR #582).
  ["success-foreground", "success"],
  ["warning-foreground", "warning"],
  ["info-foreground", "info"],
  ["destructive-foreground", "destructive"],
  ["chart-4-foreground", "chart-4"],
];

const css = fs.readFileSync(CSS_PATH, "utf8");

describe("liczydło kontrastu", () => {
  it("czerń na bieli daje 21:1, kolor sam ze sobą 1:1", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#A9492A", "#A9492A")).toBeCloseTo(1, 5);
  });

  it("jest symetryczne i rozumie skrócony hex", () => {
    expect(contrastRatio("#fff", "#2A211B")).toBeCloseTo(contrastRatio("#2A211B", "#FFFFFF"), 10);
  });

  it("oklch(1 0 0) i oklch(0 0 0) to biel i czerń, także z L w procentach", () => {
    expect(contrastRatio("oklch(1 0 0)", "oklch(0 0 0)")).toBeCloseTo(21, 2);
    expect(contrastRatio("oklch(100% 0 0)", "#FFFFFF")).toBeCloseTo(1, 2);
  });

  it("zgadza się z wartościami z makiety (README makiet 3.1)", () => {
    // biały na terakocie „Pracowni” — 5,72:1; tekst na tle — 14,39:1
    expect(contrastRatio("#FFFFFF", "#A9492A")).toBeCloseTo(5.72, 2);
    expect(contrastRatio("#2A211B", "#F8F4EE")).toBeCloseTo(14.39, 2);
    // dawna terakota #C4704B nie spełniała AA z białym tekstem
    expect(contrastRatio("#FFFFFF", "#C4704B")).toBeLessThan(WCAG_AA_TEXT);
  });

  it("odrzuca kolor z kryciem i nieznany format", () => {
    expect(() => parseColor("oklch(0.6 0.12 45 / 40%)")).toThrow(/oklch/);
    expect(() => parseColor("rgb(0 0 0)")).toThrow(/format/);
    expect(() => parseColor("#12345")).toThrow(/hex/);
  });
});

describe.each([
  ["jasny „Pracownia” (:root)", ":root" as const],
  ["ciemny „Wieczór” (.dark)", ".dark" as const],
])("motyw %s", (_name, selector) => {
  const tokens = readTokens(css, selector);

  it("definiuje wszystkie tokeny par tekstowych", () => {
    const missing = [...new Set(TEXT_PAIRS.flat())].filter((name) => !tokens[name]);
    expect(missing).toEqual([]);
  });

  it.each(TEXT_PAIRS)("--%s na --%s ma co najmniej 4,5:1", (text, surface) => {
    const textColor = token(tokens, text);
    const surfaceColor = token(tokens, surface);
    const ratio = contrastRatio(textColor, surfaceColor);
    expect(
      ratio,
      `${text} ${textColor} na ${surface} ${surfaceColor}: ${ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

/** Mieszanie w sRGB: przybliża color-mix Tailwinda dla klas z kryciem (bg-destructive/60). */
function mixHex(top: string, topShare: number, bottom: string): string {
  const a = parseColor(top);
  const b = parseColor(bottom);
  const hex = a.map((v, i) => {
    const mixed = v * topShare + (b[i] ?? 0) * (1 - topShare);
    return Math.round(mixed * 255).toString(16).padStart(2, "0");
  });
  return `#${hex.join("")}`;
}

describe("ciemny motyw: biały tekst na przycisku destructive z kryciem 60%", () => {
  const dark = readTokens(css, ".dark");

  it.each(["background", "card"])("na tle --%s ma co najmniej 4,5:1", (surface) => {
    const button = mixHex(token(dark, "destructive"), 0.6, token(dark, surface));
    expect(contrastRatio("#FFFFFF", button)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

// Przycisk outline (button.tsx): po najechaniu jasny motyw ma hover:bg-foreground
// hover:text-background, ciemny hover:bg-input/50 z tekstem --foreground (bez
// dark:hover:text-foreground tekst zostawał ciemny: ok. 1,4:1, recenzja PR #714).
describe.each([
  ["jasny", ":root" as const, false],
  ["ciemny", ".dark" as const, true],
])("motyw %s: przycisk outline po najechaniu", (_name, selector, isDark) => {
  const tokens = readTokens(css, selector);
  const button = fs.readFileSync(path.resolve(__dirname, "../../src/components/ui/button.tsx"), "utf8");
  const outline = /outline:\s*"([^"]*)"/.exec(button)?.[1] ?? "";

  it("klasy: tekst po najechaniu jest ustawiony w obu motywach", () => {
    expect(outline).toContain("hover:bg-foreground");
    expect(outline).toContain("hover:text-background");
    expect(outline).toContain("dark:hover:bg-input/50");
    expect(outline).toContain("dark:hover:text-foreground");
  });

  it.each(["background", "card"])("tekst na tle najechania (podłoże --%s) ma co najmniej 4,5:1", (surface) => {
    const hoverBg = isDark
      ? mixHex(token(tokens, "input"), 0.5, token(tokens, surface))
      : token(tokens, "foreground");
    const text = token(tokens, isDark ? "foreground" : "background");
    const ratio = contrastRatio(text, hoverBg);
    expect(ratio, `outline hover: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: wyspy statusów z kryciem na karcie i tle", (_name, selector) => {
  const tokens = readTokens(css, selector);

  // Spoczynek /10, najazd /15 (hover:bg-destructive/15 w plakietkach marży).
  it.each(["success", "warning", "info", "destructive"])(
    "--%s na własnej wyspie /10 i /15 ma co najmniej 4,5:1",
    (status) => {
      for (const surface of ["background", "card"]) {
        for (const share of [0.1, 0.15]) {
          const island = mixHex(token(tokens, status), share, token(tokens, surface));
          const ratio = contrastRatio(token(tokens, status), island);
          expect(
            ratio,
            `${status} na ${status}/${share * 100} nad ${surface}: ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
        }
      }
    },
  );
});

// Bloki wizyt w kalendarzu (calendar-event.tsx): tło to 15% tokenu statusu
// zmieszane z --card (color-mix in srgb, czyli to samo co mixHex), tekst
// --foreground. Anulowana: --muted-foreground na --muted.
const CALENDAR_BLOCK_SHARE = 0.15;

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: bloki wizyt w kalendarzu", (_name, selector) => {
  const tokens = readTokens(css, selector);

  it.each(["warning", "info", "success", "destructive"])(
    "--foreground na bloku --%s/15 nad --card ma co najmniej 4,5:1",
    (status) => {
      const block = mixHex(token(tokens, status), CALENDAR_BLOCK_SHARE, token(tokens, "card"));
      const ratio = contrastRatio(token(tokens, "foreground"), block);
      expect(ratio, `foreground na ${status}/15: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        WCAG_AA_TEXT,
      );
    },
  );

  it("--muted-foreground na bloku anulowanej wizyty (--muted) ma co najmniej 4,5:1", () => {
    const ratio = contrastRatio(token(tokens, "muted-foreground"), token(tokens, "muted"));
    expect(ratio).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it("ikona zadatku (--warning na --card) ma co najmniej 3:1 (element graficzny)", () => {
    expect(contrastRatio(token(tokens, "warning"), token(tokens, "card"))).toBeGreaterThanOrEqual(3);
  });
});

// Odznaki statusu na ekranie „Dziś” (STATUS_STYLES): tło to ta sama nieprzezroczysta
// mieszanka co blok w kalendarzu, więc nie zależy od wiersza pod spodem (--card, --background
// ani --accent wiersza „następna wizyta”). Test czyta faktyczne klasy, nie kopię liczb.
const SURFACE_RE = /(^|\s)(hover:)?bg-\[color:color-mix\(in_srgb,var\(--([\w-]+)\)_(\d+)%,var\(--([\w-]+)\)\)\]/g;

function badgeSurface(classes: string, hover: boolean): string | null {
  for (const m of classes.matchAll(SURFACE_RE)) {
    if (Boolean(m[2]) === hover) return m[0].trim();
  }
  return null;
}

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: odznaki statusu na ekranie „Dziś”", (_name, selector) => {
  const tokens = readTokens(css, selector);

  it.each(Object.keys(STATUS_STYLES))("odznaka %s ma tekst na swoim tle ≥ 4,5:1, także po najechaniu", (status) => {
    const classes = STATUS_STYLES[status] ?? "";
    // Brak klas z kryciem (bg-x/15): kontrast zależałby od wiersza pod odznaką.
    expect(classes).not.toMatch(/(^|\s)(hover:)?bg-[\w-]+\/\d+/);

    const textToken = classes.includes("text-muted-foreground") ? "muted-foreground" : "foreground";
    for (const hover of [false, true]) {
      const surface = badgeSurface(classes, hover);
      let background: string;
      if (surface) {
        const m = /var\(--([\w-]+)\)_(\d+)%,var\(--([\w-]+)\)/.exec(surface);
        background = mixHex(token(tokens, m![1]!), Number(m![2]) / 100, token(tokens, m![3]!));
      } else {
        const solid = new RegExp(`(^|\\s)${hover ? "hover:" : ""}bg-([\\w-]+)(?=\\s|$)`).exec(classes);
        expect(solid, `${status}: brak ${hover ? "hover:" : ""}tła`).not.toBeNull();
        background = token(tokens, solid![2]!);
      }
      const ratio = contrastRatio(token(tokens, textToken), background);
      expect(ratio, `${status}${hover ? " hover" : ""}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        WCAG_AA_TEXT,
      );
    }
  });
});

// Plakietki priorytetu w rekomendacjach: nieprzezroczyste tło niezależne od wiersza z tintą
// bg-<typ>/10, więc test czyta faktyczne klasy z obu plików.
describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: plakietki priorytetu rekomendacji", (_name, selector) => {
  const tokens = readTokens(css, selector);
  const sets = [
    ["dzienne", DAILY_PRIORITY_BADGE_STYLES],
    ["tygodniowe", WEEKLY_PRIORITY_BADGE_STYLES],
  ] as const;

  it.each(sets.flatMap(([label, styles]) => Object.keys(styles).map((p) => [label, p, styles] as const)))(
    "%s: priorytet %s ma tekst na swoim tle ≥ 4,5:1, także po najechaniu",
    (_label, priority, styles) => {
      const classes = styles[priority] ?? "";
      expect(classes).not.toMatch(/(^|\s)(hover:)?bg-[\w-]+\/\d+/);
      const textMatch = /(?:^|\s)text-([\w-]+)(?=\s|$)/.exec(classes);
      expect(textMatch, `${priority}: brak koloru tekstu`).not.toBeNull();
      for (const hover of [false, true]) {
        const surface = badgeSurface(classes, hover);
        let background: string;
        if (surface) {
          const m = /var\(--([\w-]+)\)_(\d+)%,var\(--([\w-]+)\)/.exec(surface);
          background = mixHex(token(tokens, m![1]!), Number(m![2]) / 100, token(tokens, m![3]!));
        } else {
          const solid = new RegExp(`(^|\\s)${hover ? "hover:" : ""}bg-([\\w-]+)(?=\\s|$)`).exec(classes);
          expect(solid, `${priority}: brak ${hover ? "hover:" : ""}tła`).not.toBeNull();
          background = token(tokens, solid![2]!);
        }
        const ratio = contrastRatio(token(tokens, textMatch![1]!), background);
        expect(ratio, `${priority}${hover ? " hover" : ""}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
          WCAG_AA_TEXT,
        );
      }
    },
  );
});

// Plakietki statusu portalu klienta (STATUS_BADGE dla wizyt, TINT_BADGE dla listy oczekujących
// i opinii): tło nieprzezroczyste, także po najechaniu, więc nie zależy od karty pod spodem.
// Ramki ostrzeżeń w portalu i rezerwacji (bg-<token>/10 + tekst <token>) leżą na --card albo
// --background, więc pokrywa je test wysp powyżej; na podłożach z tintą nie są sprawdzane.
describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: plakietki statusu portalu klienta", (_name, selector) => {
  const tokens = readTokens(css, selector);
  const badges = [
    ...Object.entries(STATUS_BADGE).map(([k, v]) => [`wizyta ${k}`, v] as const),
    ...Object.entries(TINT_BADGE).map(([k, v]) => [`tinta ${k}`, v] as const),
  ];

  it.each(badges)("plakietka %s: tekst na swoim tle ≥ 4,5:1, także po najechaniu", (label, classes) => {
    expect(classes).not.toMatch(/(^|\s)(hover:)?bg-[\w-]+\/\d+/);
    const textToken = classes.includes("text-muted-foreground") ? "muted-foreground" : "foreground";
    for (const hover of [false, true]) {
      const surface = badgeSurface(classes, hover);
      let background: string;
      if (surface) {
        const m = /var\(--([\w-]+)\)_(\d+)%,var\(--([\w-]+)\)/.exec(surface);
        background = mixHex(token(tokens, m![1]!), Number(m![2]) / 100, token(tokens, m![3]!));
      } else {
        const solid = new RegExp(`(^|\\s)${hover ? "hover:" : ""}bg-([\\w-]+)(?=\\s|$)`).exec(classes);
        expect(solid, `${label}: brak ${hover ? "hover:" : ""}tła`).not.toBeNull();
        background = token(tokens, solid![2]!);
      }
      const ratio = contrastRatio(token(tokens, textToken), background);
      expect(ratio, `${label}${hover ? " hover" : ""}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    }
  });

  it("„Odrzuć” na liście oczekujących: --destructive na nieprzezroczystym hover (10% w --card) ≥ 4,5:1", () => {
    const page = fs.readFileSync(path.resolve(__dirname, "../../src/app/(client)/waiting-list/page.tsx"), "utf8");
    expect(page).toContain("hover:bg-[color:color-mix(in_srgb,var(--destructive)_10%,var(--card))]");
    expect(page).toContain("dark:hover:bg-[color:color-mix(in_srgb,var(--destructive)_10%,var(--card))]");
    const hoverBg = mixHex(token(tokens, "destructive"), 0.1, token(tokens, "card"));
    const ratio = contrastRatio(token(tokens, "destructive"), hoverBg);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

// Tła z tego PR leżące na innym podłożu niż --card/--background (dwie warstwy kryjące):
// karta błędu dashboard/error.tsx (ikona warning/10 na bg-destructive/5) i sekcja urodzin
// (success/10 na surowym pink-50 w jasnym i pink-950/20 w ciemnym). Inne podłoża nie są pokryte.
const PINK_50 = "#fdf2f8";
const PINK_950 = "#510424";

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: wyspy na podłożach z tintą", (name, selector) => {
  const tokens = readTokens(css, selector);

  it.each(["background", "card"])("karta błędu: --warning na warning/10 nad destructive/5 nad --%s ≥ 4,5:1", (surface) => {
    const cardBg = mixHex(token(tokens, "destructive"), 0.05, token(tokens, surface));
    const island = mixHex(token(tokens, "warning"), 0.1, cardBg);
    const ratio = contrastRatio(token(tokens, "warning"), island);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it("zakładka lojalności: --primary na primary/10 nad --card ≥ 4,5:1 (tylko /10, bez najazdu)", () => {
    const island = mixHex(token(tokens, "primary"), 0.1, token(tokens, "card"));
    const ratio = contrastRatio(token(tokens, "primary"), island);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it("sekcja urodzin: --success na success/10 nad różowym tłem ≥ 4,5:1", () => {
    const pinkBg = name === "jasny" ? PINK_50 : mixHex(PINK_950, 0.2, token(tokens, "background"));
    const island = mixHex(token(tokens, "success"), 0.1, pinkBg);
    const ratio = contrastRatio(token(tokens, "success"), island);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

// Partia 3 (panel: asystent AI, opinie, promocje, ustawienia, lista oczekujących): pełne plakietki
// bg-<token> text-<token>-foreground (hover powtarza tło) oraz wyspy bg-<token>/10 nad --card
// i --background z tekstem w kolorze tokenu albo --foreground. Podłoża z tintą nie są pokryte.
describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: tokeny znaczeniowe w panelu (partia 3)", (_name, selector) => {
  const tokens = readTokens(css, selector);
  const semantic = ["success", "warning", "info", "destructive"] as const;

  it.each(semantic)("pełna plakietka %s: --%s-foreground na --%s ≥ 4,5:1", (t) => {
    const ratio = contrastRatio(token(tokens, `${t}-foreground`), token(tokens, t));
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  const islands = semantic.flatMap((t) =>
    ["background", "card"].flatMap((s) =>
      ["foreground", t].map((fg) => [t, s, fg] as const),
    ),
  );
  it.each(islands)("wyspa %s/10 nad --%s: tekst --%s ≥ 4,5:1", (t, surface, fg) => {
    const island = mixHex(token(tokens, t), 0.1, token(tokens, surface));
    const ratio = contrastRatio(token(tokens, fg), island);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

// Najazd (hover) w partii 3: nadpisania muszą zastępować hover wariantu, inaczej tło wraca do primary/foreground.
describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: najazd w partii 3", (_name, selector) => {
  const tokens = readTokens(css, selector);
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");

  it("„Usuń odpowiedź” w opiniach: --destructive na nieprzezroczystym hover (10% w --card) ≥ 4,5:1", () => {
    const page = read("src/app/dashboard/reviews/page.tsx");
    expect(page).toContain("hover:bg-[color:color-mix(in_srgb,var(--destructive)_10%,var(--card))]");
    expect(page).toContain("dark:hover:bg-[color:color-mix(in_srgb,var(--destructive)_10%,var(--card))]");
    expect(page).toContain("hover:text-destructive\"");
    const hoverBg = mixHex(token(tokens, "destructive"), 0.1, token(tokens, "card"));
    const ratio = contrastRatio(token(tokens, "destructive"), hoverBg);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it.each(["destructive", "warning", "info"] as const)(
    "licznik %s w alertach: hover powtarza tło, a --%s-foreground na nim ≥ 4,5:1",
    (t) => {
      const src = read("src/app/dashboard/ai-assistant/business/_components/business-alerts.tsx");
      expect(src).toMatch(new RegExp(`bg-${t} text-${t}-foreground hover:bg-${t} `));
      const ratio = contrastRatio(token(tokens, `${t}-foreground`), token(tokens, t));
      expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    },
  );
});

// Komunikat okresu próbnego (baner panelu i ramka w subskrypcji): zwykły stan to tekst
// --accent-foreground na wyspie primary/15 (samo --accent zlewało się z tłem strony), ostatnie dni to wyspa warning/10 nad tłem strony
// albo kartą z nagłówkiem --warning i treścią --foreground. Test czyta klasy TRIAL_TONES.
describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: komunikat okresu próbnego", (_name, selector) => {
  const tokens = readTokens(css, selector);
  const textToken = (classes: string) => {
    const m = /(?:^|\s)text-([\w-]+)(?=\s|$)/.exec(classes);
    expect(m, `brak koloru tekstu w "${classes}"`).not.toBeNull();
    return m![1]!;
  };

  it.each(["background", "card"])("zwykły stan: nagłówek i treść na primary/15 nad --%s ≥ 4,5:1", (surface) => {
    expect(TRIAL_TONES.normal.surface).toMatch(/(^|\s)bg-primary\/15(\s|$)/);
    const island = mixHex(token(tokens, "primary"), 0.15, token(tokens, surface));
    for (const part of [TRIAL_TONES.normal.title, TRIAL_TONES.normal.body]) {
      const ratio = contrastRatio(token(tokens, textToken(part)), island);
      expect(ratio, `${part}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    }
  });

  it("zwykły stan: tło banera odcina się od tła strony (≥ 1,2:1)", () => {
    const island = mixHex(token(tokens, "primary"), 0.15, token(tokens, "background"));
    expect(contrastRatio(island, token(tokens, "background"))).toBeGreaterThanOrEqual(1.2);
  });

  it.each(["background", "card"])("ostatnie dni: nagłówek i treść na warning/10 nad --%s ≥ 4,5:1", (surface) => {
    expect(TRIAL_TONES.nearEnd.surface).toMatch(/(^|\s)bg-warning\/10(\s|$)/);
    const island = mixHex(token(tokens, "warning"), 0.1, token(tokens, surface));
    for (const part of [TRIAL_TONES.nearEnd.title, TRIAL_TONES.nearEnd.body]) {
      const ratio = contrastRatio(token(tokens, textToken(part)), island);
      expect(ratio, `${part}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    }
  });

  it("ikony typów w „Planie tygodnia AI” na --card ≥ 4,5:1", () => {
    for (const [type, classes] of Object.entries(WEEKLY_TYPE_COLORS)) {
      const ratio = contrastRatio(token(tokens, textToken(classes)), token(tokens, "card"));
      expect(ratio, `${type}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    }
  });
});

// Ramki pól formularza (PR-0.5, WCAG 1.4.11): granica kontrolki ma co najmniej 3:1
// względem podłoża, na którym leży pole (karta, tło strony, okno dialogowe).
// Ramka ma własny token --field; --input zostaje wypełnieniem (dark:bg-input/30),
// --border zostaje dekoracyjny (karty, separatory). Ścieżka wyłączonego
// przełącznika też stoi na --field (recenzja Mili, kreator K2).
const WCAG_AA_UI = 3;
const FIELD_SURFACES = ["background", "card", "popover", "muted", "secondary"] as const;

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: ramki pól formularza", (_name, selector) => {
  const tokens = readTokens(css, selector);

  it.each(FIELD_SURFACES)("--field na --%s ma co najmniej 3:1", (surface) => {
    const ratio = contrastRatio(token(tokens, "field"), token(tokens, surface));
    expect(ratio, `field ${token(tokens, "field")} na ${surface}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
      WCAG_AA_UI,
    );
  });

  it("--field jest osobnym tokenem: --border i --input zostają bez zmian", () => {
    expect(token(tokens, "field")).not.toBe(token(tokens, "input"));
    expect(token(tokens, "field")).not.toBe(token(tokens, "border"));
    const expected =
      selector === ":root"
        ? { border: "#E6DCD0", input: "#D9CBBB" }
        : { border: "#3D3343", input: "#4A3F50" };
    expect(token(tokens, "border").toUpperCase()).toBe(expected.border);
    expect(token(tokens, "input").toUpperCase()).toBe(expected.input);
  });
});

describe.each([
  ["jasny", ":root" as const],
  ["ciemny", ".dark" as const],
])("motyw %s: wyłączony przełącznik (WCAG 1.4.11)", (_name, selector) => {
  const tokens = readTokens(css, selector);

  it.each(["background", "card", "popover"])("ścieżka --field na --%s ma co najmniej 3:1", (surface) => {
    const ratio = contrastRatio(token(tokens, "field"), token(tokens, surface));
    expect(ratio, `ścieżka na ${surface}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_UI);
  });

  it("gałka (--background) na ścieżce --field ma co najmniej 3:1", () => {
    const ratio = contrastRatio(token(tokens, "background"), token(tokens, "field"));
    expect(ratio, `gałka na ścieżce: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_UI);
  });

  it("włączony: gałka (--background) na --primary ma co najmniej 3:1", () => {
    const ratio = contrastRatio(token(tokens, "background"), token(tokens, "primary"));
    expect(ratio, `gałka na primary: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(WCAG_AA_UI);
  });
});

describe("przełącznik: komponent używa --field", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../src/components/ui/switch.tsx"), "utf8");

  it("wyłączony ma bg-field, nie bg-input; gałka bg-background", () => {
    expect(src).toMatch(/"bg-field"/);
    expect(src).not.toMatch(/(^|[\s"'])bg-input(?=[\s"'])/);
    expect(src).toMatch(/(^|[\s"'])bg-background(?=[\s"'])/);
  });
});

describe("ramki pól formularza: komponenty używają --field", () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");

  it("@theme inline wystawia kolor field", () => {
    expect(css).toMatch(/--color-field:\s*var\(--field\)/);
  });

  it.each(["input", "select", "textarea"])("components/ui/%s.tsx ma ramkę border-field, nie border-input", (name) => {
    const src = read(`src/components/ui/${name}.tsx`);
    expect(src).toMatch(/(^|[\s"'])border-field(?=[\s"'])/);
    expect(src).not.toMatch(/(^|[\s"'])border-input(?=[\s"'])/);
  });
});

describe("ramki pól formularza: brak border-input w src", () => {
  const srcRoot = path.resolve(__dirname, "../../src");
  // Przyciski (wariant outline) i aktywna zakładka używają --input jako wypełnienia/ramki
  // z tekstem, nie jako ramki pola formularza.
  const ALLOWED = new Set(["components/ui/button.tsx", "components/ui/tabs.tsx"]);
  const BORDER_INPUT_RE = /(^|[\s"'`:])border-input(?=[\s"'`/])/;

  it("żaden plik w src nie używa klasy border-input poza button.tsx i tabs.tsx", () => {
    const offenders: string[] = [];
    for (const entry of fs.readdirSync(srcRoot, { recursive: true })) {
      const rel = String(entry).split(path.sep).join("/");
      if (!/\.(tsx|ts|jsx|js)$/.test(rel) || ALLOWED.has(rel)) continue;
      if (BORDER_INPUT_RE.test(fs.readFileSync(path.join(srcRoot, rel), "utf8"))) offenders.push(rel);
    }
    expect(offenders, "użyj border-field dla ramki pola formularza").toEqual([]);
  });

  it("wyjątki nadal istnieją (strażnik nie chroni nieistniejących plików)", () => {
    for (const rel of ALLOWED) expect(fs.existsSync(path.join(srcRoot, rel))).toBe(true);
  });
});

describe("tokeny wariantów z makiet 3.1", () => {
  it("jasny motyw ma terakotę #A9492A z białym tekstem", () => {
    const light = readTokens(css, ":root");
    expect(token(light, "primary").toUpperCase()).toBe("#A9492A");
    expect(token(light, "primary-foreground").toUpperCase()).toBe("#FFFFFF");
    expect(token(light, "background").toUpperCase()).toBe("#F8F4EE");
  });

  it("ciemny motyw ma tło i akcent „Wieczoru”", () => {
    const dark = readTokens(css, ".dark");
    expect(token(dark, "background").toUpperCase()).toBe("#17131A");
    expect(token(dark, "primary").toUpperCase()).toBe("#F0B7A0");
    expect(token(dark, "primary-foreground").toUpperCase()).toBe("#2A1810");
  });

  it("ciemny blok z cieniami nie nadpisuje kolorów (bloki .dark się łączą)", () => {
    const dark = readTokens(css, ".dark");
    expect(dark["shadow-warm-md"]).toBeDefined();
    expect(token(dark, "foreground").toUpperCase()).toBe("#F5EFF3");
  });
});
