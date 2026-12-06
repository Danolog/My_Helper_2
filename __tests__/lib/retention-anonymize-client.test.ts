/**
 * `anonymizeClientData` bez bazy:
 * - brak salonu albo klienta kończy się błędem, zanim funkcja wyśle cokolwiek
 *   do transakcji;
 * - kolejność zapytań: `lock_timeout`, blokada klienta, blokada jego wizyt,
 *   dopiero potem pierwszy `UPDATE` (prawdziwy budowniczy drizzle `pg-proxy`
 *   zapisuje renderowany SQL).
 * Zachowanie na danych sprawdza test na prawdziwym Postgresie
 * (`__tests__/pg/anonymize-client.pg.test.ts`).
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";
import type { DbTx } from "@/lib/server/repository";
import {
  anonymizeClientData,
  countClientRemovalBlockers,
  lockClientForRemoval,
} from "@/lib/server/retention/anonymize-client";

const SALON_ID = "salon-1";
const CLIENT_ID = "client-1";

/** Transakcja `pg-proxy`: zapisuje SQL z parametrami; wiersze według wzorca. */
function recordingTx(rows: Array<[RegExp, unknown[][]]>) {
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  const tx = drizzle(async (sql: string, params: unknown[]) => {
    captured.push({ sql, params });
    const hit = rows.find(([re]) => re.test(sql));
    return { rows: hit ? hit[1] : [] };
  }) as unknown as DbTx;
  return { tx, captured };
}

const CLIENT_LOCK = /^select "id" from "clients" .* for update$/;
const APPOINTMENTS_LOCK = /^select "id" from "appointments" .* for update$/;
const NOTIFICATIONS_LOCK = /^select "id" from "notifications" .* for update$/;

function trackingTx() {
  const calls: string[] = [];
  const tx = new Proxy(
    {},
    {
      get(_target, prop) {
        return vi.fn(() => {
          calls.push(String(prop));
          throw new Error(`nieoczekiwane wywołanie tx.${String(prop)}`);
        });
      },
    }
  ) as unknown as DbTx;
  return { tx, calls };
}

describe("anonymizeClientData — walidacja argumentów", () => {
  it.each([
    ["pusty salonId", "", "client-1"],
    ["pusty clientId", "salon-1", ""],
    ["oba puste", "", ""],
  ])("%s → błąd, transakcja nietknięta", async (_label, salonId, clientId) => {
    const { tx, calls } = trackingTx();
    await expect(anonymizeClientData(tx, salonId, clientId)).rejects.toThrow(
      "anonymizeClientData: salonId i clientId wymagane"
    );
    expect(calls).toEqual([]);
  });
});

describe("anonymizeClientData — kolejność blokad", () => {
  it("blokada wizyt klienta (FOR UPDATE, warunek klienta i salonu) idzie po blokadzie klienta i przed pierwszym UPDATE", async () => {
    const { tx, captured } = recordingTx([[CLIENT_LOCK, [[CLIENT_ID]]]]);
    await anonymizeClientData(tx, SALON_ID, CLIENT_ID);

    const statements = captured.map((q) => q.sql);
    expect(statements[0]).toMatch(/^set local lock_timeout = /);
    expect(statements[1]).toMatch(CLIENT_LOCK);
    expect(statements[2]).toMatch(APPOINTMENTS_LOCK);
    expect(statements[2]).toContain('"appointments"."client_id" = $1');
    expect(statements[2]).toContain('"appointments"."salon_id" = $2');
    expect(captured[2]!.params).toEqual([CLIENT_ID, SALON_ID]);

    const firstUpdate = statements.findIndex((s) => s.startsWith("update "));
    expect(firstUpdate).toBe(3);
    expect(statements.filter((s) => / for update$/.test(s))).toHaveLength(3);
  });

  it("klient spoza salonu: bez blokady wizyt i bez UPDATE", async () => {
    const { tx, captured } = recordingTx([]);
    await expect(anonymizeClientData(tx, SALON_ID, CLIENT_ID)).resolves.toEqual({
      appointments: 0,
      treatmentHistory: 0,
      appointmentMaterials: 0,
      notifications: 0,
      aiConversations: 0,
      reviews: 0,
      consents: 0,
      smsProviderDeletions: 0,
    });
    expect(captured.map((q) => q.sql)).toHaveLength(2);
    expect(captured.some((q) => APPOINTMENTS_LOCK.test(q.sql))).toBe(false);
    expect(captured.some((q) => NOTIFICATIONS_LOCK.test(q.sql))).toBe(false);
  });

  it("treatment_history: materials_json wraca do pustej listy JSON", async () => {
    const { tx, captured } = recordingTx([[CLIENT_LOCK, [[CLIENT_ID]]]]);
    await anonymizeClientData(tx, SALON_ID, CLIENT_ID);
    const update = captured.find((q) => q.sql.startsWith('update "treatment_history"'));
    expect(update?.sql).toContain(`"materials_json" = '[]'::jsonb`);
  });

  it("appointments: ten sam UPDATE zeruje wskazanie konta portalu (booked_by_user_id)", async () => {
    const { tx, captured } = recordingTx([[CLIENT_LOCK, [[CLIENT_ID]]]]);
    await anonymizeClientData(tx, SALON_ID, CLIENT_ID);
    const updates = captured.filter((q) => q.sql.startsWith('update "appointments"'));
    expect(updates).toHaveLength(1);
    expect(updates[0]!.sql).toMatch(/"booked_by_user_id" = (\$\d+|null)/);
    expect(updates[0]!.sql).toMatch(/"notes" = (\$\d+|null)/);
  });
});

