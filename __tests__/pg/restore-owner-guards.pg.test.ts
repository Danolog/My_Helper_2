/**
 * Odtworzenie kopii z bonami i zgodami (`vouchers_guard`, `voucher_events_guard`,
 * `client_consents_guard_update`, migracja 0042) na PRAWDZIWYM Postgresie.
 *
 * Dowody (każdy przypadek w wycofywanej transakcji):
 * a) rola migracji (właściciel tabel): bon opłacony i częściowo wykorzystany w jednym INSERT,
 *    zdarzenie bonu z czasem źródła, zgoda potwierdzona linkiem, zgoda wycofana i wiersz bez karty
 *    (kanał bez skrótu kontaktu) przechodzą — jak przy pg_restore --data-only;
 * b) to samo dla roli bez uprawnień administratora, która jest właścicielem tych tabel albo członkiem
 *    roli właściciela (jak myhelper_svc na Cloud SQL): CREATE ROLE i ALTER TABLE … OWNER TO;
 * c) rola aplikacji w kontekście salonu: te same wiersze → MHV01, MHV06, MHC01; bon oczekujący,
 *    zdarzenie z czasem transakcji i zgoda niepotwierdzona ze skrótem kontaktu przechodzą
 *    (odmowa pochodzi z wyzwalacza, nie z braku uprawnień);
 * d) reguły UPDATE bez zmian także dla właściciela: zmiana salda bez wykorzystania → MHV11,
 *    UPDATE zdarzenia → MHV07, zmiana treści dowodu zgody → MHC01.
 *
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/restore-owner-guards.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (0042).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown };

const RUN = randomUUID().slice(0, 8);
const OWNER_USER = `it-restore-${RUN}`;
const token43 = () => randomBytes(32).toString("base64url");
const TABLES = ["vouchers", "voucher_events", "client_consents"] as const;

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

/** Kod błędu kroku albo null (SAVEPOINT: błąd nie przerywa transakcji testu). */
async function failure(c: Conn, query: string, params?: unknown[]): Promise<unknown> {
  await c.unsafe("SAVEPOINT step");
  try {
    await c.unsafe(query, params);
    await c.unsafe("RELEASE SAVEPOINT step");
    return null;
  } catch (e) {
    await c.unsafe("ROLLBACK TO SAVEPOINT step");
    return (e as PgError).code;
  }
}

/** Ten sam krok rolą aplikacji w kontekście salonu (kod błędu albo null). */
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

/** Konto, salon i karta klienta w transakcji testu (rola migracji). */
async function seedTx(c: Conn): Promise<{ salonId: string; clientId: string }> {
  await c.unsafe(`INSERT INTO "user" (id, name, email) VALUES ($1, 'IT odtworzenie', $2)`, [OWNER_USER, `${OWNER_USER}@example.invalid`]);
  const [salon] = (await c.unsafe(`INSERT INTO salons (name, owner_id) VALUES ($1, $2) RETURNING id`, [
    `IT odtworzenie ${RUN}`,
    OWNER_USER,
  ])) as Array<{ id: string }>;
  const [client] = (await c.unsafe(
    `INSERT INTO clients (salon_id, first_name, last_name) VALUES ($1::uuid, 'Anna', 'Testowa') RETURNING id`,
    [salon!.id],
  )) as Array<{ id: string }>;
  return { salonId: salon!.id, clientId: client!.id };
}

const VOUCHER_COLUMNS = `salon_id, kind, title, code_hash, vat_kind, vat_rate, net_value_gr, initial_value_gr, balance_gr,
  buyer_name, buyer_email, status, ordered_at, payment_marked_at, payment_marked_by, valid_until, validity_months`;

/** Bon opłacony i częściowo wykorzystany, w stanie ze źródła (jeden INSERT, jak COPY pg_restore). */
const PAID_VOUCHER = `INSERT INTO vouchers (id, ${VOUCHER_COLUMNS})
  VALUES ($1::uuid, $2::uuid, 'amount', 'Bon 200 zł', $3, 'multi_purpose', '23', 16260, 20000, 5000,
          'Anna', 'kupujaca@example.invalid', 'active', now() - interval '3 days', now() - interval '2 days', 'u1',
          now() + interval '1 year', 12)`;

