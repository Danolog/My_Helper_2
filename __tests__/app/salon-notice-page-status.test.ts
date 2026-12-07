// @vitest-environment node
/**
 * Status HTTP strony `/salons/<id>/klauzula`: odmowa ma być prawdziwym 404, nie 200 z treścią
 * strony nie znaleziono.
 *
 * Next.js ustala status przy pierwszym wysłanym fragmencie odpowiedzi. Gdy nad stroną stoi
 * `loading.tsx` albo `<Suspense>`, strona asynchroniczna (odczyt salonu z bazy) zawiesza się,
 * Next wysyła szkielet z kodem 200 i późniejsze `notFound()` dokłada tylko noindex
 * (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/loading.md,
 * „Status codes”; 02-guides/streaming.md, „The HTTP contract”). Tak padł E2E
 * tests/client-portal/salon-notice-page.spec.ts („salon bez akceptacji → 404”) przez
 * `src/app/(client)/salons/loading.tsx`.
 *
 * Test skanuje każdy katalog na ścieżce od `src/app` do strony: zero plików loading, zero
 * Suspense w layoutach i template, zero Suspense w samej stronie.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SEGMENTS = ["src", "app", "(client)", "salons", "[id]", "klauzula"];
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"];

function segmentDirs(): string[] {
  const dirs: string[] = [];
  for (let i = 2; i <= SEGMENTS.length; i++) {
    dirs.push(path.join(ROOT, ...SEGMENTS.slice(0, i)));
  }
  return dirs;
}

function existing(dir: string, base: string): string[] {
  return EXTENSIONS.map((ext) => path.join(dir, base + ext)).filter((file) => fs.existsSync(file));
}

function rel(file: string): string {
  return path.relative(ROOT, file);
}

describe("strona /salons/<id>/klauzula odpowiada 404 przed strumieniowaniem", () => {
  it("ścieżka segmentów istnieje (test nie przechodzi na pusto po przeniesieniu strony)", () => {
    for (const dir of segmentDirs()) {
      expect(fs.existsSync(dir), rel(dir)).toBe(true);
    }
    expect(existing(segmentDirs().at(-1)!, "page")).toHaveLength(1);
  });

  it("żaden segment nad stroną nie ma loading", () => {
    const found = segmentDirs().flatMap((dir) => existing(dir, "loading")).map(rel);
    expect(found).toEqual([]);
  });

  it("layouty i template na ścieżce nie owijają strony w Suspense", () => {
    const found = segmentDirs()
      .flatMap((dir) => [...existing(dir, "layout"), ...existing(dir, "template")])
      .filter((file) => fs.readFileSync(file, "utf8").includes("Suspense"))
      .map(rel);
    expect(found).toEqual([]);
  });

  it("sama strona nie zaczyna strumienia przed notFound()", () => {
    const pages = existing(segmentDirs().at(-1)!, "page");
    expect(pages).toHaveLength(1);
    expect(fs.readFileSync(pages[0]!, "utf8")).not.toContain("Suspense");
  });
});
