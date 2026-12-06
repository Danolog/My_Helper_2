/**
 * Teksty o AI i planach zgodne z cennikiem: Basic (49 zł netto) ma tanie
 * funkcje AI z limitem wywołań, Pro (79 zł netto) — pełne AI.
 *
 * - Jeden tekst o braku dostępu do AI: odpowiedź 403 bramki tras i komunikaty
 *   w interfejsie biorą go z `@/lib/ai/access-message`.
 * - Plan Pro pojawia się w tekstach tylko wtedy, gdy jest w sprzedaży
 *   (`isPlanOnSale("pro")`), a przycisk zakupu tylko przy otwartym zakupie
 *   (`isPlanPurchaseOpen()`). Te warunki pilnują testy renderu
 *   (ProPlanGate.test.tsx, PlanActionsOnSale.test.tsx); ten plik pilnuje
 *   tekstów w źródłach.
 * - Na stronie subskrypcji AI łączy się z planem Pro tylko w zdaniach z jawnej
 *   listy (`AI_PRO_ALLOWED_TEXTS`). Sprawdzamy całe napisy i linie, nie zdania
 *   po kropkach, więc rozbicie zdania interpunkcją nie omija strażnika.
 *
 * Mutacje kontrolne: „W planie Pro masz wszystkie funkcje AI.” w `_types.ts`
 * → czerwone; „w planie Pro” (dowolna wielkość liter) w
 * complete-appointment-dialog.tsx → czerwone.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgradeDialogIntroText } from "@/app/dashboard/subscription/_types";
import { AI_ACCESS_REQUIRED_MESSAGE, aiDenialMessage } from "@/lib/ai/access-message";
import { AI_ACCESS_REQUIRED_MESSAGE as GATE_MESSAGE } from "@/lib/ai/gate";
import { PLAN_FEATURES, PLAN_SUMMARY } from "@/lib/plan-features";
import { AI_TOPIC } from "../helpers/ai-topic";

const PRO_PLAN_GATE = "src/components/subscription/pro-plan-gate.tsx";

const CLIENT_FILES = [
  PRO_PLAN_GATE,
  "src/components/appointments/complete-appointment-dialog.tsx",
  "src/components/appointments/detail/appointment-notes.tsx",
  "src/app/dashboard/services/[id]/_hooks/use-edit-service.ts",
];

// Rekomendacje AI widzi każdy salon z dostępem do AI, nie tylko plan Pro.
const RECOMMENDATION_FILES = [
  "src/components/dashboard/daily-recommendations.tsx",
  "src/components/dashboard/weekly-recommendations.tsx",
];

// Aktywne strony AI: bramka liczy dostęp z aiAvailable, nie z planu.
const AI_PAGE_FILES = [
  "src/app/dashboard/ai-assistant/business/page.tsx",
  "src/app/dashboard/ai-assistant/trends/page.tsx",
  "src/app/dashboard/ai-usage/page.tsx",
];

// Strona subskrypcji: nazwy planów (Pro, Basic) są tu legalne, więc strażnik
// nie zakazuje „planu Pro”, tylko tekstów łączących AI z planem Pro spoza listy.
const SUBSCRIPTION_FILES = [
  "src/app/dashboard/subscription/_components/plan-actions.tsx",
  "src/app/dashboard/subscription/_components/current-plan-card.tsx",
  "src/app/dashboard/subscription/_components/activation-toast.tsx",
  "src/app/dashboard/subscription/_types.ts",
];

/**
 * Jedyne dozwolone teksty łączące AI z planem Pro: wstęp okna zmiany planu
 * dla salonu z tanim (`cheap`) i pełnym (`full`) AI. Nowy tekst AI+Pro
 * wymaga wpisu tutaj (regułę treści zatwierdza recenzja ryzyka).
 */
const AI_PRO_ALLOWED_TEXTS = [
  "Przejdź na plan Pro. Masz w nim wszystkie funkcje AI, nie tylko te z planu Basic.",
  "Przejdź na plan Pro. Funkcje AI masz w cenie planu.",
];

/**
 * Wyjątek od zakazu „planu Pro” w plikach AI klienta: bramka stron AI pokazuje
 * oznaczenie tylko pod `isPlanOnSale("pro")`, a przycisk tylko pod
 * `isPlanPurchaseOpen()`. Warunki sprawdza render w ProPlanGate.test.tsx
 * („brak słowa Pro” przy Pro poza sprzedażą). Tu: tylko te dwa teksty.
 */
