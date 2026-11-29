// @vitest-environment node
/**
 * Panel zużycia AI (/dashboard/ai-usage): etykiety dostawców.
 * Bieżący dostawca tekstu (`CHAT_PROVIDER_ID`) ma etykietę Vertex AI;
 * `openrouter` zostaje wyłącznie dla wierszy historycznych i jest opisany
 * jako archiwum.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { PROVIDER_LABELS } from "@/lib/ai/provider-labels";

describe("ai-usage: etykiety dostawców", () => {
  it("bieżący dostawca czatu => Google Vertex AI (Gemini)", () => {
    expect(CHAT_PROVIDER_ID).toBe("vertex");
    expect(PROVIDER_LABELS[CHAT_PROVIDER_ID]).toBe("Google Vertex AI (Gemini)");
  });

  it("openrouter zostaje dla historii jako archiwum", () => {
    expect(PROVIDER_LABELS.openrouter).toBe("OpenRouter (archiwum)");
  });

  it("komplet etykiet", () => {
    expect(Object.keys(PROVIDER_LABELS).sort()).toEqual([
      "google_imagen",
      "google_veo",
      "openrouter",
      "sharp",
      "vertex",
    ]);
  });

  it("nieznany dostawca nie ma etykiety (strona pokazuje surowy identyfikator)", () => {
    expect(PROVIDER_LABELS.unknown_provider).toBeUndefined();
  });

  it("strona bierze mapę z modułu, bez własnej kopii", () => {
    const page = readFileSync(join(process.cwd(), "src/app/dashboard/ai-usage/page.tsx"), "utf8");
    expect(page).toContain('from "@/lib/ai/provider-labels"');
    expect(page).not.toMatch(/const PROVIDER_LABELS\b/);
  });
});
