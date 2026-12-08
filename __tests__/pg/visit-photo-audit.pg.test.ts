/**
 * Ślad zdjęć wizyt i zgód (`visit_photo_audit_events`, migracja 0041) na PRAWDZIWYM Postgresie:
 * 365 dni bez możliwości skrócenia.
 *
 * Dowody:
 * a) wyzwalacz, rolą migracji (właściciel tabel) w wycofywanej transakcji: UPDATE → MHA02,
 *    DELETE wpisu młodszego niż 365 dni → MHA02, wpis z czasem innym niż czas transakcji → MHA01;
 * b) rola aplikacji w kontekście salonu: INSERT tak, UPDATE i DELETE → 42501 (brak uprawnienia);
 * c) CHECK-i: wersja oświadczenia dokładnie przy `created` i `consent_link_issued`, skrót
 *    odbiorcy tylko przy wydaniu linku;
 * d) retencja `cleanupExpiredVisitPhotoAudit`: wpis starszy niż 365 dni (wstawiony z pominięciem
 *    wyzwalacza w zatwierdzonej transakcji) znika, wpis o dzień młodszy od granicy zostaje.
 *
 * Retencja działa na całej bazie i zatwierdza zmiany: asercje tylko dla id utworzonych przez test.
 * Młodszych wpisów testu nie da się usunąć (o to chodzi), zostają w bazie CI bez kluczy obcych.
 *
 * Mocki: logger; `dbSystem` → pula testu (rola migracji, jak pula systemowa).
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/visit-photo-audit.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (0041).
 */
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { visitPhotoAuditEvents } from "@/lib/schema";
import { cleanupExpiredVisitPhotoAudit } from "@/lib/server/system";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; constraint_name?: unknown };

const RUN = randomUUID().slice(0, 8);
const ACTOR = `it-vpaudit-${RUN}`;
const RECIPIENT_HASH = "a".repeat(43);

async function inRolledBackTx(fn: (c: Conn) => Promise<void>): Promise<void> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  try {
    await c.unsafe("BEGIN");
    await fn(c);
  } finally {
    await c.unsafe("ROLLBACK");
    c.release();
  }
}

async function failure(c: Conn, query: string, params?: unknown[]): Promise<PgError | null> {
  await c.unsafe("SAVEPOINT step");
  try {
    await c.unsafe(query, params);
    await c.unsafe("RELEASE SAVEPOINT step");
    return null;
  } catch (e) {
    await c.unsafe("ROLLBACK TO SAVEPOINT step");
    return e as PgError;
  }
}

/** Ten sam krok rolą aplikacji w kontekście salonu (SAVEPOINT; kod błędu albo null). */
async function asApp(c: Conn, salonId: string, query: string, params?: unknown[]): Promise<unknown> {
  await c.unsafe("SAVEPOINT app");
  try {
    await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [salonId]);
    await c.unsafe(query, params);
    await c.unsafe("RESET ROLE");
    await c.unsafe("RELEASE SAVEPOINT app");
    return null;
  } catch (e) {
    await c.unsafe("ROLLBACK TO SAVEPOINT app");
    await c.unsafe("RESET ROLE");
    return (e as PgError).code;
  }
}

const INSERT = `INSERT INTO visit_photo_audit_events (salon_id, photo_id, event, actor_user_id, reason, statement_version, recipient_hash)
  VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7) RETURNING id`;

async function insertRow(
  c: Conn,
  row: { salonId?: string; event?: string; reason?: string | null; version?: string | null; recipientHash?: string | null } = {},
): Promise<string> {
  const [inserted] = (await c.unsafe(INSERT, [
    row.salonId ?? randomUUID(),
    randomUUID(),
    row.event ?? "visit_photo.read",
    ACTOR,
    row.reason ?? null,
    row.version ?? null,
    row.recipientHash ?? null,
  ])) as Array<{ id: string }>;
  return inserted!.id;
}

const tryInsert = (c: Conn, row: { event: string; version?: string | null; recipientHash?: string | null; reason?: string | null }) =>
  failure(c, INSERT, [randomUUID(), randomUUID(), row.event, ACTOR, row.reason ?? null, row.version ?? null, row.recipientHash ?? null]);