const PLAN_PRO_EXCEPTIONS: Record<string, string[]> = {
  [PRO_PLAN_GATE]: ['"Dostępne w planie Pro"', ">Zobacz plan Pro<"],
};

/**
 * Listy funkcji i opisy planów (`src/lib/plan-features.ts`) pokazują cennik,
 * rejestracja i panel subskrypcji. Każdy ich tekst o AI (`AI_TOPIC`: także
 * bez słowa „AI”, np. rekomendacje, podsumowanie wizyty, czat) — także wiersze
 * planu Pro, które z natury łączą AI z Pro — jest na tej liście. Nowy albo
 * zmieniony tekst o AI w tym pliku wymaga wpisu tutaj i recenzji ryzyka
 * (CRCO) w PR, który go dodaje; opis PR ma wtedy zdanie „nowy tekst AI+Pro
 * na liście dozwolonych”.
 */
const PLAN_FEATURES_FILE = "src/lib/plan-features.ts";
const PLAN_AI_TEXTS_REVIEWED = [
  "AI: wyszukiwanie, opisy usług, podpisy zdjęć — do 100 wywołań/mies.",
  "Czat z asystentem AI o danych salonu",
  "Analiza trendów i rekomendacje AI",
  "Podsumowanie wizyty przez AI (opcja salonu, domyślnie wyłączona)",
  "Miesięczny limit użycia AI, odnawiany 1. dnia miesiąca",
  "Wszystko z planu Basic oraz pozostałe funkcje AI: asystent, analiza trendów, rekomendacje i podsumowanie wizyty, z miesięcznym limitem użycia.",
];

/**
 * Rejestracja właściciela. Kart planów nie ma ani tu, ani w oknie zakładania
 * salonu (kreator 4.0): plan okresu próbnego ustawia serwer. Z krokiem wyboru
 * planu wypadła jego plakietka „Z asystentem AI”, więc lista zatwierdzonych
 * tekstów o AI (`AI_TOPIC`) jest pusta (recenzja CRCO #638, pkt 3b). Nowy
 * tekst o AI w rejestracji wymaga wpisu tutaj i recenzji ryzyka w PR, który
 * go dodaje.
 */
const PLAN_CARD_FILES = [
  "src/app/(auth)/register/page.tsx",
  "src/components/auth/registration-flow.tsx",
  "src/components/auth/_components/StepAccountDetails.tsx",
  "src/components/auth/_components/StepConfirmation.tsx",
];
const PLAN_CARD_AI_TEXTS_REVIEWED: string[] = [];

/**
 * Karty planów na stronach publicznych (cennik `/pricing` i sekcja cennika
 * strony głównej, dawniej `/dla-salonow`). Nie mają żadnego własnego tekstu
 * o AI: pełne listy funkcji (z wierszami AI zatwierdzonymi w plan-features.ts)
 * biorą z `featuresFor()`, a zastrzeżenie przy
 * zamkniętym `AI_IN_PLAN` ze stałej `AI_DISABLED_MESSAGE`. Lista dozwolonych
 * jest pusta celowo — wpis tu wymaga recenzji ryzyka (CRCO) w PR, który go dodaje.
 */
const PUBLIC_PLAN_CARD_FILES = [
  "src/app/(site)/pricing/_components/PricingPlans.tsx",
  "src/app/(site)/pricing/page.tsx",
  "src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx",
  // Zdanie o okresie próbnym i dopisek kart innych planów (cennik, strona główna, rejestracja).
  "src/lib/trial-offer.ts",
];
const PUBLIC_PLAN_CARD_AI_TEXTS_REVIEWED: string[] = [];

/**
 * Atrybuty JSX, których wartość nie jest widocznym tekstem (identyfikatory,
 * klasy, adresy, warianty komponentów). Literał tuż po nich strażnik kart
 * pomija. Zmienna o tej samej nazwie (`const name = "…"`) to nie atrybut:
 * deklaracja `const`/`let`/`var` przed nazwą wyłącza pominięcie (Leo L3, #639).
 */
