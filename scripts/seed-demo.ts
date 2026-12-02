/**
 * Idempotentny seed salonu demo „Pracownia Urody Lena”: pokaz na żywo, dane dla
 * asystenta AI i zrzuty ekranu strony sprzedażowej (tests/marketing/screenshots.spec.ts,
 * instrukcja: docs/marketing/zrzuty.md).
 *
 * Osobny od scripts/seed-test.ts: dane E2E zostają bez zmian. Dane liczy czysty
 * moduł scripts/seed-demo-data.ts (6 miesięcy historii + 14 dni do przodu od chwili
 * uruchomienia), a zapisuje scripts/seed-demo-write.ts — wyłącznie wiersze salonu
 * DEMO_SALON_ID i konto właścicielki demo, w jednej transakcji.
 *
 * Usage: pnpm exec tsx scripts/seed-demo.ts (po pnpm db:seed:test — plany subskrypcji
 *        muszą już istnieć, seed demo ich nie zakłada)
 * Requires: POSTGRES_URL — ten sam strażnik bazy co seed-test (./seed-host-guard).
 * Optional: DEMO_PASSWORD — hasło konta demo (domyślne tylko testowe).
 *
 * Ponowne uruchomienie nadpisuje wiersze o stałych id, a wizyty, opinie, magazyn,
 * promocje i grafiki salonu demo usuwa i wstawia od nowa (daty zależą od dnia uruchomienia).
 */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { hashPassword } from "better-auth/crypto";
import {
  checkSeedClientOptions,
  checkSeedServerIdentity,
  checkSeedTarget,
  SEED_SERVER_PROBE_SQL,
} from "./seed-host-guard";
import { demoOwnerPassword } from "./seed-demo-constants";
import { buildDemoSalonData } from "./seed-demo-data";
import { writeDemoSalon } from "./seed-demo-write";

const LOG = "[seed-demo]";

const connectionString = process.env.POSTGRES_URL;
const target = checkSeedTarget(connectionString, { VERCEL_ENV: process.env.VERCEL_ENV });
if (!target.ok || !connectionString) {
  console.error(`${LOG} Odmowa: ${target.ok ? "POSTGRES_URL jest wymagany" : target.reason}`);
  process.exit(1);
}

// Jak w seed-test: hosty wyliczone przez sam klient postgres.js, przed pierwszym zapytaniem.
const sql = postgres(connectionString);
const clientTarget = checkSeedClientOptions(sql.options);
if (!clientTarget.ok) {
  console.error(`${LOG} Odmowa: ${clientTarget.reason}`);
  void sql.end({ timeout: 0 }).finally(() => process.exit(1));
} else {
  console.log(`${LOG} Host docelowy: ${clientTarget.hosts.join(", ")}`);
}
const db = drizzle(sql);

async function seed() {
  // Etap 3 strażnika, przed pierwszym zapisem (jak w seed-test).
  const [identity] = await sql.unsafe(SEED_SERVER_PROBE_SQL);
  const server = checkSeedServerIdentity(identity);
  if (!server.ok) {
    console.error(`${LOG} Odmowa: ${server.reason}`);
    await sql.end({ timeout: 0 });
    process.exit(1);
  }
  console.log(`${LOG} Baza docelowa: ${server.database}`);

  const data = buildDemoSalonData(new Date());
  if (data.unplacedVisits > 0) {
    console.warn(`${LOG} ${data.unplacedVisits} wizyt nie zmieściło się w grafiku (pominięte)`);
  }
  const passwordHash = await hashPassword(demoOwnerPassword());
  const counts = await writeDemoSalon(db, data, { passwordHash });

  const byStatus = data.appointments.reduce<Record<string, number>>((acc, a) => {
    acc[a.status] = (acc[a.status] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `${LOG} Salon demo: ${counts.employees} pracownice, ${counts.services} usług, ${counts.clients} klientek, ` +
      `wizyty ${counts.appointments} (${JSON.stringify(byStatus)}), opinie ${counts.reviews}, ` +
      `produkty ${counts.products}, promocje ${counts.promotions}, subskrypcja ${data.subscription.planSlug} ${data.subscription.status}`,
  );
  await sql.end();
}

if (clientTarget.ok) {
  seed().catch(async (err) => {
    console.error(`${LOG} Seed failed:`, err);
    await sql.end({ timeout: 0 });
    process.exit(1);
  });
}
