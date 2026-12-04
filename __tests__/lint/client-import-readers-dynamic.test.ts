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

const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']*client-import\/readers[^"']*|\.{1,2}\/readers[^"']*)["']/gm;
const DYNAMIC_IMPORT = /\bimport\(\s*["'][^"']*client-import\/readers[^"']*["']\s*\)/;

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