const NON_TEXT_ATTRIBUTE =
  /(?<!\b(?:const|let|var)\s+)\b(?:data-[\w-]+|className|href|key|variant|size|type|id|htmlFor|role|name|src)\s*=\s*\{?\s*$/;
/** Literał porównywany (`slug === "pro"`, `"pro" !== slug`) to wartość w kodzie, nie tekst. */
const COMPARISON_BEFORE = /[!=]==?\s*$/;
const COMPARISON_AFTER = /^\s*[!=]==?/;
/** Ile znaków przed i po literale wystarcza, żeby rozpoznać atrybut albo porównanie. */
const LITERAL_CONTEXT_BEFORE = 40;
const LITERAL_CONTEXT_AFTER = 10;

/**
 * Widoczne teksty pliku, bez komentarzy i importów, przycięte:
 * - literały napisów, także jednowyrazowe (`{"Asystent"}`), poza wartościami
 *   atrybutów nietekstowych (`NON_TEXT_ATTRIBUTE`) i porównaniami;
 * - tekst JSX: odcinki między granicami `>` albo `}` a `<` albo `{`, więc
 *   tekst ze wstawką (`Plan {name} z asystentem AI`) daje części przed i po
 *   wstawce.
 */
function uiTexts(text: string): string[] {
  const code = stripComments(text).replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "");
  const literals = [...code.matchAll(/"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)]
    .filter((match) => {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      const before = code.slice(Math.max(0, start - LITERAL_CONTEXT_BEFORE), start);
      const after = code.slice(end, end + LITERAL_CONTEXT_AFTER);
      return !NON_TEXT_ATTRIBUTE.test(before) && !COMPARISON_BEFORE.test(before) && !COMPARISON_AFTER.test(after);
    })
    .map((match) => match[0].slice(1, -1));
  // Bez „=” i „;”: odcinek z kodem (np. „=> x;” przed kolejnym znacznikiem)
  // to nie tekst JSX. Granica zamykająca w lookahead, żeby „{” wstawki mogło
  // otworzyć następny odcinek po jej „}”.
  const jsxText = [...code.matchAll(/[>}]([^<>{}=;]+)(?=[<{])/g)].map((match) => match[1] ?? "");
  return [...literals, ...jsxText].map((fragment) => fragment.trim()).filter(Boolean);
}

/** „plan Pro”, „planie Pro”, „planu Pro” — bez względu na wielkość liter. */
const PLAN_PRO = /plan(ie|u)? pro\b/i;
/** Widoczny tekst JSX „Pro” między znacznikami, np. <Badge>…Pro</Badge>. */
const JSX_PRO_TEXT = />\s*Pro\s*</i;

const SOURCE_EXTENSION = /\.(ts|tsx)$/;

function source(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8");
}

/** Ścieżki (względem katalogu repo) wszystkich plików .ts/.tsx w katalogu. */
function listSourceFiles(dir: string): string[] {
  return readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
    .filter((entry) => SOURCE_EXTENSION.test(entry))
    .map((entry) => join(dir, entry));
}

/** Kod bez komentarzy (blokowych, JSX i liniowych; `://` w adresach zostaje). */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Wycina z tekstu każde wystąpienie podanych napisów. */
function without(text: string, fragments: readonly string[]): string {
  return fragments.reduce((rest, fragment) => rest.split(fragment).join(""), text);
}

/**
 * Teksty AI+Pro spoza listy: całe literały napisów i całe linie kodu (tekst
 * JSX) bez komentarzy, w których są jednocześnie „AI” i „Pro”.
 */
function aiProTexts(text: string, allowed: readonly string[]): string[] {
  const code = stripComments(without(text, allowed));
  const literals = code.match(/"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  return [...literals, ...code.split(/\r?\n/)].filter(
    (fragment) => /\bAI\b/.test(fragment) && /\bpro\b/i.test(fragment),
  );
}

/** Źródło pliku AI klienta bez jego jawnych wyjątków (dla wyjątku także bez komentarzy). */
function clientSource(file: string): string {
  const exceptions = PLAN_PRO_EXCEPTIONS[file];
  const text = source(file);
  return exceptions ? without(stripComments(text), exceptions) : text;
}

describe("AI_ACCESS_REQUIRED_MESSAGE", () => {
  it("ma uzgodniony, neutralny tekst", () => {
    expect(AI_ACCESS_REQUIRED_MESSAGE).toBe(
      "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.",
    );
  });

  it("bramka tras zwraca ten sam tekst (jedno źródło)", () => {
    expect(GATE_MESSAGE).toBe(AI_ACCESS_REQUIRED_MESSAGE);
  });

  it.each(CLIENT_FILES)("%s: importuje stałą", (file) => {
    const text = source(file);
    expect(text).toContain('from "@/lib/ai/access-message"');
    expect(text).toContain("AI_ACCESS_REQUIRED_MESSAGE");
  });

  it.each([...CLIENT_FILES, ...RECOMMENDATION_FILES, ...AI_PAGE_FILES])(
    "%s: nie mówi o planie Pro i nie pokazuje tekstu „Pro” (poza jawnym wyjątkiem)",
    (file) => {
      const text = clientSource(file);
      expect(text).not.toMatch(PLAN_PRO);
      expect(text).not.toMatch(JSX_PRO_TEXT);
    },
  );

  it.each(Object.entries(PLAN_PRO_EXCEPTIONS))(
    "%s: każdy wyjątek „planu Pro” nadal jest w pliku (lista nie jest martwa)",
    (file, exceptions) => {
      const code = stripComments(source(file));
      for (const exception of exceptions) expect(code).toContain(exception);
    },
  );

  it.each(AI_PAGE_FILES)("%s: komentarze nie wiążą bramki z planem Pro", (file) => {
    expect(source(file)).not.toMatch(/Pro plan/);
  });

  it.each(SUBSCRIPTION_FILES)(
    "%s: AI łączy się z planem Pro tylko w tekstach z jawnej listy",
    (file) => {
      const text = source(file);
      expect(aiProTexts(text, AI_PRO_ALLOWED_TEXTS)).toEqual([]);
      expect(text).not.toMatch(/odblokuj[^.]*\bAI\b/i);
      expect(text).not.toMatch(/Funkcje Pro/);
    },
  );

  it("plan-features.ts: teksty list funkcji i opisów planów o AI są dokładnie na liście zatwierdzonej", () => {
    const planTexts = [...PLAN_FEATURES.basic, ...PLAN_FEATURES.pro, ...Object.values(PLAN_SUMMARY)];
    const aiTexts = planTexts.filter((text) => AI_TOPIC.test(text));
    expect([...aiTexts].sort()).toEqual([...PLAN_AI_TEXTS_REVIEWED].sort());
  });

  it("plan-features.ts: w źródle nie ma tekstu o AI spoza listy zatwierdzonej", () => {
    const code = stripComments(without(source(PLAN_FEATURES_FILE), PLAN_AI_TEXTS_REVIEWED));
    const literals = code.match(/"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
    expect(literals.filter((literal) => AI_TOPIC.test(literal))).toEqual([]);
  });

  it.each(PLAN_CARD_FILES)("%s: widoczne teksty o AI tylko z listy zatwierdzonej", (file) => {
    const aiTexts = uiTexts(source(file)).filter((text) => AI_TOPIC.test(text));
    expect(aiTexts.filter((text) => !PLAN_CARD_AI_TEXTS_REVIEWED.includes(text))).toEqual([]);
  });

  it.each(PUBLIC_PLAN_CARD_FILES)("%s: strona publiczna nie ma własnych tekstów o AI", (file) => {
    const aiTexts = uiTexts(source(file)).filter((text) => AI_TOPIC.test(text));
    expect(aiTexts.filter((text) => !PUBLIC_PLAN_CARD_AI_TEXTS_REVIEWED.includes(text))).toEqual([]);
  });

  it("lista tekstów kart nie jest martwa: każdy wpis stoi w którymś pliku kart", () => {
    const all = PLAN_CARD_FILES.flatMap((file) => uiTexts(source(file)));
    for (const text of PLAN_CARD_AI_TEXTS_REVIEWED) expect(all).toContain(text);
  });

  it("strażnik kart widzi tekst JSX (także ze wstawką) i literał (także jednowyrazowy), pomija komentarz, import i data-testid", () => {
    const sample = [
      'import { X } from "@/lib/ai/plan-ai-limits";',
      "// Pełne AI w planie",
      '<Badge>\n  Nowy czat AI\n</Badge>',
      'const t = "Rekomendacje dla salonu";',
      '<p data-testid="plan-ai-disabled-note">x</p>',
      "<p>Plan {name} z asystentem AI</p>",
      '<Badge>{"Asystent"}</Badge>',
      'const name = "Plan z asystentem AI";',
      'let type = "Czat AI";',
      '<input name="ai-search" type="search" />',
    ].join("\n");
    const texts = uiTexts(sample);
    expect(texts.filter((text) => AI_TOPIC.test(text)).sort()).toEqual(
      ["Asystent", "Czat AI", "Nowy czat AI", "Plan z asystentem AI", "Rekomendacje dla salonu", "z asystentem AI"].sort(),
    );
    expect(texts).toContain("Plan");
    expect(texts).not.toContain("plan-ai-disabled-note");
    expect(texts).not.toContain("ai-search");
  });

  it.each([
    "Rekomendacje dla salonu",
    "Podsumowanie wizyty",
    "Analiza trendów",
    "Czat o danych salonu",
    "Inteligentne wyszukiwanie klientów",
    "Opisy usług jednym kliknięciem",
    "Podpisy zdjęć do galerii",
  ])("wzorzec tematu AI rozpoznaje tekst o funkcji AI bez słowa „AI”: „%s”", (text) => {
    expect(text).toMatch(AI_TOPIC);
  });

  it.each(["Kalendarz i grafiki pracowników", "Raporty podstawowe", "Galeria zdjęć salonu"])(
    "wzorzec tematu AI nie łapie funkcji bez AI: „%s”",
    (text) => {
      expect(text).not.toMatch(AI_TOPIC);
    },
  );

  it("lista dozwolonych to dokładnie wstęp okna dla cheap i full", () => {
    expect(AI_PRO_ALLOWED_TEXTS).toEqual([
      upgradeDialogIntroText("cheap"),
      upgradeDialogIntroText("full"),
    ]);
  });

  it("strażnik AI+Pro łapie teksty spoza listy bez względu na interpunkcję", () => {
    expect(aiProTexts('const t = "W planie Pro masz wszystkie funkcje AI.";', [])).not.toEqual([]);
    expect(
      aiProTexts('const t = "Przejdź na plan Pro. Masz w nim funkcje AI.";', AI_PRO_ALLOWED_TEXTS),
    ).not.toEqual([]);
    expect(aiProTexts("<p>Przejdź na plan PRO i odblokuj funkcje AI</p>", [])).not.toEqual([]);
    for (const allowed of AI_PRO_ALLOWED_TEXTS) {
      expect(aiProTexts(`return "${allowed}";`, AI_PRO_ALLOWED_TEXTS)).toEqual([]);
    }
    // Komentarz nie jest tekstem UI.
    expect(aiProTexts("// Pro ma pełne AI\nconst x = 1;", [])).toEqual([]);
  });

  it("zakaz „planu Pro” nie zależy od wielkości liter", () => {
    expect("Dostępne w Planie Pro").toMatch(PLAN_PRO);
    expect("dostępne w planie pro").toMatch(PLAN_PRO);
    expect("Basic albo produkt").not.toMatch(PLAN_PRO);
  });

  it("nic w src nie liczy dostępu z katalogu planów (planIncludesAI)", () => {
    const offenders = listSourceFiles("src").filter((file) =>
      source(file).includes("planIncludesAI"),
    );
    expect(offenders).toEqual([]);
  });
});

describe("aiDenialMessage — tekst odmowy z ciała odpowiedzi", () => {
  const FALLBACK = "Ogólny komunikat";

  it("niepusty napis w error → ten napis", () => {
    expect(aiDenialMessage({ error: "Tekst serwera" }, FALLBACK)).toBe("Tekst serwera");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["napis zamiast obiektu", "error"],
    ["liczba", 403],
    ["brak pola", { code: "AI_DISABLED" }],
    ["error null", { error: null }],
    ["error obiekt", { error: { message: "x" } }],
    ["error liczba", { error: 1 }],
    ["error pusty", { error: "" }],
    ["error same spacje", { error: "   " }],
  ])("%s → fallback", (_label, body) => {
    expect(aiDenialMessage(body, FALLBACK)).toBe(FALLBACK);
  });
});
