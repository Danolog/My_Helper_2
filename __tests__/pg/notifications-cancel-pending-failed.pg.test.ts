/**
 * Migracja 0021 (`drizzle/0021_notifications_cancel_pending_failed.sql`) na
 * PRAWDZIWYM Postgresie: stare wiersze 'pending' z DELETE /api/appointments/[id]
 * (sprzed #608) → 'failed'; wszystko inne bez zmian.
 *
 * Dowody:
 * a) Oba szablony starego kodu (Feature #62 i #98, wszystkie warianty zadatku,
 *    z telefonem salonu i bez) → 'failed'; treść i sent_at bez zmian.
 * b) Nietknięte: te same treści z innym typem, statusem albo wypełnionym sent_at,
 *    'pending' z innych starych źródeł (zwrot zadatku z refund.ts, asystent
 *    głosowy), treść szablonu z dopiskiem, push/email/system 'pending'.
 * c) Idempotencja: drugi przebieg nic nie zmienia.
 *
 * CI stosuje 0021 w `pnpm db:migrate` na pustej tabeli; test wstawia własne
 * wiersze i wykonuje ten sam plik SQL jeszcze raz (jako właściciel bazy, jak migrator).
 * Dane: użytkownik `it-t3-notifmig-…`; powiadomienia kaskadą z salonu w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/notifications-cancel-pending-failed.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { notifications, salons, user } from "@/lib/schema";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

const MIGRATION_SQL = fs.readFileSync(
  path.resolve(__dirname, "../../drizzle/0021_notifications_cancel_pending_failed.sql"),
  "utf8"
);

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-notifmig-o-${RUN}`;

/** Szablon Feature #62 (08.02–15.11.2026): data z toLocaleDateString("pl-PL"). */
const V1 = 'Szanowny/a Anna Nowak, Twoja wizyta "Strzyżenie" zaplanowana na środa, 9 grudnia 2026 14:30 zostala anulowana.';
const V1_REFUND = `${V1} Zadatek w kwocie 50.00 PLN zostanie zwrocony.`;
const V1_FORFEIT = `${V1} Zadatek w kwocie 30.00 PLN nie podlega zwrotowi (anulacja mniej niz 24h przed wizyta).`;

/** Szablon #98 (15.11–01.12.2026): buildSalonCancellationSms, tekst GSM-7. */
const V2_HEAD = "Studio Ania: Twoja wizyta Manicure 8 grudnia 2026 zostala odwolana przez salon.";
const V2_NONE = `${V2_HEAD} W sprawie nowego terminu skontaktuj sie z salonem.`;
const V2_NONE_PHONE = `${V2_HEAD} W sprawie nowego terminu skontaktuj sie z salonem: +48 600 100 200.`;
const V2_ONLINE = `${V2_HEAD} Zadatek 50.00 PLN wroci w calosci w ciagu 5-10 dni roboczych.`;
const V2_MANUAL = `${V2_HEAD} W sprawie zwrotu zadatku 30.00 PLN skontaktuj sie z salonem: 600100200.`;

/** Inne stare źródła 'pending' typu 'sms' (kod usunięty 15.11.2026) — zostają. */
const REFUND_SMS =
  'Szanowny/a Anna Nowak, informujemy o zwrocie zadatku 50.00 PLN za anulowana wizyte "Strzyżenie" zaplanowana na środa, 9 grudnia 2026 14:30. Zwrot zostanie przetworzony w ciagu 5-10 dni roboczych.';
const VOICE_SMS =
  'Szanowny/a Anna Nowak, Twoja wizyta "Strzyżenie" zaplanowana na środa, 9 grudnia 2026 14:30 zostala anulowana przez asystenta glosowego. Zadatek w kwocie 50.00 PLN zostanie zwrocony.';

type Seed = { key: string; type: string; message: string; status: string; sentAt?: Date };

const CHANGED: Seed[] = [
  { key: "v1", type: "sms", message: V1, status: "pending" },
  { key: "v1-refund", type: "sms", message: V1_REFUND, status: "pending" },
  { key: "v1-forfeit", type: "sms", message: V1_FORFEIT, status: "pending" },
  { key: "v2-none", type: "sms", message: V2_NONE, status: "pending" },
  { key: "v2-none-phone", type: "sms", message: V2_NONE_PHONE, status: "pending" },
  { key: "v2-online", type: "sms", message: V2_ONLINE, status: "pending" },
  { key: "v2-manual", type: "sms", message: V2_MANUAL, status: "pending" },
];

