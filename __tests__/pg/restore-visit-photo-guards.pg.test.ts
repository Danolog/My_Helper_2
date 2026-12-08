/**
 * Odtworzenie kopii ze zdjęciami wizyt (`visit_photo_consent_guard`, wyzwalacze
 * `visit_photos_consent_guard` i `gallery_photos_consent_guard`, migracja 0045) na PRAWDZIWYM Postgresie.
 *
 * Dowody (każdy przypadek w wycofywanej transakcji):
 * a) rola migracji (właściciel tabel): zdjęcie udostępnione i wpis galerii ze zdjęcia wstawione przed
 *    swoimi zgodami przechodzą — jak przy pg_restore --data-only, gdy visit_photos i gallery_photos
 *    trafią do strumienia przed client_consents;
 * b) to samo dla roli bez uprawnień administratora, która jest właścicielem tych tabel albo członkiem
 *    roli właściciela (jak myhelper_svc na Cloud SQL): CREATE ROLE i ALTER TABLE … OWNER TO;
 * c) rola aplikacji w kontekście salonu: te same wiersze → MHC03; zdjęcie czekające na zgodę i wpis
 *    galerii ze zdjęcia z aktywną zgodą na galerię przechodzą (odmowa pochodzi z wyzwalacza, nie z braku
 *    uprawnień);
 * d) reguły UPDATE bez zmian także dla właściciela: stan gotowy bez zgody → MHC03, zmiana powiązania
 *    i adresu kopii we wpisie galerii → MHC03;
 * e) migracja 0045: wyzwalacze włączone, reguła właściciela przy INSERT w funkcji, rola aplikacji poza
 *    rolą właściciela obu tabel.
 *
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/restore-visit-photo-guards.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (0045).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown };
type Seed = { salonId: string; clientId: string };

const RUN = randomUUID().slice(0, 8);
const OWNER_USER = `it-restore-photo-${RUN}`;
const HASH = "0123456789abcdef".repeat(4);
const token43 = () => randomBytes(32).toString("base64url");
/** Tabele, których właściciela zmienia przypadek (b): obie tabele wyzwalacza i rejestr zgód, który czytają reguły UPDATE. */
const TABLES = ["visit_photos", "gallery_photos", "client_consents"] as const;

afterAll(async () => {
  await h?.end();
});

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
async function seedTx(c: Conn): Promise<Seed> {
  await c.unsafe(`INSERT INTO "user" (id, name, email) VALUES ($1, 'IT odtworzenie zdjęć', $2)`, [OWNER_USER, `${OWNER_USER}@example.invalid`]);
  const [salon] = (await c.unsafe(`INSERT INTO salons (name, owner_id) VALUES ($1, $2) RETURNING id`, [
    `IT odtworzenie zdjęć ${RUN}`,
    OWNER_USER,
  ])) as Array<{ id: string }>;
  const [client] = (await c.unsafe(
    `INSERT INTO clients (salon_id, first_name, last_name) VALUES ($1::uuid, 'Anna', 'Testowa') RETURNING id`,
    [salon!.id],
  )) as Array<{ id: string }>;
  return { salonId: salon!.id, clientId: client!.id };
}

const PHOTO_COLUMNS = `id, salon_id, client_id, object_name, content_hash, client_email_hash, consent_link_issued_by,
  consent_link_attested_at, consent_link_statement_version, adult_confirmed_by, adult_confirmed_at, health_confirmed_by,
  health_confirmed_at, status, shared_at`;

/** Zdjęcie udostępnione w stanie ze źródła (jeden INSERT, jak COPY pg_restore), bez zgody w bazie. */
const SHARED_PHOTO = `INSERT INTO visit_photos (${PHOTO_COLUMNS})
  VALUES ($1::uuid, $2::uuid, $3::uuid, $5, '${HASH}', $4, 'u1', now() - interval '3 days',
          '${PHOTO_RECIPIENT_STATEMENT_VERSION}', 'u1', now() - interval '3 days', 'u1', now() - interval '3 days',
          'udostepniony', now() - interval '2 days')`;

/** Zdjęcie czekające na zgodę (stan, w którym aplikacja dodaje zdjęcie). */
const PENDING_PHOTO = `INSERT INTO visit_photos (id, salon_id, client_id, object_name, content_hash, client_email_hash,
                                                consent_link_issued_by, consent_link_attested_at, consent_link_statement_version)
  VALUES ($1::uuid, $2::uuid, $3::uuid, $5, '${HASH}', $4, 'u1', now(), '${PHOTO_RECIPIENT_STATEMENT_VERSION}')`;

/** Wpis galerii ze zdjęcia wizyty z kopią z folderu salonu; $3 = adres kopii. */
const GALLERY = `INSERT INTO gallery_photos (salon_id, visit_photo_id, after_photo_url) VALUES ($1::uuid, $2::uuid, $3)`;
/** Nazwa obiektu w prywatnym zasobniku z prefiksem salonu (visit_photos_object_name_format). */
const objectOf = (salonId: string) => `${salonId}/${randomUUID()}.jpg`;
const copyOf = (salonId: string) => `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`;

/** Aktywna zgoda klientki z linku zdjęcia (dowód przepisany z wiersza zdjęcia), rolą migracji. */
async function grant(c: Conn, s: Seed, photoId: string, purpose: "zdjecie_social" | "zdjecie_galeria"): Promise<void> {
  await c.unsafe(
    `INSERT INTO client_consents (salon_id, client_id, purpose, source, content_version, unsubscribe_token, confirmed_at, visit_photo_id,
                                  photo_hash, channel, contact_hash, link_issued_by, link_attested_at, link_statement_version)
     SELECT $1::uuid, $2::uuid, $3, 'link_zdjecia', $3 || '.link.v1', $4, now(), vp.id, vp.content_hash,
            'email', vp.client_email_hash, vp.consent_link_issued_by, vp.consent_link_attested_at, vp.consent_link_statement_version
     FROM visit_photos vp WHERE vp.id = $5::uuid`,
    [s.salonId, s.clientId, purpose, token43(), photoId],
  );
}

