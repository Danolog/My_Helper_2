/**
 * Czytniki plików importu klientek (`src/lib/client-import/readers`: papaparse,
 * exceljs) ładują się dopiero na ekranie importu (spec E-1, recenzja Leo do
 * PR #688, „Paczka”). Statyczny import z innego miejsca wciągnąłby papaparse do
 * paczki każdej strony, która go importuje.
 *
 * Zasada: poza katalogiem czytników moduł wolno importować wyłącznie
 * dynamicznie (`import("…/readers")`) i wyłącznie w jednym pliku ekranu.
 * `import type` jest dozwolony wszędzie — znika przy kompilacji.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = "src";
const READERS_DIR = "src/lib/client-import/readers/";
const DYNAMIC_LOADER = "src/app/dashboard/clients/import/_components/ImportInputStep.tsx";

/** Ścieżka do czytników: przez alias/katalog albo względnie („./readers”, „../readers”). */
const READERS_PATH = String.raw`[^"']*client-import\/readers(?:\/[^"']*)?|\.{1,2}\/readers(?:\/[^"']*)?`;
/**
 * Import statyczny z `from` albo bez (`import "…/readers"` — sam efekt uboczny
 * też wciąga moduł do paczki). `import type` przepuszczamy (recenzja #690, Leo N-3).
 */
const STATIC_IMPORT = new RegExp(
  String.raw`^\s*(?:import|export)\s+(?!type\b)(?:[^;]*?from\s+)?["'](${READERS_PATH})["']`,
  "gm"
);
/** Import dynamiczny, także ze ścieżką względną (recenzja #690, Leo N-3). */
const DYNAMIC_IMPORT = new RegExp(String.raw`\bimport\(\s*["'](?:${READERS_PATH})["']\s*\)`);

function sourceFiles(): string[] {
  return readdirSync(join(process.cwd(), SRC), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => `${SRC}/${f.split("\\").join("/")}`)
    .filter((f) => !f.startsWith(READERS_DIR))
    .sort();
}

function staticReaderImports(source: string): string[] {
  return [...source.matchAll(STATIC_IMPORT)].map((m) => m[1]!);
}

describe("czytniki importu tylko dynamicznie i tylko na ekranie importu", () => {
  it("predykat łapie import statyczny, przepuszcza import type", () => {
    expect(staticReaderImports('import { readImportFile } from "@/lib/client-import/readers";')).toHaveLength(1);
    expect(staticReaderImports('import { decodeText } from "./readers/decode";')).toHaveLength(1);
    expect(staticReaderImports('export { x } from "@/lib/client-import/readers/csv";')).toHaveLength(1);
    expect(staticReaderImports('import type { ImportTable } from "@/lib/client-import/readers";')).toHaveLength(0);
    expect(staticReaderImports('import type { ImportReadErrorCode } from "./readers/decode";')).toHaveLength(0);
    // Import bez „from” (sam efekt uboczny) i ścieżki względne.
    expect(staticReaderImports('import "@/lib/client-import/readers";')).toHaveLength(1);
    expect(staticReaderImports("import './readers';")).toHaveLength(1);
    expect(staticReaderImports('import "../readers/csv";')).toHaveLength(1);
    expect(staticReaderImports('export * from "./readers";')).toHaveLength(1);
    expect(staticReaderImports('import {\n  readImportFile,\n} from "../client-import/readers";')).toHaveLength(1);
    // Inne moduły o podobnej nazwie nie są czytnikami.
    expect(staticReaderImports('import { x } from "./readers-help";')).toHaveLength(0);
  });

  it("predykat łapie import dynamiczny po aliasie i po ścieżce względnej", () => {
    expect(DYNAMIC_IMPORT.test('return import("@/lib/client-import/readers");')).toBe(true);
    expect(DYNAMIC_IMPORT.test('await import("./readers")')).toBe(true);
    expect(DYNAMIC_IMPORT.test("await import( '../readers/xlsx' )")).toBe(true);
    expect(DYNAMIC_IMPORT.test('await import("./xlsx")')).toBe(false);
  });

  const files = sourceFiles();

  it("skan widzi ekran importu", () => {
    expect(files).toContain(DYNAMIC_LOADER);
  });

  it("żaden plik poza czytnikami nie importuje ich statycznie", () => {
    const offenders = files.filter(
      (f) => staticReaderImports(readFileSync(join(process.cwd(), f), "utf8")).length > 0
    );
    expect(offenders).toEqual([]);
  });

  it("import dynamiczny jest tylko w jednym pliku ekranu importu", () => {
    const loaders = files.filter((f) =>
      DYNAMIC_IMPORT.test(readFileSync(join(process.cwd(), f), "utf8"))
    );
    expect(loaders).toEqual([DYNAMIC_LOADER]);
  });
});
