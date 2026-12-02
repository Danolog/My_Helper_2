/**
 * Jeden tekst o braku dostępu do AI: odpowiedź 403 bramki tras i komunikaty
 * w interfejsie biorą go z `@/lib/ai/access-message`. Aktywne miejsca AI
 * w kliencie nie mówią już o planie Pro.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AI_ACCESS_REQUIRED_MESSAGE, aiDenialMessage } from "@/lib/ai/access-message";
import { AI_ACCESS_REQUIRED_MESSAGE as GATE_MESSAGE } from "@/lib/ai/gate";

const CLIENT_FILES = [
  "src/components/subscription/pro-plan-gate.tsx",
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
// nie zakazuje „planu Pro”, tylko zdań łączących AI z planem Pro.
const SUBSCRIPTION_FILES = [
  "src/app/dashboard/subscription/_components/plan-actions.tsx",
  "src/app/dashboard/subscription/_components/current-plan-card.tsx",
  "src/app/dashboard/subscription/_components/activation-toast.tsx",
  "src/app/dashboard/subscription/_types.ts",
];

/** Zdania (podział na kropkach i końcach linii), w których są jednocześnie „AI” i „Pro”. */
function sentencesWithAIAndPro(text: string): string[] {
  return text
    .split(/[.\r\n]/)
    .filter((sentence) => /\bAI\b/.test(sentence) && /\bPro\b/.test(sentence));
}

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

describe("AI_ACCESS_REQUIRED_MESSAGE", () => {
  it("ma uzgodniony, neutralny tekst", () => {
    expect(AI_ACCESS_REQUIRED_MESSAGE).toBe(
      "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.",
    );
  });

  it("bramka tras zwraca ten sam tekst (jedno źródło)", () => {
    expect(GATE_MESSAGE).toBe(AI_ACCESS_REQUIRED_MESSAGE);
  });

  it.each(CLIENT_FILES)("%s: importuje stałą i nie mówi o planie Pro", (file) => {
    const text = source(file);
    expect(text).toContain('from "@/lib/ai/access-message"');
    expect(text).toContain("AI_ACCESS_REQUIRED_MESSAGE");
    expect(text).not.toMatch(/Plan(ie|u)? Pro/);
  });

  it.each([...CLIENT_FILES, ...RECOMMENDATION_FILES, ...AI_PAGE_FILES])(
    "%s: nie pokazuje plakietki ani tekstu „Pro”",
    (file) => {
      const text = source(file);
      expect(text).not.toMatch(/Plan(ie|u)? Pro/);
      // Widoczny tekst JSX „Pro” między znacznikami, np. <Badge>…Pro</Badge>.
      expect(text).not.toMatch(/>\s*Pro\s*</);
    },
  );

  it.each(AI_PAGE_FILES)("%s: komentarze nie wiążą bramki z planem Pro", (file) => {
    expect(source(file)).not.toMatch(/Pro plan/);
  });

  it.each(SUBSCRIPTION_FILES)(
    "%s: żadne zdanie nie łączy AI z planem Pro",
    (file) => {
      const text = source(file);
      expect(sentencesWithAIAndPro(text)).toEqual([]);
      expect(text).not.toMatch(/odblokuj[^.]*\bAI\b/i);
      expect(text).not.toMatch(/Funkcje Pro/);
    },
  );

  it("strażnik zdań łapie dawny opis zmiany planu", () => {
    expect(
      sentencesWithAIAndPro("Przejdź na plan Pro i odblokuj funkcje AI: asystenta."),
    ).toHaveLength(1);
    expect(
      sentencesWithAIAndPro("Przejdź na plan Pro. Funkcje AI masz w cenie planu."),
    ).toEqual([]);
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