suite("odtworzenie kopii (0045): zdjęcia wizyt i wpisy galerii w stanie ze źródła", () => {
  /** Właściciel tabeli (albo jego członek): wiersze ze źródła przechodzą, reguły UPDATE zostają. */
  async function expectOwnerRestores(c: Conn, s: Seed): Promise<void> {
    const photoId = randomUUID();
    // Kolejność jak w strumieniu, w którym zdjęcie i galeria wyprzedzają rejestr zgód.
    expect(await failure(c, SHARED_PHOTO, [photoId, s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBeNull();
    expect(await failure(c, GALLERY, [s.salonId, photoId, copyOf(s.salonId)])).toBeNull();

    // Reguły zmiany wiersza dalej obowiązują właściciela.
    const other = randomUUID();
    expect(await failure(c, PENDING_PHOTO, [other, s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBeNull();
    expect(
      await failure(
        c,
        `UPDATE visit_photos SET adult_confirmed_by = 'u1', adult_confirmed_at = now(), health_confirmed_by = 'u1', health_confirmed_at = now(),
           status = 'gotowy' WHERE id = $1::uuid`,
        [other],
      ),
    ).toBe("MHC03");
    expect(await failure(c, `UPDATE gallery_photos SET visit_photo_id = NULL WHERE visit_photo_id = $1::uuid`, [photoId])).toBe("MHC03");
    expect(
      await failure(c, `UPDATE gallery_photos SET after_photo_url = $2 WHERE visit_photo_id = $1::uuid`, [photoId, copyOf(s.salonId)]),
    ).toBe("MHC03");
  }

  it("rola migracji (właściciel tabel): zdjęcie udostępnione i wpis galerii bez zgód w bazie przechodzą; reguły UPDATE zostają", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      await expectOwnerRestores(c, s);
    });
  });

  it("właściciel tabel bez uprawnień administratora i członek jego roli: ta sama reguła; rola aplikacji nadal MHC03", async () => {
    const owner = `it_restore_photo_${RUN}_owner`;
    const member = `it_restore_photo_${RUN}_member`;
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
      const pending = randomUUID();
      expect(await failure(c, PENDING_PHOTO, [pending, s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBeNull();
      expect(await asApp(c, s.salonId, SHARED_PHOTO, [randomUUID(), s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBe("MHC03");
      expect(await asApp(c, s.salonId, GALLERY, [s.salonId, pending, copyOf(s.salonId)])).toBe("MHC03");
    });
  });

  it("rola aplikacji: zdjęcie udostępnione i wpis galerii bez zgody → MHC03; zdjęcie czekające na zgodę i wpis ze zgodą przechodzą", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const photoId = randomUUID();
      // Zapisy, które aplikacja robi na co dzień: odmowy niżej pochodzą z wyzwalacza, nie z uprawnień ani RLS.
      expect(await asApp(c, s.salonId, PENDING_PHOTO, [photoId, s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBeNull();
      expect(await asApp(c, s.salonId, SHARED_PHOTO, [randomUUID(), s.salonId, s.clientId, token43(), objectOf(s.salonId)])).toBe("MHC03");
      expect(await asApp(c, s.salonId, GALLERY, [s.salonId, photoId, copyOf(s.salonId)])).toBe("MHC03");
      // Zgoda tylko na social nie otwiera galerii.
      await grant(c, s, photoId, "zdjecie_social");
      expect(await asApp(c, s.salonId, GALLERY, [s.salonId, photoId, copyOf(s.salonId)])).toBe("MHC03");
      await grant(c, s, photoId, "zdjecie_galeria");
      expect(await asApp(c, s.salonId, GALLERY, [s.salonId, photoId, copyOf(s.salonId)])).toBeNull();
    });
  });

  it("migracja 0045: wyzwalacze włączone, reguła właściciela przy INSERT w funkcji, rola aplikacji poza rolą właściciela tabel", async () => {
    await inRolledBackTx(async (c) => {
      const rows = (await c.unsafe(
        `SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
         WHERE ns.nspname = 'public' AND NOT p.prosecdef AND p.proname = 'visit_photo_consent_guard'
           AND p.prosrc LIKE '%IF TG_OP = ''INSERT''%pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), ''MEMBER'')%'`,
      )) as Array<{ f: string }>;
      expect(rows.map((r) => r.f)).toEqual(["visit_photo_consent_guard"]);
      const enabled = (await c.unsafe(
        `SELECT count(*)::int AS n FROM pg_trigger
         WHERE tgname IN ('visit_photos_consent_guard', 'gallery_photos_consent_guard') AND tgenabled = 'O'`,
      )) as Array<{ n: number }>;
      expect(enabled).toEqual([{ n: 2 }]);
      for (const t of ["visit_photos", "gallery_photos"]) {
        const [m] = (await c.unsafe(
          `SELECT pg_has_role($1, (SELECT relowner FROM pg_class WHERE oid = $2::regclass), 'MEMBER') AS m`,
          [APP_ROLE, `public.${t}`],
        )) as Array<{ m: boolean }>;
        expect(m, t).toEqual({ m: false });
      }
    });
  });
});
