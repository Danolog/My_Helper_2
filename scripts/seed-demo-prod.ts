/**
 * Seed salonu demo NA PRODUKCJI: punkt wejścia Cloud Run Job `myhelper-seed-demo`
 * (obraz: cel `seed-demo` w Dockerfile; uruchomienie: infra/gcp/run-seed-demo.sh
 * z joba `seed-demo` w `deploy-cloud-run.yml`, wejście seed_demo; procedura:
 * docs/runbook-salon-demo.md).
 *
 * Te same dane i ten sam zapis co lokalny seed (scripts/seed-demo-data.ts,
 * scripts/seed-demo-write.ts), ale inne wejście: zamiast `seed-host-guard` (który
 * produkcji odmawia i tak zostaje) strażniki z scripts/seed-demo-prod-guard.ts —
 * jawny cel, gniazdo Cloud SQL, stan wiersza demo w bazie i kontrola „inne salony
 * bez zmian” w tej samej transakcji co zapis.
 *
 * Wejście (env Joba, nigdy argumenty):
 *   SEED_DEMO_TARGET=production       — jawna zgoda na produkcję
 *   POSTGRES_URL                      — sekret postgres-url (rola właściciela schematu, jak migracja)
 *   DEMO_OWNER_PASSWORD               — sekret demo-owner-password
 *   SEED_DEMO_OWNER_EMAIL, EMAIL_FROM — z vars środowiska production-gcp
 *
 * Kod wyjścia 0 = COMMIT; każdy inny = odmowa albo ROLLBACK (baza bez zmian).
 */

import { hashPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { buildDemoSalonData } from "./seed-demo-data";
import { describeSeedError, resolveProdSeedConfig, runIsolatedDemoWrite } from "./seed-demo-prod-guard";
import { writeDemoSalonInTx } from "./seed-demo-write";

const LOG = "[seed-demo-prod]";

async function main(): Promise<number> {
  const resolved = resolveProdSeedConfig(process.env);
  if (!resolved.ok) {
    console.error(`${LOG} Odmowa: ${resolved.reason}`);
    return 1;
  }
  const { connection, ownerEmail, ownerPassword } = resolved.config;

  const client = postgres(connection.url, { path: connection.path, max: 1, prepare: false, onnotice: () => {} });
  try {
    const data = buildDemoSalonData(new Date());
    if (data.unplacedVisits > 0) {
      console.warn(`${LOG} ${data.unplacedVisits} wizyt nie zmieściło się w grafiku (pominięte)`);
    }
    const passwordHash = await hashPassword(ownerPassword);
    const { result: counts, checkedTables, fingerprintMs } = await runIsolatedDemoWrite(drizzle(client), (tx) =>
      writeDemoSalonInTx(tx, data, { passwordHash, email: ownerEmail }),
    );
    console.log(
      `${LOG} COMMIT. Salon demo: ${counts.employees} pracownice, ${counts.services} usług, ${counts.clients} klientek, ` +
        `wizyty ${counts.appointments}, opinie ${counts.reviews}, produkty ${counts.products}, promocje ${counts.promotions}, ` +
        `subskrypcja ${data.subscription.planSlug} ${data.subscription.status}. ` +
        `Inne salony i konta bez zmian (${checkedTables} tabel, odcisk ${fingerprintMs} ms).`,
    );
    return 0;
  } catch (error) {
    console.error(`${LOG} ROLLBACK, baza bez zmian: ${describeSeedError(error)}`);
    return 1;
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`${LOG} Błąd: ${describeSeedError(error)}`);
    process.exitCode = 1;
  },
);