describe("anonymizeClientData — kolejka usunięć u dostawcy SMS", () => {
  it("INSERT do sms_provider_deletions przed UPDATE notifications, po blokadach, zawężony do klienta i salonu", async () => {
    const { tx, captured } = recordingTx([
      [CLIENT_LOCK, [[CLIENT_ID]]],
      [/^INSERT INTO public\.sms_provider_deletions/, [["n-1"], ["n-2"]]],
    ]);
    const counts = await anonymizeClientData(tx, SALON_ID, CLIENT_ID);
    expect(counts.smsProviderDeletions).toBe(2);

    const statements = captured.map((q) => q.sql);
    const queue = statements.findIndex((s) => s.startsWith("INSERT INTO public.sms_provider_deletions"));
    const notificationsUpdate = statements.findIndex((s) => s.startsWith('update "notifications"'));
    expect(queue).toBeGreaterThan(2);
    expect(notificationsUpdate).toBeGreaterThan(queue);
    expect(statements[queue]).toContain("'client_deleted'");
    expect(statements[queue]).toContain("n.provider IN ('justsend', 'smsapi')");
    expect(statements[queue]).toContain("ON CONFLICT (notification_id) DO NOTHING");
    expect(captured[queue]!.params).toEqual([SALON_ID, CLIENT_ID]);
  });

  it("blokada powiadomień klienta (FOR UPDATE, kolejność created_at, id jak w retencji) przed INSERT do kolejki i po blokadzie wizyt", async () => {
    const { tx, captured } = recordingTx([[CLIENT_LOCK, [[CLIENT_ID]]]]);
    await anonymizeClientData(tx, SALON_ID, CLIENT_ID);

    const statements = captured.map((q) => q.sql);
    const locks = statements.map((s, i) => (NOTIFICATIONS_LOCK.test(s) ? i : -1)).filter((i) => i >= 0);
    expect(locks).toHaveLength(1);
    const lock = locks[0]!;
    const queue = statements.findIndex((s) => s.startsWith("INSERT INTO public.sms_provider_deletions"));
    expect(lock).toBeGreaterThan(statements.findIndex((s) => APPOINTMENTS_LOCK.test(s)));
    expect(lock).toBeLessThan(queue);
    expect(statements[lock]).toContain('"notifications"."client_id" = $1');
    expect(statements[lock]).toContain('"notifications"."salon_id" = $2');
    expect(statements[lock]).toContain('order by "notifications"."created_at", "notifications"."id"');
    expect(statements[lock]).not.toContain("skip locked");
    expect(captured[lock]!.params).toEqual([CLIENT_ID, SALON_ID]);
  });

  it("ta sama kolejność blokady powiadomień co w retencji 12 miesięcy (źródło modułu retencji)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const retention = readFileSync(join(__dirname, "../../src/lib/server/system/sms-retention.ts"), "utf8");
    expect(retention).toContain(".orderBy(notifications.createdAt, notifications.id)");
    const anonymize = readFileSync(join(__dirname, "../../src/lib/server/retention/anonymize-client.ts"), "utf8");
    expect(anonymize).toContain(".orderBy(notifications.createdAt, notifications.id)");
  });

  it("klient spoza salonu: nic nie trafia do kolejki", async () => {
    const { tx, captured } = recordingTx([]);
    await anonymizeClientData(tx, SALON_ID, CLIENT_ID);
    expect(captured.some((q) => q.sql.includes("sms_provider_deletions"))).toBe(false);
  });
});

