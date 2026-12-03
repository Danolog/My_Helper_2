/**
 * Zapisuje oba warianty bloku usunięcia jednego salonu (`infra/db/cleanup/delete-one-salon.*.sql`)
 * z `scripts/delete-one-salon-sql.ts`. Bez połączenia z bazą.
 *
 *   pnpm exec tsx scripts/delete-one-salon-render.ts
 *
 * Test jednostkowy (`__tests__/lib/delete-one-salon.test.ts`) pada, gdy pliki w repo
 * różnią się od wyniku tego skryptu.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DELETE_SALON_SQL_FILES, type DeleteSalonVariant, renderDeleteSalonSql } from "./delete-one-salon-sql";

const ROOT = join(__dirname, "..");

for (const variant of Object.keys(DELETE_SALON_SQL_FILES) as DeleteSalonVariant[]) {
  const target = join(ROOT, DELETE_SALON_SQL_FILES[variant]);
  writeFileSync(target, renderDeleteSalonSql(variant));
  console.log(`[delete-one-salon] zapisano ${DELETE_SALON_SQL_FILES[variant]}`);
}
