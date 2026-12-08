/**
 * Ślad zdjęć wizyt i zgód (`visit_photo_audit_events`, migracja 0041) na PRAWDZIWYM Postgresie:
 * 365 dni bez możliwości skrócenia.
 *
 * Dowody:
 * a) wyzwalacz, rolą migracji (właściciel tabel) w wycofywanej transakcji: UPDATE → MHA02,
 *    DELETE wpisu młodszego niż 365 dni (świeżego i sprzed 10 dni) → MHA02, wpis z czasem źródła
 *    (sprzed 400 dni, jak przy odtwarzaniu kopii) przechodzi;
 * a2) to samo dla roli bez uprawnień administratora, która jest właścicielem tabeli albo członkiem
 *    roli właściciela (jak myhelper_svc na Cloud SQL): CREATE ROLE i ALTER TABLE … OWNER TO
 *    w wycofywanej transakcji;
 * b) rola aplikacji w kontekście salonu: wpis z czasem innym niż czas transakcji → MHA01, INSERT
 *    w swoim salonie tak, UPDATE i DELETE → 42501 (brak uprawnienia);
 * c) CHECK-i: wersja oświadczenia dokładnie przy `created` i `consent_link_issued`, skrót
 *    odbiorcy tylko przy wydaniu linku;
 * d) retencja `cleanupExpiredVisitPhotoAudit`: wpis starszy niż 365 dni (wstawiony przez właściciela
 *    tabeli z czasem źródła, w zatwierdzonej transakcji) znika, wpis o dzień młodszy od granicy
 *    zostaje; wyłączony wyzwalacz (DISABLE TRIGGER w wycofywanej transakcji) → retencja odmawia
 *    bez DELETE.
 *
 * Retencja działa na całej bazie i zatwierdza zmiany: asercje tylko dla id utworzonych przez test.
 * Młodszych wpisów testu nie da się usunąć (o to chodzi), zostają w bazie CI bez kluczy obcych.
 *
 * Mocki: logger; `dbSystem` → pula testu (rola migracji, jak pula systemowa) albo transakcja testu
 * (przypadek z wyłączonym wyzwalaczem: retencja w punkcie zapisu tej transakcji).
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
/** Transakcja testu podstawiona za pulę systemową (retencja działa wtedy w jej punkcie zapisu). */
const sys = vi.hoisted(() => ({ override: null as unknown }));
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return sys.override ?? h.db;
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
  /** Wpis z czasem źródła (jak przy odtwarzaniu kopii); id albo błąd. */
  const BACKDATED = `INSERT INTO visit_photo_audit_events (salon_id, photo_id, event, actor_user_id, created_at)
    VALUES ($1::uuid, $2::uuid, 'visit_photo.read', $3, now() - $4::interval) RETURNING id`;

  /** Właściciel tabeli (albo jego członek): wpis z czasem źródła tak; UPDATE i DELETE młodego wpisu → MHA02. */
  async function expectOwnerRule(c: Conn): Promise<void> {
    const id = await insertRow(c);
    expect((await failure(c, `UPDATE visit_photo_audit_events SET reason = 'x' WHERE id = $1::uuid`, [id]))?.code).toBe("MHA02");
    expect((await failure(c, `DELETE FROM visit_photo_audit_events WHERE id = $1::uuid`, [id]))?.code).toBe("MHA02");
    // Czas źródła sprzed 400 dni (odtworzenie kopii) przechodzi.
    expect(await failure(c, BACKDATED, [randomUUID(), randomUUID(), ACTOR, "400 days"])).toBeNull();
    // Wpis sprzed 10 dni: wstawiony z czasem źródła, ale nadal nieusuwalny i niezmienny.
    const [tenDays] = (await c.unsafe(BACKDATED, [randomUUID(), randomUUID(), ACTOR, "10 days"])) as Array<{ id: string }>;
    expect((await failure(c, `DELETE FROM visit_photo_audit_events WHERE id = $1::uuid`, [tenDays!.id]))?.code).toBe("MHA02");
    expect((await failure(c, `UPDATE visit_photo_audit_events SET reason = 'x' WHERE id = $1::uuid`, [tenDays!.id]))?.code).toBe("MHA02");
    const left = (await c.unsafe(`SELECT count(*)::int AS n FROM visit_photo_audit_events WHERE id IN ($1::uuid, $2::uuid)`, [id, tenDays!.id])) as Array<{ n: number }>;
    expect(left).toEqual([{ n: 2 }]);
  }

  it("rola migracji (właściciel tabel): czas źródła tak; UPDATE → MHA02, DELETE wpisu młodszego niż 365 dni → MHA02", async () => {
    await inRolledBackTx(expectOwnerRule);
  });

  it("właściciel tabeli bez uprawnień administratora i członek jego roli: ta sama reguła; rola aplikacji nadal MHA01", async () => {
    const owner = `it_vpaudit_${RUN}_owner`;
    const member = `it_vpaudit_${RUN}_member`;
    await inRolledBackTx(async (c) => {
      // Jak myhelper_svc na Cloud SQL: zwykła rola, właściciel tabeli. Wszystko wycofywane razem z transakcją.
      await c.unsafe(`CREATE ROLE ${owner} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
      await c.unsafe(`CREATE ROLE ${member} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE IN ROLE ${owner}`);
      await c.unsafe(`ALTER TABLE visit_photo_audit_events OWNER TO ${owner}`);
      const [attrs] = (await c.unsafe(
        `SELECT bool_or(rolsuper) AS su, bool_or(rolbypassrls) AS bypass FROM pg_roles WHERE rolname IN ($1, $2)`,
        [owner, member],
      )) as Array<{ su: boolean; bypass: boolean }>;
      expect(attrs).toEqual({ su: false, bypass: false });

      for (const role of [owner, member]) {
        await c.unsafe(`SET LOCAL ROLE ${role}`);
        await expectOwnerRule(c);
        await c.unsafe("RESET ROLE");
      }
      const salonId = randomUUID();
      expect(await asApp(c, salonId, BACKDATED, [salonId, randomUUID(), ACTOR, "400 days"])).toBe("MHA01");
    });
  });

  it("rola aplikacji: czas ≠ czas transakcji → MHA01; INSERT w swoim salonie tak, w cudzym 42501 (RLS); UPDATE, DELETE i TRUNCATE → 42501", async () => {
    await inRolledBackTx(async (c) => {
      const salonId = randomUUID();
      // Antydatowanie (i wpis z przyszłości) odrzucone: wiek wpisu zawsze liczony od faktycznego zapisu.
      expect(await asApp(c, salonId, BACKDATED, [salonId, randomUUID(), ACTOR, "400 days"])).toBe("MHA01");
      expect(await asApp(c, salonId, BACKDATED, [salonId, randomUUID(), ACTOR, "-1 minute"])).toBe("MHA01");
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
    // Wpisy z czasem źródła wstawia właściciel tabel (rola migracji), bez wyłączania wyzwalacza.
    const [oldId, youngId] = await h!.db.transaction(async (tx) => {
      const rows = await tx
        .insert(visitPhotoAuditEvents)
        .values([
          { salonId: randomUUID(), photoId: randomUUID(), event: "visit_photo.read", actorUserId: ACTOR, createdAt: sql`now() - interval '366 days'` as unknown as Date },
          { salonId: randomUUID(), photoId: randomUUID(), event: "visit_photo.read", actorUserId: ACTOR, createdAt: sql`now() - interval '364 days'` as unknown as Date },
        ])
        .returning({ id: visitPhotoAuditEvents.id });
      return rows.map((r) => r.id);
    });
    const ids = [oldId!, youngId!];

    // Młodszego wpisu nie usuwa żaden DELETE, także właściciela tabel.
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

  it("wyzwalacz wyłączony → retencja odmawia (VISIT_PHOTO_AUDIT_GUARD_OFF) bez DELETE; potem ENABLE i wycofanie", async () => {
    const rollback = new Error("rollback");
    await expect(
      h!.db.transaction(async (tx) => {
        const [old] = await tx
          .insert(visitPhotoAuditEvents)
          .values({ salonId: randomUUID(), photoId: randomUUID(), event: "visit_photo.read", actorUserId: ACTOR, createdAt: sql`now() - interval '400 days'` as unknown as Date })
          .returning({ id: visitPhotoAuditEvents.id });
        await tx.execute(sql`ALTER TABLE visit_photo_audit_events DISABLE TRIGGER visit_photo_audit_events_guard`);
        sys.override = tx;
        try {
          await expect(cleanupExpiredVisitPhotoAudit()).rejects.toMatchObject({ code: "VISIT_PHOTO_AUDIT_GUARD_OFF" });
        } finally {
          sys.override = null;
        }
        // Wpis starszy niż 365 dni nadal jest: retencja nic nie usunęła.
        const still = await tx.select({ id: visitPhotoAuditEvents.id }).from(visitPhotoAuditEvents).where(inArray(visitPhotoAuditEvents.id, [old!.id]));
        expect(still).toHaveLength(1);
        await tx.execute(sql`ALTER TABLE visit_photo_audit_events ENABLE TRIGGER visit_photo_audit_events_guard`);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    const [state] = (await h!.observer.unsafe(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.visit_photo_audit_events'::regclass AND tgname = 'visit_photo_audit_events_guard'`,
    )) as Array<{ tgenabled: string }>;
    expect(state).toEqual({ tgenabled: "O" });
  });
});
