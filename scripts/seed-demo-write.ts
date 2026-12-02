/**
 * Zapis salonu demo do bazy: idempotentny i ograniczony do wierszy salonu
 * `DEMO_SALON_ID` oraz konta właścicielki demo (stałe id z seed-demo-constants).
 *
 * Funkcja dostaje gotowe połączenie i dane z `buildDemoSalonData`
 * (scripts/seed-demo-data.ts), sama nie wybiera bazy: strażnik celu zostaje
 * w punkcie wejścia (scripts/seed-demo.ts → seed-host-guard). Dzięki temu test pg
 * (`__tests__/pg/seed-demo-isolation.pg.test.ts`) uruchamia dokładnie ten zapis.
 *
 * Wszystko idzie w jednej transakcji: błąd w połowie nie zostawia salonu
 * w stanie pośrednim, a wizyty z różnych dni seeda nie zderzają się w EXCLUDE.
 *
 * Upserty po stałym id mają warunek `setWhere` na salon demo albo konto demo:
 * kolizja id z wierszem innego salonu kończy zapis błędem (rollback), zamiast
 * przenieść ten wiersz do demo.
 *
 * Tabela współdzielona `subscription_plans` jest tylko czytana (plan po slugu).
 * Brak planu = błąd z podpowiedzią; seed demo nie zakłada ani nie poprawia planów.
 */

import { and, eq, getTableColumns, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  account,
  appointments,
  clients,
  employeeServices,
  employees,
  products,
  promotions,
  reviews,
  salonSubscriptions,
  salons,
  serviceCategories,
  serviceProducts,
  services,
  subscriptionPlans,
  user,
  verification,
  workSchedules,
} from "../src/lib/schema";
import {
  DEMO_OWNER_ACCOUNT_ID,
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_NAME,
  DEMO_OWNER_USER_ID,
  DEMO_OWNER_VERIFICATION_ID,
  DEMO_SALON_ID,
} from "./seed-demo-constants";
import type { DemoSalonData } from "./seed-demo-data";

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
/** Wiersze na jedno INSERT (limit parametrów Postgresa to 65 535). */
const INSERT_CHUNK = 400;

export type DemoWriteCounts = {
  employees: number;
  services: number;
  clients: number;
  appointments: number;
  reviews: number;
  products: number;
  promotions: number;
};

/**
 * `SET kolumna = excluded.kolumna` dla podanych pól: jedno INSERT … ON CONFLICT
 * na całą listę zamiast zapytania na wiersz.
 */
function excludedSet(table: PgTable, keys: readonly string[]): Record<string, SQL> {
  const columns = getTableColumns(table);
  return Object.fromEntries(
    keys.map((key) => {
      const column = columns[key];
      if (!column) throw new Error(`[seed-demo-write] Nieznana kolumna ${key}`);
      return [key, sql.raw(`excluded."${column.name}"`)];
    }),
  );
}

function updatableKeys(rows: readonly Record<string, unknown>[]): string[] {
  return Object.keys(rows[0] ?? {}).filter((key) => key !== "id");
}

function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) out.push(rows.slice(i, i + INSERT_CHUNK));
  return out;
}