describe("anonymizeClientData — rejestr zgód", () => {
  it("wycofuje tylko aktywne zgody klienta w salonie: źródło usuniecie_klienta, czas z bazy, bez konta", async () => {
    const { tx, captured } = recordingTx([
      [CLIENT_LOCK, [[CLIENT_ID]]],
      [/^update "client_consents"/, [["c-1"], ["c-2"]]],
    ]);
    const counts = await anonymizeClientData(tx, SALON_ID, CLIENT_ID);
    expect(counts.consents).toBe(2);
    const update = captured.find((q) => q.sql.startsWith('update "client_consents"'));
    expect(update?.sql).toContain('"withdrawn_at" = now()');
    expect(update?.sql).toContain('"withdrawn_by" = $2');
    expect(update?.sql).toContain('"client_consents"."withdrawn_at" is null');
    expect(update?.sql).toContain('"client_consents"."client_id" = $');
    expect(update?.sql).toContain('"client_consents"."salon_id" = $');
    expect(update?.params).toEqual(["usuniecie_klienta", null, CLIENT_ID, SALON_ID]);
  });
});

describe("lockClientForRemoval", () => {
  it("lock_timeout, klient, wizyty — i nic więcej; zwraca true", async () => {
    const { tx, captured } = recordingTx([[CLIENT_LOCK, [[CLIENT_ID]]]]);
    await expect(lockClientForRemoval(tx, SALON_ID, CLIENT_ID)).resolves.toBe(true);
    const statements = captured.map((q) => q.sql);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toMatch(/^set local lock_timeout = /);
    expect(statements[1]).toMatch(CLIENT_LOCK);
    expect(statements[2]).toMatch(APPOINTMENTS_LOCK);
  });

  it("klient spoza salonu: false, bez blokady wizyt", async () => {
    const { tx, captured } = recordingTx([]);
    await expect(lockClientForRemoval(tx, SALON_ID, CLIENT_ID)).resolves.toBe(false);
    expect(captured.some((q) => APPOINTMENTS_LOCK.test(q.sql))).toBe(false);
  });
});

describe("countClientRemovalBlockers", () => {
  const NOW = new Date("2026-11-24T10:00:00.000Z");

  it("jedno zapytanie po wizytach klienta w salonie: przyszłe nieodwołane i odwołane z wpłaconym zadatkiem", async () => {
    const { tx, captured } = recordingTx([[/from "appointments"/, [[3, 1]]]]);
    await expect(countClientRemovalBlockers(tx, SALON_ID, CLIENT_ID, NOW)).resolves.toEqual({
      futureAppointments: 3,
      depositsToRefund: 1,
    });
    expect(captured).toHaveLength(1);
    const { sql, params } = captured[0]!;
    expect(sql).not.toMatch(/for update/);
    expect(sql).toMatch(/"appointments"\."start_time" > \$\d+ and "appointments"\."status" <> \$\d+/);
    expect(sql).toMatch(/"appointments"\."status" = \$\d+ and "appointments"\."deposit_paid" = \$\d+/);
    expect(sql).toMatch(/"appointments"\."client_id" = \$\d+ and "appointments"\."salon_id" = \$\d+/);
    expect(params).toEqual(expect.arrayContaining(["cancelled", true, CLIENT_ID, SALON_ID]));
    // Termin porównywany z czasem aplikacji, zapisanym tak jak przy zapisie wizyty.
    expect(params).toContain(NOW.toISOString());
  });

  it("brak wizyt (pusty wynik) → zera", async () => {
    const { tx } = recordingTx([]);
    await expect(countClientRemovalBlockers(tx, SALON_ID, CLIENT_ID, NOW)).resolves.toEqual({
      futureAppointments: 0,
      depositsToRefund: 0,
    });
  });
});