/** Bon oczekujący na wpłatę (jedyny stan nowego bonu dla roli aplikacji). */
const PENDING_VOUCHER = `INSERT INTO vouchers (id, ${VOUCHER_COLUMNS})
  VALUES ($1::uuid, $2::uuid, 'amount', 'Bon 200 zł', $3, 'multi_purpose', '23', 16260, 20000, 20000,
          'Anna', 'kupujaca@example.invalid', 'pending_payment', now(), NULL, NULL, NULL, 12)`;

/** Zdarzenie oznaczenia wpłaty; $3 = wiek zdarzenia (0 = czas transakcji). */
const EVENT = `INSERT INTO voucher_events (salon_id, voucher_id, kind, previous_value, new_value, actor_kind, actor_user_id, created_at)
  VALUES ($1::uuid, $2::uuid, 'payment_marked', 'pending_payment', 'active', 'staff', 'u1', now() - $3::interval)`;

const CONSENT_COLUMNS = `salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, contact_hash,
  granted_at, confirmed_at, confirmed_via, withdrawn_at, withdrawn_source`;

/** Zgoda potwierdzona linkiem dzień po udzieleniu (stan po UPDATE potwierdzenia w źródle). */
const CONFIRMED_CONSENT = `INSERT INTO client_consents (${CONSENT_COLUMNS})
  VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, $4,
          now() - interval '2 days', now() - interval '1 day', 'link', NULL, NULL)`;

/** Zgoda wycofana po usunięciu karty: bez karty i bez skrótu kontaktu (wyzerowane przez wyzwalacz w źródle). */
const ORPHAN_CONSENT = `INSERT INTO client_consents (${CONSENT_COLUMNS})
  VALUES ($1::uuid, NULL, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $2, NULL,
          now() - interval '2 days', now() - interval '1 day', 'link', now() - interval '12 hours', 'usuniecie_klienta')`;

/** Zgoda niepotwierdzona ze skrótem kontaktu (zapis rezerwacji: dozwolony dla roli aplikacji). */
const PENDING_CONSENT = `INSERT INTO client_consents (${CONSENT_COLUMNS})
  VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, $4,
          now(), NULL, NULL, NULL, NULL)`;

