/**
 * Retencja 12 miesięcy SMS-ów (`retainSmsNotifications`) i liczby kolejki usunięć u dostawcy
 * (`readSmsProviderDeletionStats`), system/sms-retention.ts, na PRAWDZIWYM Postgresie.
 *
 * Dowody:
 * a) kolejność: SMS starszy niż 12 miesięcy wysłany przez dostawcę jest w kolejce
 *    (`retention_12m`, z identyfikatorem albo bez), a w `notifications` go nie ma;
 *    SMS z symulacji znika bez kolejki;
 * b) granica po stronie bazy: SMS młodszy niż 12 miesięcy o godzinę zostaje, starszy o godzinę
 *    znika; wiersz innego typu (e-mail) starszy niż 12 miesięcy zostaje;
 * c) wiadomość już w kolejce (np. `client_deleted`) znika z `notifications`, a wiersz
 *    kolejki zostaje bez zmian (ON CONFLICT DO NOTHING);
 * d) drugi przebieg nie dotyka wierszy testu (idempotencja);
 * e) liczby kolejki: wiersz bez prośby starszy niż 31 dni liczy się jako zaległy, prośba bez
 *    potwierdzenia starsza niż 30 dni jako niepotwierdzona; liczniki „co najmniej własne”.
 *
 * Przebieg działa na całej bazie i zatwierdza zmiany: asercje o wierszach tylko dla id
 * utworzonych przez test. Granica liczona w bazie (`now() AT TIME ZONE 'UTC'`), więc wiersze
 * testu dostają `created_at` z tego samego wyrażenia.
 *
 * Mocki: logger. `@/lib/db` → pula testu (pula systemowa to ten sam klient).
 * Dane: użytkownik `it-t3-smsret-…`, salon kaskadą; wiersze kolejki (bez FK) sprzątane
 * w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/sms-retention.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (0029).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { notifications, salons, smsProviderDeletions, user } from "@/lib/schema";
import { readSmsProviderDeletionStats, retainSmsNotifications } from "@/lib/server/system/sms-retention";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-smsret-${RUN}`;

const suite = h ? describe : describe.skip;

const OLD = sql`(now() AT TIME ZONE 'UTC') - interval '12 months' - interval '1 hour'`;
const YOUNG = sql`(now() AT TIME ZONE 'UTC') - interval '12 months' + interval '1 hour'`;

let salonId = "";

async function insertNotification(values: {
  type?: string;
  provider: "justsend" | "smsapi" | "simulation" | null;
  providerMessageId?: string | null;
  createdAt: ReturnType<typeof sql>;
}): Promise<string> {
  const [row] = await h!.db
    .insert(notifications)
    .values({
      salonId,
      type: values.type ?? "sms",
      message: `IT smsret ${RUN}`,
      status: "sent",
      provider: values.provider,
      providerMessageId: values.providerMessageId ?? null,
      createdAt: values.createdAt as unknown as Date,
    })
    .returning({ id: notifications.id });
  return row!.id;
}

async function existingNotifications(ids: string[]): Promise<string[]> {
  const rows = await h!.db.select({ id: notifications.id }).from(notifications).where(inArray(notifications.id, ids));
  return rows.map((r) => r.id).sort();
}

async function queueRows(ids: string[]) {
  return h!.db
    .select({
      notificationId: smsProviderDeletions.notificationId,
      providerMessageId: smsProviderDeletions.providerMessageId,
      provider: smsProviderDeletions.provider,
      source: smsProviderDeletions.source,
      salonId: smsProviderDeletions.salonId,
    })
    .from(smsProviderDeletions)
    .where(inArray(smsProviderDeletions.notificationId, ids));
}

suite("retencja 12 miesięcy SMS-ów i liczby kolejki usunięć u dostawcy, prawdziwy Postgres", () => {
  beforeAll(async () => {
    await h!.db.insert(user).values({ id: OWNER, name: `IT T3 smsret ${RUN}`, email: `${OWNER}@example.invalid`, emailVerified: true });
    const [salon] = await h!.db.insert(salons).values({ name: `IT T3 smsret ${RUN}`, ownerId: OWNER }).returning({ id: salons.id });
    salonId = salon!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (salonId) {
        // Kolejka bez FK: wiersze testu nie znikają z salonem.
        await h.db.delete(smsProviderDeletions).where(eq(smsProviderDeletions.salonId, salonId));
        await h.db.delete(salons).where(eq(salons.id, salonId));
      }
      await h.db.delete(user).where(eq(user.id, OWNER));
    } finally {
      await h.end();
    }
  });

  it("a–d) kolejka przed usunięciem, granica w bazie, inne typy zostają, wiersz już w kolejce bez zmian, drugi przebieg bez zmian", async () => {
    const oldWithId = await insertNotification({ provider: "justsend", providerMessageId: `m-${RUN}-1`, createdAt: OLD });
    const oldWithoutId = await insertNotification({ provider: "smsapi", createdAt: OLD });
    const oldSimulation = await insertNotification({ provider: "simulation", createdAt: OLD });
    const young = await insertNotification({ provider: "justsend", providerMessageId: `m-${RUN}-2`, createdAt: YOUNG });
    const oldEmail = await insertNotification({ type: "email", provider: null, createdAt: OLD });
    const alreadyQueued = await insertNotification({ provider: "justsend", providerMessageId: `m-${RUN}-3`, createdAt: OLD });
    await h!.db.insert(smsProviderDeletions).values({
      salonId,
      notificationId: alreadyQueued,
      provider: "justsend",
      providerMessageId: `m-${RUN}-3`,
      messageCreatedAt: new Date(),
      source: "client_deleted",
    });

    const first = await retainSmsNotifications();

    expect(first.complete).toBe(true);
    expect(first.deleted).toBeGreaterThanOrEqual(4);
    expect(first.queued).toBeGreaterThanOrEqual(2);
    expect(await existingNotifications([oldWithId, oldWithoutId, oldSimulation, young, oldEmail, alreadyQueued])).toEqual(
      [young, oldEmail].sort()
    );

    const queue = await queueRows([oldWithId, oldWithoutId, oldSimulation, young, oldEmail, alreadyQueued]);
    const byId = new Map(queue.map((q) => [q.notificationId, q]));
    expect(byId.get(oldWithId)).toEqual({
      notificationId: oldWithId,
      providerMessageId: `m-${RUN}-1`,
      provider: "justsend",
      source: "retention_12m",
      salonId,
    });
    expect(byId.get(oldWithoutId)).toMatchObject({ providerMessageId: null, provider: "smsapi", source: "retention_12m" });
    expect(byId.get(alreadyQueued)).toMatchObject({ source: "client_deleted" });
    expect(byId.has(oldSimulation)).toBe(false);
    expect(byId.has(young)).toBe(false);
    expect(byId.has(oldEmail)).toBe(false);

    await retainSmsNotifications();
    expect(await existingNotifications([young, oldEmail])).toEqual([young, oldEmail].sort());
    expect(await queueRows([oldWithId, oldWithoutId, alreadyQueued])).toHaveLength(3);
  });

  it("e) liczby: zaległy wiersz bez prośby (> 31 dni) i prośba bez potwierdzenia (> 30 dni)", async () => {
    const before = await readSmsProviderDeletionStats();
    await h!.db.insert(smsProviderDeletions).values([
      {
        salonId,
        notificationId: randomUUID(),
        provider: "justsend",
        providerMessageId: null,
        messageCreatedAt: new Date(),
        source: "salon_deleted",
        queuedAt: sql`now() - interval '32 days'` as unknown as Date,
      },
      {
        salonId,
        notificationId: randomUUID(),
        provider: "justsend",
        providerMessageId: `m-${RUN}-4`,
        messageCreatedAt: new Date(),
        source: "salon_deleted",
        queuedAt: sql`now() - interval '40 days'` as unknown as Date,
        requestedAt: sql`now() - interval '31 days'` as unknown as Date,
      },
      {
        salonId,
        notificationId: randomUUID(),
        provider: "justsend",
        providerMessageId: `m-${RUN}-5`,
        messageCreatedAt: new Date(),
        source: "salon_deleted",
        queuedAt: sql`now() - interval '2 days'` as unknown as Date,
      },
    ]);

    const after = await readSmsProviderDeletionStats();

    expect(after.overdue - before.overdue).toBe(1);
    expect(after.unconfirmed - before.unconfirmed).toBe(1);
    expect(after.pending - before.pending).toBe(2);
    expect(after.pendingWithoutId - before.pendingWithoutId).toBe(1);
    expect(after.oldestPendingDays).toBeGreaterThanOrEqual(32);
  });
});