suite("visit_photo_audit_events (0041): wyzwalacz i uprawnienia", () => {
  it("rola migracji: UPDATE → MHA02, DELETE młodego wpisu → MHA02, czas wpisu ≠ czas transakcji → MHA01", async () => {
    await inRolledBackTx(async (c) => {
      const id = await insertRow(c);
      expect((await failure(c, `UPDATE visit_photo_audit_events SET reason = 'x' WHERE id = $1::uuid`, [id]))?.code).toBe("MHA02");
      expect((await failure(c, `DELETE FROM visit_photo_audit_events WHERE id = $1::uuid`, [id]))?.code).toBe("MHA02");
      // Antydatowanie (i wpis z przyszłości) odrzucone: wiek wpisu zawsze liczony od faktycznego zapisu.
      const back = await failure(
        c,
        `INSERT INTO visit_photo_audit_events (salon_id, photo_id, event, actor_user_id, created_at)
         VALUES ($1::uuid, $2::uuid, 'visit_photo.read', $3, now() - interval '400 days')`,
        [randomUUID(), randomUUID(), ACTOR],
      );
      expect(back?.code).toBe("MHA01");
      const ahead = await failure(
        c,
        `INSERT INTO visit_photo_audit_events (salon_id, photo_id, event, actor_user_id, created_at)
         VALUES ($1::uuid, $2::uuid, 'visit_photo.read', $3, now() + interval '1 minute')`,
        [randomUUID(), randomUUID(), ACTOR],
      );
      expect(ahead?.code).toBe("MHA01");
      const left = (await c.unsafe(`SELECT count(*)::int AS n FROM visit_photo_audit_events WHERE id = $1::uuid`, [id])) as Array<{ n: number }>;
      expect(left).toEqual([{ n: 1 }]);
    });
  });

  it("rola aplikacji: INSERT w swoim salonie tak, w cudzym 42501 (RLS); UPDATE, DELETE i TRUNCATE → 42501", async () => {
    await inRolledBackTx(async (c) => {
      const salonId = randomUUID();
      expect(
        await asApp(c, salonId, INSERT, [salonId, randomUUID(), "visit_photo.read", ACTOR, null, null, null]),
      ).toBeNull();
      const id = await insertRow(c, { salonId });
      expect(await asApp(c, salonId, `UPDATE visit_photo_audit_events SET reason = 'x' WHERE id = $1::uuid`, [id])).toBe("42501");
      expect(await asApp(c, salonId, `DELETE FROM visit_photo_audit_events WHERE id = $1::uuid`, [id])).toBe("42501");
      expect(await asApp(c, salonId, `TRUNCATE visit_photo_audit_events`)).toBe("42501");
      // Wpis innego salonu w kontekście salonu A: polityka RLS (42501 z WITH CHECK).
      expect(await asApp(c, salonId, INSERT, [randomUUID(), randomUUID(), "visit_photo.read", ACTOR, null, null, null])).toBe("42501");
    });
  });

  it.each([
    ["dodanie bez wersji oświadczenia", { event: "visit_photo.created" }, "visit_photo_audit_events_statement_version"],
    ["wydanie linku bez wersji oświadczenia", { event: "visit_photo.consent_link_issued" }, "visit_photo_audit_events_statement_version"],
    ["odczyt z wersją oświadczenia", { event: "visit_photo.read", version: "zdjecie.dodanie.v1" }, "visit_photo_audit_events_statement_version"],
    ["wersja spoza wzorca", { event: "visit_photo.created", version: "Zła wersja" }, "visit_photo_audit_events_statement_version"],
    ["skrót odbiorcy przy dodaniu", { event: "visit_photo.created", version: "zdjecie.dodanie.v1", recipientHash: RECIPIENT_HASH }, "visit_photo_audit_events_recipient_hash_format"],
    ["skrót odbiorcy złego kształtu", { event: "visit_photo.consent_link_issued", version: "zdjecie.adres.v1", recipientHash: "x" }, "visit_photo_audit_events_recipient_hash_format"],
    ["zdarzenie spoza listy", { event: "visit_photo.edited" }, "visit_photo_audit_events_event_valid"],
    ["powód dłuższy niż 200 znaków", { event: "visit_photo.read", reason: "x".repeat(201) }, "visit_photo_audit_events_reason_length"],
  ])("CHECK: %s → odmowa", async (_name, row, constraint) => {
    await inRolledBackTx(async (c) => {
      expect((await tryInsert(c, row))?.constraint_name).toBe(constraint);
    });
  });

  it("CHECK: poprawne wpisy dodania i wydania linku przechodzą", async () => {
    await inRolledBackTx(async (c) => {
      expect(await tryInsert(c, { event: "visit_photo.created", version: "zdjecie.dodanie.v1", reason: "basis:klientka;no_health" })).toBeNull();
      expect(
        await tryInsert(c, { event: "visit_photo.consent_link_issued", version: "zdjecie.adres.v1", recipientHash: RECIPIENT_HASH, reason: "channel:email" }),
      ).toBeNull();
    });
  });
});

suite("visit_photo_audit_events (0041): retencja 365 dni", () => {
  it("wpis starszy niż 365 dni znika, wpis o dzień młodszy od granicy zostaje", async () => {
    // Antydatowane wpisy tylko z pominięciem wyzwalacza, rolą migracji, w zatwierdzonej transakcji.
    const [oldId, youngId] = await h!.db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE visit_photo_audit_events DISABLE TRIGGER visit_photo_audit_events_guard`);
      const rows = await tx
        .insert(visitPhotoAuditEvents)
        .values([
          { salonId: randomUUID(), photoId: randomUUID(), event: "visit_photo.read", actorUserId: ACTOR, createdAt: sql`now() - interval '366 days'` as unknown as Date },
          { salonId: randomUUID(), photoId: randomUUID(), event: "visit_photo.read", actorUserId: ACTOR, createdAt: sql`now() - interval '364 days'` as unknown as Date },
        ])
        .returning({ id: visitPhotoAuditEvents.id });
      await tx.execute(sql`ALTER TABLE visit_photo_audit_events ENABLE TRIGGER visit_photo_audit_events_guard`);
      return rows.map((r) => r.id);
    });
    const ids = [oldId!, youngId!];

    // Wyzwalacz włączony z powrotem: młodszego wpisu nie usunie nawet właściciel tabel.
    await expect(h!.observer.unsafe(`DELETE FROM visit_photo_audit_events WHERE id = $1::uuid`, [youngId!])).rejects.toMatchObject({ code: "MHA02" });

    const result = await cleanupExpiredVisitPhotoAudit();
    expect(result.complete).toBe(true);
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    const left = await h!.db.select({ id: visitPhotoAuditEvents.id }).from(visitPhotoAuditEvents).where(inArray(visitPhotoAuditEvents.id, ids));
    expect(left.map((r) => r.id)).toEqual([youngId]);

    // Drugi przebieg nie dotyka młodego wpisu.
    await cleanupExpiredVisitPhotoAudit();
    const again = await h!.db.select({ id: visitPhotoAuditEvents.id }).from(visitPhotoAuditEvents).where(inArray(visitPhotoAuditEvents.id, ids));
    expect(again.map((r) => r.id)).toEqual([youngId]);
  });
});
