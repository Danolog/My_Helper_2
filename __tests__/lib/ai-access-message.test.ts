/**
 * Jeden tekst o braku dostępu do AI: odpowiedź 403 bramki tras i komunikaty
 * w interfejsie biorą go z `@/lib/ai/access-message`. Aktywne miejsca AI
 * w kliencie nie mówią już o planie Pro.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AI_ACCESS_REQUIRED_MESSAGE } from "@/lib/ai/access-message";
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

  it.each([...CLIENT_FILES, ...RECOMMENDATION_FILES])(
    "%s: nie pokazuje plakietki ani tekstu „Pro”",
    (file) => {
      const text = source(file);
      expect(text).not.toMatch(/Plan(ie|u)? Pro/);
      // Widoczny tekst JSX „Pro” między znacznikami, np. <Badge>…Pro</Badge>.
      expect(text).not.toMatch(/>\s*Pro\s*</);
    },
  );

  it("nic w src nie liczy dostępu z katalogu planów (planIncludesAI)", () => {
    const offenders = listSourceFiles("src").filter((file) =>
      source(file).includes("planIncludesAI"),
    );
    expect(offenders).toEqual([]);
  });
});
