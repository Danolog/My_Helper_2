// @vitest-environment node
/**
 * Panel zużycia AI (/dashboard/ai-usage): etykiety dostawców.
 * `vertex` — bieżący dostawca tekstu; `openrouter` zostaje wyłącznie dla
 * wierszy historycznych i jest opisany jako archiwum.
 *
 * Mapa jest stałą modułu strony (page.tsx nie może eksportować dodatkowych
 * nazw), więc test czyta źródło zamiast renderować całą stronę.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PAGE = readFileSync(join(process.cwd(), "src/app/dashboard/ai-usage/page.tsx"), "utf8");

function providerLabels(): Record<string, string> {
  const block = PAGE.match(/const PROVIDER_LABELS: Record<string, string> = \{([\s\S]*?)\n\};/);
  if (!block) throw new Error("PROVIDER_LABELS nie znaleziona w page.tsx");
  const labels: Record<string, string> = {};
  for (const m of block[1]!.matchAll(/^\s*(\w+):\s*"([^"]*)"/gm)) labels[m[1]!] = m[2]!;
  return labels;
}

describe("ai-usage: etykiety dostawców", () => {
  const labels = providerLabels();

  it("vertex => Google Vertex AI (Gemini)", () => {
    expect(labels.vertex).toBe("Google Vertex AI (Gemini)");
  });

  it("openrouter zostaje dla historii jako archiwum", () => {
    expect(labels.openrouter).toBe("OpenRouter (archiwum)");
  });

  it("kontrola: parser widzi pozostałe etykiety", () => {
    expect(Object.keys(labels).sort()).toEqual(["google_imagen", "google_veo", "openrouter", "sharp", "vertex"]);
  });
});
