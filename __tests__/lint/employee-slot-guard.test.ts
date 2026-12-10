// @vitest-environment node
/**
 * Strażnik limitu osób w planie Basic: każdy plik w `src/app` i `src/lib`,
 * który dodaje wiersz do `employees` (`insert(employees)`, także przez
 * `forSalon(...)` albo alias schematu), woła `requireEmployeeSlot` z
 * `@/lib/server/plan-gate` — albo stoi na jawnej liście wyjątków
 * z uzasadnieniem.
 *
 * Powód: importu pracowników dziś nie ma, ale nowa droga dodawania osób
 * (import, kreator, API zewnętrzne) bez bramki ominęłaby limit planu Basic.
 * Ten test zastępuje test „dodanie przez import”.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania w pliku, nie to, że liczenie
 * i zapis idą w jednej transakcji pod blokadą. To pokazują testy tras
 * (`__tests__/api/employees-plan-limit.test.ts`) i test na prawdziwym
 * Postgresie (`__tests__/pg/employee-limit.pg.test.ts`).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["src/app", "src/lib"];
const SOURCE_FILE = /\.(ts|tsx)$/;

/** `.insert(employees)`, `.insert(schema.employees)`, `.insertOwned(employees, …)`; białe znaki i nowe linie dozwolone. */
const EMPLOYEE_INSERT = /\.insert\w*\(\s*(?:[\w$]+\.)?employees\s*[,)]/;
const GATE_IMPORT = /import\s*\{[^}]*\brequireEmployeeSlot\b[^}]*\}\s*from\s*["']@\/lib\/server\/plan-gate["']/;
const GATE_CALL = /\brequireEmployeeSlot\s*\(/;

/** Pliki z zapisem do `employees` bez bramki limitu, z uzasadnieniem. */
const EXCEPTIONS: Record<string, string> = {
  "src/lib/server/system/seed.ts":
    "seed systemowy (administrator platformy, dane testowe i demonstracyjne) — nie jest drogą salonu do dodania osoby",
};

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return SOURCE_FILE.test(entry.name) ? [rel] : [];
  });
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const filesWithEmployeeInsert = SCANNED_DIRS.flatMap(walk).filter((rel) => EMPLOYEE_INSERT.test(read(rel)));

describe("strażnik: każdy insert(employees) przechodzi przez bramkę limitu osób", () => {
  it("wzorzec rozpoznaje warianty zapisu (kontrola fałszywej zieleni)", () => {
    for (const snippet of [
      "tx.insert(employees).values(x)",
      "tx\n  .insert(employees)\n  .values(x)",
      "tx.insert( schema.employees ).values(x)",
      "forSalon(id).insertOwned(employees, values)",
    ]) {
      expect(EMPLOYEE_INSERT.test(snippet), snippet).toBe(true);
    }
    for (const snippet of ["tx.insert(employeeServices)", "tx.select().from(employees)", "tx.update(employees)"]) {
      expect(EMPLOYEE_INSERT.test(snippet), snippet).toBe(false);
    }
  });

  it("skan znajduje trasę dodawania pracownika (strażnik nie jest pusty)", () => {
    expect(filesWithEmployeeInsert).toContain("src/app/api/employees/route.ts");
  });

  it("każdy plik z insert(employees) importuje i woła requireEmployeeSlot albo jest wyjątkiem", () => {
    const missing = filesWithEmployeeInsert.filter((rel) => {
      if (EXCEPTIONS[rel]) return false;
      const src = read(rel);
      return !(GATE_IMPORT.test(src) && GATE_CALL.test(src));
    });
    expect(missing, "dodaj requireEmployeeSlot w transakcji zapisu albo wyjątek z uzasadnieniem").toEqual([]);
  });

  it("każdy wyjątek jest żywy: plik istnieje i nadal zapisuje do employees", () => {
    for (const rel of Object.keys(EXCEPTIONS)) {
      expect(filesWithEmployeeInsert, rel).toContain(rel);
    }
  });
});
