// @vitest-environment node
/**
 * Strażnik statyczny: moduły okienek używane w komponentach klienckich nie
 * mogą (także pośrednio) importować kodu serwerowego. Taki import psuje
 * `pnpm build:ci` (Turbopack: „Can't resolve fs / child_process / net / tls”),
 * a testy jednostkowe go nie łapią, bo działają w Node.
 *
 * Test przechodzi po importach wartości `@/...` i względnych (importy
 * `import type` znikają przy kompilacji, więc są pomijane).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

/** Punkty wejścia: pliki ładowane w przeglądarce. */
const CLIENT_ENTRIES = [
  "src/app/(client)/salons/[id]/book/_hooks/use-booking-data.ts",
  "src/components/slot-announcements/free-slots-bar.tsx",
  "src/components/slot-announcements/slot-announcements-screen.tsx",
];

/** Moduły Node i pakiety tylko serwerowe. */
const FORBIDDEN_PACKAGES = new Set([
  "fs",
  "fs/promises",
  "path",
  "child_process",
  "net",
  "tls",
  "@google-cloud/storage",
]);

/** Moduły aplikacji, które wciągają zależności serwerowe. */
const FORBIDDEN_MODULES = new Set(["src/lib/api-validation.ts", "src/lib/storage.ts", "src/lib/db.ts"]);

const IMPORT_RE = /^\s*(?:import|export)\s+(?!type\s)(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm;

function stripNodePrefix(spec: string): string {
  return spec.startsWith("node:") ? spec.slice("node:".length) : spec;
}

function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join("src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.join(path.dirname(fromFile), spec);
  else return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  return candidates.find((c) => fs.existsSync(path.join(ROOT, c)) && fs.statSync(path.join(ROOT, c)).isFile()) ?? null;
}

function valueImports(source: string): string[] {
  return [...source.matchAll(IMPORT_RE)].map((m) => m[1] as string);
}

/** Pierwsza ścieżka importów od wejścia do zakazanego modułu albo null. */
function findServerImport(entry: string): string[] | null {
  const parents = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  const chainTo = (file: string, last?: string): string[] => {
    const chain: string[] = last ? [last] : [];
    for (let f: string | null = file; f; f = parents.get(f) ?? null) chain.unshift(f);
    return chain;
  };
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (FORBIDDEN_MODULES.has(file)) return chainTo(file);
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const spec of valueImports(source)) {
      if (FORBIDDEN_PACKAGES.has(stripNodePrefix(spec))) return chainTo(file, spec);
      const resolved = resolveLocal(spec, file);
      if (resolved && !parents.has(resolved)) {
        parents.set(resolved, file);
        queue.push(resolved);
      }
    }
  }
  return null;
}

describe("kod kliencki okienek bez importów serwerowych", () => {
  it.each(CLIENT_ENTRIES)("%s", (entry) => {
    expect(fs.existsSync(path.join(ROOT, entry))).toBe(true);
    expect(findServerImport(entry)).toBeNull();
  });

  it("kontrolnie: strażnik łapie łańcuch przez api-validation", () => {
    expect(findServerImport("src/lib/upload-url.ts")).toEqual(["src/lib/upload-url.ts", "src/lib/storage.ts"]);
    expect(valueImports('import { isValidUuid } from "@/lib/api-validation";')).toEqual(["@/lib/api-validation"]);
    expect(valueImports('import type { X } from "@/lib/api-validation";')).toEqual([]);
  });
});
