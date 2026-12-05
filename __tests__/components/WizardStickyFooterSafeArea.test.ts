/**
 * Przyklejone stopki kreatora (ekrany 1–4): dolny odstęp z makiety (18 px)
 * i nie mniej niż pasek gestów iPhone'a (`env(safe-area-inset-bottom)`,
 * recenzja Mili PR #714, uwaga 1). Bez `viewport-fit=cover` `env()` daje 0,
 * więc dziś działa 18 px; po włączeniu `cover` odstęp sam urośnie.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SAFE_AREA_PADDING = "pb-[max(1.125rem,env(safe-area-inset-bottom))]";

const SCREENS = [
  "src/components/onboarding/salon-setup-screen.tsx",
  "src/components/onboarding/wizard-hours-screen.tsx",
  "src/components/onboarding/wizard-services-screen.tsx",
  "src/components/onboarding/wizard-ready-screen.tsx",
];

function stickyFooterClasses(file: string): string[] {
  const source = readFileSync(path.join(process.cwd(), file), "utf8");
  return source
    .split("\n")
    .filter((line) => line.includes("sticky bottom-0"))
    .map((line) => line.trim());
}

describe("stopki kreatora a pasek gestów", () => {
  it.each(SCREENS)("%s: stopka z odstępem max(18 px, safe area), bez py-3", (file) => {
    const lines = stickyFooterClasses(file);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(SAFE_AREA_PADDING);
    expect(lines[0]).toContain("pt-3");
    expect(lines[0]).not.toContain("py-3");
  });
});
