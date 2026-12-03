/**
 * Zapisuje oba warianty bloku usunięcia danych testowych (`infra/db/cleanup/*.sql`)
 * z `scripts/cleanup-test-data-sql.ts`. Bez połączenia z bazą.
 *
 *   pnpm exec tsx scripts/cleanup-test-data-render.ts
 *
 * Test jednostkowy (`__tests__/lib/cleanup-test-data.test.ts`) pada, gdy pliki w repo
 * różnią się od wyniku tego skryptu.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLEANUP_SQL_FILES, type CleanupVariant, renderCleanupSql } from "./cleanup-test-data-sql";

const ROOT = join(__dirname, "..");

for (const variant of Object.keys(CLEANUP_SQL_FILES) as CleanupVariant[]) {
  const target = join(ROOT, CLEANUP_SQL_FILES[variant]);
  writeFileSync(target, renderCleanupSql(variant));
  console.log(`[cleanup-test-data] zapisano ${CLEANUP_SQL_FILES[variant]}`);
}