suite("odtworzenie kopii (0042): bony, zdarzenia bonów i zgody w stanie ze źródła", () => {
  /** Właściciel tabeli (albo jego członek): wiersze ze źródła przechodzą, reguły UPDATE zostają. */
  async function expectOwnerRestores(c: Conn, s: { salonId: string; clientId: string }): Promise<void> {
    const voucherId = randomUUID();
    expect(await failure(c, PAID_VOUCHER, [voucherId, s.salonId, token43()])).toBeNull();
    expect(await failure(c, EVENT, [s.salonId, voucherId, "2 days"])).toBeNull();
    expect(await failure(c, CONFIRMED_CONSENT, [s.salonId, s.clientId, token43(), token43()])).toBeNull();
    expect(await failure(c, ORPHAN_CONSENT, [s.salonId, token43()])).toBeNull();

    // Reguły zmiany wiersza dalej obowiązują właściciela.
    expect(await failure(c, `UPDATE vouchers SET balance_gr = 4000 WHERE id = $1::uuid`, [voucherId])).toBe("MHV11");
    expect(await failure(c, `UPDATE voucher_events SET new_value = 'x' WHERE voucher_id = $1::uuid`, [voucherId])).toBe("MHV07");
    expect(
      await failure(c, `UPDATE client_consents SET content_version = 'okienka.zgoda.v2' WHERE salon_id = $1::uuid AND client_id IS NOT NULL`, [s.salonId]),
    ).toBe("MHC01");
  }

  it("rola migracji (właściciel tabel): bon opłacony, zdarzenie z czasem źródła, zgoda potwierdzona i wycofana bez karty przechodzą", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      await expectOwnerRestores(c, s);
    });
  });

  it("właściciel tabel bez uprawnień administratora i członek jego roli: ta sama reguła; rola aplikacji nadal MHV01, MHV06, MHC01", async () => {
    const owner = `it_restore_${RUN}_owner`;
    const member = `it_restore_${RUN}_member`;
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      // Jak myhelper_svc na Cloud SQL: zwykła rola, właściciel tabel. Wszystko wycofywane razem z transakcją.
      await c.unsafe(`CREATE ROLE ${owner} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
      await c.unsafe(`CREATE ROLE ${member} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE IN ROLE ${owner}`);
      for (const t of TABLES) await c.unsafe(`ALTER TABLE ${t} OWNER TO ${owner}`);
      const [attrs] = (await c.unsafe(
        `SELECT bool_or(rolsuper) AS su, bool_or(rolbypassrls) AS bypass FROM pg_roles WHERE rolname IN ($1, $2)`,
        [owner, member],
      )) as Array<{ su: boolean; bypass: boolean }>;
      expect(attrs).toEqual({ su: false, bypass: false });

      for (const role of [owner, member]) {
        await c.unsafe(`SET LOCAL ROLE ${role}`);
        await expectOwnerRestores(c, s);
        await c.unsafe("RESET ROLE");
      }
      const voucherId = randomUUID();
      expect(await failure(c, PENDING_VOUCHER, [voucherId, s.salonId, token43()])).toBeNull();
      expect(await asApp(c, s.salonId, PAID_VOUCHER, [randomUUID(), s.salonId, token43()])).toBe("MHV01");
      expect(await asApp(c, s.salonId, EVENT, [s.salonId, voucherId, "2 days"])).toBe("MHV06");
      expect(await asApp(c, s.salonId, CONFIRMED_CONSENT, [s.salonId, s.clientId, token43(), token43()])).toBe("MHC01");
    });
  });

  it("rola aplikacji: bon opłacony → MHV01, zdarzenie z czasem źródła → MHV06, zgoda potwierdzona i wiersz bez skrótu kontaktu → MHC01; zapisy aplikacji przechodzą", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const voucherId = randomUUID();
      // Zapisy, które aplikacja robi na co dzień: odmowy niżej pochodzą z wyzwalacza, nie z uprawnień ani RLS.
      expect(await asApp(c, s.salonId, PENDING_VOUCHER, [voucherId, s.salonId, token43()])).toBeNull();
      expect(await asApp(c, s.salonId, EVENT, [s.salonId, voucherId, "0 seconds"])).toBeNull();
      expect(await asApp(c, s.salonId, PENDING_CONSENT, [s.salonId, s.clientId, token43(), token43()])).toBeNull();

      expect(await asApp(c, s.salonId, PAID_VOUCHER, [randomUUID(), s.salonId, token43()])).toBe("MHV01");
      expect(await asApp(c, s.salonId, EVENT, [s.salonId, voucherId, "2 days"])).toBe("MHV06");
      expect(await asApp(c, s.salonId, EVENT, [s.salonId, voucherId, "-1 minute"])).toBe("MHV06");
      expect(await asApp(c, s.salonId, CONFIRMED_CONSENT, [s.salonId, s.clientId, token43(), token43()])).toBe("MHC01");
      expect(await asApp(c, s.salonId, ORPHAN_CONSENT, [s.salonId, token43()])).toBe("MHC01");
    });
  });

  it("migracja 0042: wyzwalacze włączone, reguła właściciela w funkcjach, rola aplikacji poza rolą właściciela tabel", async () => {
    await inRolledBackTx(async (c) => {
      const rows = (await c.unsafe(
        `SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
         WHERE ns.nspname = 'public' AND NOT p.prosecdef
           AND p.proname IN ('vouchers_guard', 'voucher_events_guard', 'client_consents_guard_update')
           AND p.prosrc LIKE '%pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), ''MEMBER'')%'
         ORDER BY 1`,
      )) as Array<{ f: string }>;
      expect(rows.map((r) => r.f)).toEqual(["client_consents_guard_update", "voucher_events_guard", "vouchers_guard"]);
      const enabled = (await c.unsafe(
        `SELECT count(*)::int AS n FROM pg_trigger
         WHERE tgname IN ('vouchers_guard', 'voucher_events_guard', 'client_consents_guard_update') AND tgenabled = 'O'`,
      )) as Array<{ n: number }>;
      expect(enabled).toEqual([{ n: 3 }]);
      for (const t of TABLES) {
        const [m] = (await c.unsafe(
          `SELECT pg_has_role($1, (SELECT relowner FROM pg_class WHERE oid = $2::regclass), 'MEMBER') AS m`,
          [APP_ROLE, `public.${t}`],
        )) as Array<{ m: boolean }>;
        expect(m, t).toEqual({ m: false });
      }
    });
  });
});