export async function writeDemoSalon<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
  data: DemoSalonData,
  owner: { passwordHash: string },
): Promise<DemoWriteCounts> {
  // Zapis dotyczy jednego salonu; dane z innym salonId to błąd generatora, nie powód do zapisu.
  const foreign = [
    ...data.categories,
    ...data.services,
    ...data.employees,
    ...data.clients.map((c) => c.row),
    ...data.appointments,
    ...data.reviews,
    ...data.products,
    ...data.promotions,
  ].filter((row) => row.salonId !== DEMO_SALON_ID);
  if (data.salon.id !== DEMO_SALON_ID || data.salon.ownerId !== DEMO_OWNER_USER_ID || foreign.length > 0) {
    throw new Error("[seed-demo-write] Dane spoza salonu demo — odmowa zapisu");
  }

  return db.transaction(async (tx) => {
    const [plan] = await tx
      .select({ id: subscriptionPlans.id })
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.slug, data.subscription.planSlug))
      .limit(1);
    if (!plan) {
      throw new Error(
        `[seed-demo-write] Brak planu „${data.subscription.planSlug}” w subscription_plans. ` +
          "Seed demo nie zakłada planów (tabela wspólna dla wszystkich salonów): najpierw seed planów.",
      );
    }

    // --- konto właścicielki -------------------------------------------------
    const now = new Date();
    const ownerRow = { name: DEMO_OWNER_NAME, email: DEMO_OWNER_EMAIL, emailVerified: true, role: "owner" };
    await tx
      .insert(user)
      .values({ id: DEMO_OWNER_USER_ID, ...ownerRow })
      .onConflictDoUpdate({ target: user.id, set: ownerRow });
    const accountWritten = await tx
      .insert(account)
      .values({
        id: DEMO_OWNER_ACCOUNT_ID,
        accountId: DEMO_OWNER_USER_ID,
        providerId: "credential",
        userId: DEMO_OWNER_USER_ID,
        password: owner.passwordHash,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: account.id,
        set: { password: owner.passwordHash, updatedAt: now },
        // Stałe id należy do konta demo; wiersz o tym id z innym userId zostaje nietknięty.
        setWhere: eq(account.userId, DEMO_OWNER_USER_ID),
      })
      .returning({ id: account.id });
    if (accountWritten.length !== 1) {
      throw new Error("[seed-demo-write] Konto o id konta demo należy do innego użytkownika — odmowa zapisu");
    }
    await tx
      .insert(verification)
      .values({
        id: DEMO_OWNER_VERIFICATION_ID,
        identifier: DEMO_OWNER_EMAIL,
        value: "email-verified",
        expiresAt: new Date(now.getTime() + ONE_YEAR_MS),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({ target: verification.id, set: { identifier: DEMO_OWNER_EMAIL, updatedAt: now } });

    // --- salon ---------------------------------------------------------------
    const { id: salonId, ...salonRow } = data.salon;
    const salonWritten = await tx
      .insert(salons)
      .values(data.salon)
      .onConflictDoUpdate({ target: salons.id, set: salonRow, setWhere: eq(salons.ownerId, DEMO_OWNER_USER_ID) })
      .returning({ id: salons.id });
    if (salonWritten.length !== 1) {
      throw new Error("[seed-demo-write] Salon o id salonu demo ma innego właściciela — odmowa zapisu");
    }

    // --- usunięcie danych zależnych od dnia seeda ---------------------------
    // Wizyty, opinie, promocje, magazyn i grafiki wstawiamy od nowa: daty zależą od dnia
    // uruchomienia, a nadpisywanie po id dawałoby stany pośrednie łamiące EXCLUDE.
    // Wiersze zależne od wizyt nie blokują DELETE: każdy klucz obcy do appointments.id
    // ma ON DELETE CASCADE (materiały, historia zabiegu, zużycie, zadatki, paragony,
    // dziennik zadatków z drizzle/0014) albo SET NULL (opinie, faktury, punkty, lista
    // oczekujących) — sprawdza to test pg z wierszami zależnymi przed ponownym zapisem.
    const demoEmployeeIds = tx.select({ id: employees.id }).from(employees).where(eq(employees.salonId, salonId));
    const demoServiceIds = tx.select({ id: services.id }).from(services).where(eq(services.salonId, salonId));
    await tx.delete(reviews).where(eq(reviews.salonId, salonId));
    await tx.delete(appointments).where(eq(appointments.salonId, salonId));
    await tx.delete(promotions).where(eq(promotions.salonId, salonId));
    await tx.delete(serviceProducts).where(inArray(serviceProducts.serviceId, demoServiceIds));
    await tx.delete(employeeServices).where(inArray(employeeServices.employeeId, demoEmployeeIds));
    await tx.delete(workSchedules).where(inArray(workSchedules.employeeId, demoEmployeeIds));
    await tx.delete(products).where(eq(products.salonId, salonId));

    // --- wiersze o stałych id: upsert + usunięcie tych, których już nie ma w danych ---
    const clientRows = data.clients.map((c) => c.row);
    const stable = [
      { table: serviceCategories, salonColumn: serviceCategories.salonId, idColumn: serviceCategories.id, rows: data.categories },
      { table: services, salonColumn: services.salonId, idColumn: services.id, rows: data.services },
      { table: employees, salonColumn: employees.salonId, idColumn: employees.id, rows: data.employees },
      { table: clients, salonColumn: clients.salonId, idColumn: clients.id, rows: clientRows },
    ] as const;
    for (const { table, salonColumn, idColumn, rows } of stable) {
      await tx.delete(table).where(and(eq(salonColumn, salonId), notInArray(idColumn, rows.map((r) => r.id))));
      for (const part of chunks<Record<string, unknown>>(rows)) {
        // setWhere: nadpisujemy tylko wiersz salonu demo. Wiersz innego salonu o tym samym id
        // (kolizja stałego id) zostaje bez zmian, nie trafia do RETURNING i przerywa zapis
        // — bez tego `SET salon_id = excluded.salon_id` przeniósłby go do demo.
        const written = await tx
          .insert(table)
          .values(part as never)
          .onConflictDoUpdate({
            target: idColumn,
            set: excludedSet(table, updatableKeys(part)),
            setWhere: eq(salonColumn, salonId),
          })
          .returning({ id: idColumn });
        if (written.length !== part.length) {
          throw new Error("[seed-demo-write] Wiersz o id z danych demo należy do innego salonu — odmowa zapisu");
        }
      }
    }

    // --- wiersze wstawiane od nowa ------------------------------------------
    const fresh = [
      { table: workSchedules, rows: data.workSchedules },
      { table: employeeServices, rows: data.employeeServices },
      { table: products, rows: data.products },
      { table: serviceProducts, rows: data.serviceProducts },
      { table: promotions, rows: data.promotions },
      { table: appointments, rows: data.appointments },
      { table: reviews, rows: data.reviews },
    ] as const;
    for (const { table, rows } of fresh) {
      for (const part of chunks<Record<string, unknown>>(rows)) await tx.insert(table).values(part as never);
    }

    // --- subskrypcja Pro bez Stripe; jeden bieżący wiersz na salon (indeks częściowy) ---
    const subscriptionRow = {
      salonId,
      planId: plan.id,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      status: data.subscription.status,
      trialEndsAt: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      canceledAt: null,
      scheduledPlanId: null,
      scheduledChangeAt: null,
    };
    await tx
      .delete(salonSubscriptions)
      .where(and(eq(salonSubscriptions.salonId, salonId), notInArray(salonSubscriptions.id, [data.subscription.id])));
    const subscriptionWritten = await tx
      .insert(salonSubscriptions)
      .values({ id: data.subscription.id, ...subscriptionRow })
      .onConflictDoUpdate({
        target: salonSubscriptions.id,
        set: subscriptionRow,
        setWhere: eq(salonSubscriptions.salonId, salonId),
      })
      .returning({ id: salonSubscriptions.id });
    if (subscriptionWritten.length !== 1) {
      throw new Error("[seed-demo-write] Subskrypcja o id demo należy do innego salonu — odmowa zapisu");
    }

    return {
      employees: data.employees.length,
      services: data.services.length,
      clients: clientRows.length,
      appointments: data.appointments.length,
      reviews: data.reviews.length,
      products: data.products.length,
      promotions: data.promotions.length,
    };
  });
}