const SENT_AT = new Date("2026-11-20T10:00:00.000Z");

const UNCHANGED: Seed[] = [
  { key: "sent", type: "sms", message: V2_NONE, status: "sent", sentAt: SENT_AT },
  { key: "pending-with-sent-at", type: "sms", message: V2_ONLINE, status: "pending", sentAt: SENT_AT },
  { key: "push-same-text", type: "push", message: V2_NONE, status: "pending" },
  { key: "email-same-text", type: "email", message: V1, status: "pending" },
  { key: "refund-sms", type: "sms", message: REFUND_SMS, status: "pending" },
  { key: "voice-sms", type: "sms", message: VOICE_SMS, status: "pending" },
  { key: "suffix", type: "sms", message: `${V2_NONE} Zarezerwuj: https://example.invalid`, status: "pending" },
  { key: "prefix", type: "sms", message: `Przypomnienie. ${V1}`, status: "pending" },
  { key: "system", type: "system", message: "Niski stan magazynowy", status: "pending" },
];

const ids = { salon: "" };
const rowIds = new Map<string, string>();

/** Instrukcje pliku jak u migratora: podział po statement-breakpoint, jedna transakcja (SET LOCAL). */
async function runMigration(): Promise<void> {
  const statements = MIGRATION_SQL.split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  await h!.db.transaction(async (tx) => {
    for (const statement of statements) await tx.execute(sql.raw(statement));
  });
}

async function rowsByKey(): Promise<Map<string, { status: string; message: string; sentAt: Date | null }>> {
  const rows = await h!.db
    .select({ id: notifications.id, status: notifications.status, message: notifications.message, sentAt: notifications.sentAt })
    .from(notifications)
    .where(inArray(notifications.id, [...rowIds.values()]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, { status: string; message: string; sentAt: Date | null }>();
  for (const [key, id] of rowIds) {
    const row = byId.get(id);
    if (!row) throw new Error(`brak wiersza testu: ${key}`);
    out.set(key, { status: row.status, message: row.message, sentAt: row.sentAt });
  }
  return out;
}

const suite = h ? describe : describe.skip;

suite("migracja 0021: stare powiadomienia o odwołaniu pending → failed, prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER, name: `IT T3 notifmig ${RUN}`, email: `${OWNER}@example.invalid`, emailVerified: true });
    const [s] = await db.insert(salons).values({ name: `IT T3 notifmig ${RUN}`, ownerId: OWNER }).returning({ id: salons.id });
    ids.salon = s!.id;

    for (const seed of [...CHANGED, ...UNCHANGED]) {
      const [row] = await db
        .insert(notifications)
        .values({
          salonId: ids.salon,
          clientId: null,
          type: seed.type,
          message: seed.message,
          status: seed.status,
          sentAt: seed.sentAt ?? null,
        })
        .returning({ id: notifications.id });
      rowIds.set(seed.key, row!.id);
    }

    await runMigration();
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (ids.salon) await h.db.delete(salons).where(eq(salons.id, ids.salon));
      await h.db.delete(user).where(eq(user.id, OWNER));
    } finally {
      await h.end();
    }
  });

  it.each(CHANGED.map((s) => [s.key, s] as const))("a) %s → failed, treść i sent_at bez zmian", async (key, seed) => {
    const row = (await rowsByKey()).get(key)!;
    expect(row.status).toBe("failed");
    expect(row.message).toBe(seed.message);
    expect(row.sentAt).toBeNull();
  });

  it.each(UNCHANGED.map((s) => [s.key, s] as const))("b) %s → bez zmian", async (key, seed) => {
    const row = (await rowsByKey()).get(key)!;
    expect(row.status).toBe(seed.status);
    expect(row.message).toBe(seed.message);
    expect(row.sentAt?.getTime() ?? null).toBe(seed.sentAt?.getTime() ?? null);
  });

  it("c) drugi przebieg niczego nie zmienia (idempotencja)", async () => {
    const before = await rowsByKey();
    await runMigration();
    expect(await rowsByKey()).toEqual(before);
  });
});
