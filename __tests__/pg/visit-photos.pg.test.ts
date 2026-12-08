/**
 * Zdjęcia wizyt (`visit_photos`, migracja 0036) na PRAWDZIWYM Postgresie:
 * 1. CHECK-i (23514): nazwa obiektu tylko z prefiksem własnego salonu, skrót SHA-256 w hex,
 *    status z listy, „gotowy” tylko z obiema deklaracjami personelu, deklaracje parami,
 *    podpis ze źródłem i do 2200 znaków, „udostepniony” z datą udostępnienia; nazwa unikalna (23505);
 * 2. gallery_photos.visit_photo_id: złożony klucz obcy — zdjęcie wizyty innego salonu → 23503
 *    (od 0038 rolę aplikacji wcześniej odrzuca wyzwalacz zgód, MHC03; od 0045 INSERT właściciela
 *    tabeli przechodzi wyzwalacz i odrzuca go klucz obcy),
 *    drugi wpis galerii z tym samym zdjęciem → 23505, usunięcie zdjęcia wizyty usuwa wpis galerii;
 * 3. powiązania: usunięcie karty albo wizyty, która ma zdjęcie → 23503 (NO ACTION; najpierw
 *    usunięcie zdjęcia), po usunięciu zdjęcia oba DELETE przechodzą; usunięcie pracownika zeruje
 *    employee_id; usunięcie salonu usuwa zdjęcia razem z kartą i wizytą (kaskada w jednym poleceniu);
 * 4. uprawnienia roli aplikacji (pod RLS salonu): UPDATE kolumn stanu i DELETE przechodzą,
 *    UPDATE nazwy obiektu, skrótu, salonu i powiązań → 42501; RLS: wiersz innego salonu
 *    niewidoczny dla UPDATE i DELETE (0 wierszy).
 *
 * Od 0038 „gotowy”, „udostepniony” i wpis galerii ze zdjęciem wizyty wymagają aktywnej zgody klienta
 * na to zdjęcie (wyzwalacz, szczegóły w visit-photo-consents.pg.test.ts): testy tych stanów zapisują
 * najpierw wiersz zgody (`grant`).
 *
 * Wszystko w transakcjach wycofywanych na końcu każdego testu (rola migracji), bez danych trwałych.
 *
 *   pnpm test:pg (adres bazy jak w vitest.pg.config.ts) — uruchamia CI.
 *
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; constraint_name?: unknown };

const HASH = "0123456789abcdef".repeat(4);

afterAll(async () => {
  await h?.end();
});

/** Transakcja na zarezerwowanym połączeniu (rola migracji), zawsze wycofywana. */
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

/** Błąd polecenia w SAVEPOINT (transakcja zostaje używalna) albo null, gdy przeszło. */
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

/** Dwa salony z właścicielami, pracownikiem, kartą i wizytą w salonie A. */
async function seed(c: Conn) {
  const run = randomUUID().slice(0, 8);
  const ownerA = `it-zw-${run}-a`;
  const ownerB = `it-zw-${run}-b`;
  const salonA = randomUUID();
  const salonB = randomUUID();
  await c.unsafe(
    `INSERT INTO "user" (id, name, email) VALUES ($1, 'IT ZW A', $1 || '@example.invalid'), ($2, 'IT ZW B', $2 || '@example.invalid')`,
    [ownerA, ownerB],
  );
  await c.unsafe(
    `INSERT INTO salons (id, name, owner_id) VALUES ($1::uuid, 'IT ZW A', $3), ($2::uuid, 'IT ZW B', $4)`,
    [salonA, salonB, ownerA, ownerB],
  );
  const [emp] = (await c.unsafe(
    `INSERT INTO employees (salon_id, first_name, last_name) VALUES ($1::uuid, 'IT', 'ZW') RETURNING id`,
    [salonA],
  )) as Array<{ id: string }>;
  const [client] = (await c.unsafe(
    `INSERT INTO clients (salon_id, first_name, last_name) VALUES ($1::uuid, 'IT', 'ZW') RETURNING id`,
    [salonA],
  )) as Array<{ id: string }>;
  const [appt] = (await c.unsafe(
    `INSERT INTO appointments (salon_id, employee_id, client_id, start_time, end_time)
     VALUES ($1::uuid, $2::uuid, $3::uuid, '2030-02-04T10:00:00', '2030-02-04T11:00:00') RETURNING id`,
    [salonA, emp!.id, client!.id],
  )) as Array<{ id: string }>;
  return { salonA, salonB, ownerA, employeeId: emp!.id, clientId: client!.id, appointmentId: appt!.id };
}

const objectOf = (salonId: string, ext = "jpg") => `${salonId}/${randomUUID()}.${ext}`;

/** Wiersz zdjęcia rolą migracji; zwraca id. Kolumny z `_id` rzutowane na uuid. */
async function photo(c: Conn, salonId: string, extra: Record<string, string> = {}): Promise<string> {
  const row: Record<string, string> = { salon_id: salonId, object_name: objectOf(salonId), content_hash: HASH, ...extra };
  const cols = Object.keys(row);
  const [inserted] = (await c.unsafe(
    `INSERT INTO visit_photos (${cols.join(", ")}) VALUES (${cols.map((col, i) => (col.endsWith("_id") ? `$${i + 1}::uuid` : `$${i + 1}`)).join(", ")}) RETURNING id`,
    Object.values(row),
  )) as Array<{ id: string }>;
  return inserted!.id;
}

/** Aktywna zgoda klienta na zdjęcie (0038) w zakresie `purpose`, rolą migracji. */
async function grant(c: Conn, salonId: string, photoId: string, clientId: string, purpose = "zdjecie_social"): Promise<void> {
  // 0040: decyzja z linku wymaga skrótu adresu karty i wydania linku na zdjęciu; zgoda kopiuje je z wiersza zdjęcia.
  // 0041: także wersję oświadczenia o adresie z wydania linku.
  await c.unsafe(
    `UPDATE visit_photos SET client_email_hash = COALESCE(client_email_hash, $2),
       consent_link_issued_by = COALESCE(consent_link_issued_by, 'u1'), consent_link_attested_at = COALESCE(consent_link_attested_at, now()),
       consent_link_statement_version = COALESCE(consent_link_statement_version, 'zdjecie.adres.v1')
     WHERE id = $1::uuid`,
    [photoId, randomBytes(32).toString("base64url")],
  );
  await c.unsafe(
    `INSERT INTO client_consents (salon_id, client_id, purpose, source, content_version, unsubscribe_token, confirmed_at, visit_photo_id, photo_hash,
                                  channel, contact_hash, link_issued_by, link_attested_at, link_statement_version)
     SELECT $1::uuid, $2::uuid, $3, 'link_zdjecia', $3 || '.link.v1', $4, now(), vp.id, $6,
            'email', vp.client_email_hash, vp.consent_link_issued_by, vp.consent_link_attested_at, vp.consent_link_statement_version
     FROM visit_photos vp WHERE vp.id = $5::uuid`,
    [salonId, clientId, purpose, randomBytes(32).toString("base64url"), photoId, HASH],
  );
}

/** Polecenie rolą aplikacji w kontekście salonu (SAVEPOINT; rola wraca do migracji): błąd albo null. */
async function failureAsApp(c: Conn, salonId: string, query: string, params?: unknown[]): Promise<PgError | null> {
  await c.unsafe("SAVEPOINT app_step");
  try {
    await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [salonId]);
    await c.unsafe(query, params);
    await c.unsafe("RESET ROLE");
    await c.unsafe("RELEASE SAVEPOINT app_step");
    return null;
  } catch (e) {
    await c.unsafe("ROLLBACK TO SAVEPOINT app_step");
    await c.unsafe("RESET ROLE");
    return e as PgError;
  }
}

/** INSERT wprost z parametrami (do sprawdzania odmów). */
const insertPhoto = (c: Conn, row: Record<string, string | null>) => {
  const cols = Object.keys(row);
  return failure(
    c,
    `INSERT INTO visit_photos (${cols.join(", ")}) VALUES (${cols.map((col, i) => (col.endsWith("_at") ? `$${i + 1}::timestamptz` : col.endsWith("_id") ? `$${i + 1}::uuid` : `$${i + 1}`)).join(", ")})`,
    Object.values(row),
  );
};

suite("visit_photos (0036): CHECK-i i unikalność", () => {
  it("nazwa obiektu tylko z prefiksem własnego salonu, w formacie <uuid>/<uuid>.<jpg|png|webp>", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, salonB, clientId } = await seed(c);
      expect(await insertPhoto(c, { salon_id: salonA, object_name: objectOf(salonA, "png"), content_hash: HASH, client_id: clientId })).toBeNull();
      for (const name of [objectOf(salonB), `${salonA}/x.jpg`, `${salonA}/${randomUUID()}.gif`, `../${objectOf(salonA)}`, `gallery/${randomUUID()}.jpg`]) {
        expect((await insertPhoto(c, { salon_id: salonA, object_name: name, content_hash: HASH, client_id: clientId }))?.constraint_name, name).toBe(
          "visit_photos_object_name_format",
        );
      }
    });
  });

  it("ta sama nazwa obiektu drugi raz → 23505", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, clientId } = await seed(c);
      const name = objectOf(salonA);
      const row = { salon_id: salonA, object_name: name, content_hash: HASH, client_id: clientId };
      expect(await insertPhoto(c, row)).toBeNull();
      expect((await insertPhoto(c, row))?.code).toBe("23505");
    });
  });

  it.each([
    ["skrót wielkimi literami", { content_hash: HASH.toUpperCase() }, "visit_photos_content_hash_format"],
    ["skrót za krótki", { content_hash: "ab" }, "visit_photos_content_hash_format"],
    // Z obiema deklaracjami, żeby zadziałał tylko CHECK listy statusów (bez nich pierwszy łapie ready_confirmed).
    [
      "status spoza listy",
      {
        status: "opublikowany",
        adult_confirmed_by: "u1",
        adult_confirmed_at: "2030-01-01T00:00:00Z",
        health_confirmed_by: "u1",
        health_confirmed_at: "2030-01-01T00:00:00Z",
      },
      "visit_photos_status_valid",
    ],
    ["deklaracja bez czasu", { adult_confirmed_by: "u1" }, "visit_photos_adult_confirmation_pair"],
    ["deklaracja z pustym kontem", { health_confirmed_by: "", health_confirmed_at: "2030-01-01T00:00:00Z" }, "visit_photos_health_confirmation_pair"],
    ["podpis bez źródła", { caption: "Nowa fryzura" }, "visit_photos_caption_pair"],
    ["podpis za długi", { caption: "x".repeat(2201), caption_source: "szablon" }, "visit_photos_caption_pair"],
    ["źródło podpisu spoza listy", { caption: "Nowa fryzura", caption_source: "reczny" }, "visit_photos_caption_source_valid"],
  ])("%s → 23514 (%s)", async (_name, extra, constraint) => {
    await inRolledBackTx(async (c) => {
      const { salonA, clientId } = await seed(c);
      const err = await insertPhoto(c, { salon_id: salonA, object_name: objectOf(salonA), content_hash: HASH, client_id: clientId, ...extra });
      expect(err?.code).toBe("23514");
      expect(err?.constraint_name).toBe(constraint);
    });
  });

  it("gotowy (ze zgodą) bez deklaracji → 23514; z obiema deklaracjami przechodzi; udostepniony bez daty → 23514", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, clientId } = await seed(c);
      const id = await photo(c, salonA, { client_id: clientId });
      await grant(c, salonA, id, clientId);
      const ready = await failure(c, `UPDATE visit_photos SET status = 'gotowy' WHERE id = $1::uuid`, [id]);
      expect(ready?.code).toBe("23514");
      expect(ready?.constraint_name).toBe("visit_photos_ready_confirmed");
      const confirm = `adult_confirmed_by = 'u1', adult_confirmed_at = now(), health_confirmed_by = 'u1', health_confirmed_at = now()`;
      expect(
        await failure(c, `UPDATE visit_photos SET ${confirm}, status = 'gotowy', caption = 'Nowa fryzura', caption_source = 'ai' WHERE id = $1::uuid`, [id]),
      ).toBeNull();
      expect((await failure(c, `UPDATE visit_photos SET status = 'udostepniony' WHERE id = $1::uuid`, [id]))?.constraint_name).toBe(
        "visit_photos_shared_status",
      );
      expect(await failure(c, `UPDATE visit_photos SET status = 'udostepniony', shared_at = now() WHERE id = $1::uuid`, [id])).toBeNull();
      // Wycofane i wygasłe nie wymagają deklaracji (zdjęcie mogło nie dojść do „gotowy”).
      for (const status of ["wycofany", "wygasly"]) {
        expect(await insertPhoto(c, { salon_id: salonA, object_name: objectOf(salonA), content_hash: HASH, client_id: clientId, status })).toBeNull();
      }
    });
  });

  it("zdjęcie bez wizyty i bez karty → 23514; samo z wizytą albo samo z kartą przechodzi", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, clientId, appointmentId } = await seed(c);
      const base = () => ({ salon_id: salonA, object_name: objectOf(salonA), content_hash: HASH });
      const orphan = await insertPhoto(c, base());
      expect(orphan?.code).toBe("23514");
      expect(orphan?.constraint_name).toBe("visit_photos_subject_present");
      expect(await insertPhoto(c, { ...base(), appointment_id: appointmentId })).toBeNull();
      expect(await insertPhoto(c, { ...base(), client_id: clientId })).toBeNull();
    });
  });
});

suite("visit_photos (0036): powiązania i galeria", () => {
  it("galeria (ze zgodą): zdjęcie wizyty innego salonu → MHC03 dla roli aplikacji (wyzwalacz przed kluczem obcym), 23503 dla właściciela tabeli; drugi wpis → 23505, usunięcie zdjęcia usuwa wpis", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, salonB, clientId } = await seed(c);
      const photoA = await photo(c, salonA, { client_id: clientId });
      await grant(c, salonA, photoA, clientId, "zdjecie_galeria");
      // Wyzwalacz z 0038 wymaga kopii z folderu salonu; tu sprawdzamy klucz obcy i unikalność z 0036.
      const copyOf = (salonId: string) => `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`;
      const crossSalonInsert = `INSERT INTO gallery_photos (salon_id, visit_photo_id, after_photo_url) VALUES ($1::uuid, $2::uuid, $3)`;
      // Zdjęcie innego salonu, rola aplikacji salonu B: wyzwalacz nie widzi zdjęcia w salonie B (MHC03), zanim zadziała FK.
      expect((await failureAsApp(c, salonB, crossSalonInsert, [salonB, photoA, copyOf(salonB)]))?.code).toBe("MHC03");
      // Od 0045 INSERT właściciela tabeli (rola migracji, jak przy odtwarzaniu kopii) przechodzi wyzwalacz; odrzuca go klucz obcy.
      expect((await failure(c, crossSalonInsert, [salonB, photoA, copyOf(salonB)]))?.code).toBe("23503");
      const insertLinked = () =>
        failure(c, `INSERT INTO gallery_photos (salon_id, visit_photo_id, after_photo_url) VALUES ($1::uuid, $2::uuid, $3)`, [
          salonA,
          photoA,
          copyOf(salonA),
        ]);
      expect(await insertLinked()).toBeNull();
      expect((await insertLinked())?.code).toBe("23505");
      // Wpisy bez powiązania (dzisiejsza galeria) bez zmian.
      expect(await failure(c, `INSERT INTO gallery_photos (salon_id) VALUES ($1::uuid)`, [salonA])).toBeNull();
      await c.unsafe(`DELETE FROM visit_photos WHERE id = $1::uuid`, [photoA]);
      const left = (await c.unsafe(
        `SELECT count(*)::int AS n, count(visit_photo_id)::int AS linked FROM gallery_photos WHERE salon_id = $1::uuid`,
        [salonA],
      )) as Array<{ n: number; linked: number }>;
      expect(left).toEqual([{ n: 1, linked: 0 }]);
    });
  });

  it("karta albo wizyta ze zdjęciem → 23503; po usunięciu zdjęcia oba DELETE przechodzą", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seed(c);
      // Osobne zdjęcia: jedno przypięte tylko do karty, drugie tylko do wizyty.
      const byClient = await photo(c, s.salonA, { client_id: s.clientId });
      const byVisit = await photo(c, s.salonA, { appointment_id: s.appointmentId });
      const clientFail = await failure(c, `DELETE FROM clients WHERE id = $1::uuid`, [s.clientId]);
      expect(clientFail?.code).toBe("23503");
      expect(clientFail?.constraint_name).toBe("visit_photos_client_id_clients_id_fk");
      const visitFail = await failure(c, `DELETE FROM appointments WHERE id = $1::uuid`, [s.appointmentId]);
      expect(visitFail?.code).toBe("23503");
      expect(visitFail?.constraint_name).toBe("visit_photos_appointment_id_appointments_id_fk");
      // Zdjęcia nietknięte, powiązania na miejscu (bez cichego zerowania).
      const kept = (await c.unsafe(
        `SELECT count(*)::int AS n FROM visit_photos WHERE (id = $1::uuid AND client_id = $3::uuid) OR (id = $2::uuid AND appointment_id = $4::uuid)`,
        [byClient, byVisit, s.clientId, s.appointmentId],
      )) as Array<{ n: number }>;
      expect(kept).toEqual([{ n: 2 }]);
      await c.unsafe(`DELETE FROM visit_photos WHERE id = ANY($1::uuid[])`, [[byClient, byVisit]]);
      expect(await failure(c, `DELETE FROM appointments WHERE id = $1::uuid`, [s.appointmentId])).toBeNull();
      expect(await failure(c, `DELETE FROM clients WHERE id = $1::uuid`, [s.clientId])).toBeNull();
    });
  });

  it("usunięcie pracownika zeruje employee_id; usunięcie salonu usuwa zdjęcia z kartą i wizytą", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seed(c);
      const id = await photo(c, s.salonA, { appointment_id: s.appointmentId, client_id: s.clientId, employee_id: s.employeeId });
      // Pracownik to kontekst, nie osoba na zdjęciu: SET NULL (zdjęcie tylko z kartą, bo wizyta
      // znika kaskadą razem z pracownikiem, a ta kaskada trafiłaby na NO ACTION wizyty).
      const byEmployee = await photo(c, s.salonA, { client_id: s.clientId, employee_id: s.employeeId });
      const [emp2] = (await c.unsafe(
        `INSERT INTO employees (salon_id, first_name, last_name) VALUES ($1::uuid, 'IT', 'ZW2') RETURNING id`,
        [s.salonA],
      )) as Array<{ id: string }>;
      await c.unsafe(`UPDATE visit_photos SET employee_id = $2::uuid WHERE id = $1::uuid`, [byEmployee, emp2!.id]);
      await c.unsafe(`DELETE FROM employees WHERE id = $1::uuid`, [emp2!.id]);
      const zeroed = (await c.unsafe(`SELECT employee_id FROM visit_photos WHERE id = $1::uuid`, [byEmployee])) as Array<{
        employee_id: string | null;
      }>;
      expect(zeroed).toEqual([{ employee_id: null }]);
      // Salon kaskadą usuwa kartę, wizytę i zdjęcie w jednym poleceniu: NO ACTION sprawdza na końcu.
      expect(await failure(c, `DELETE FROM salons WHERE id = $1::uuid`, [s.salonA])).toBeNull();
      const n = (await c.unsafe(`SELECT count(*)::int AS n FROM visit_photos WHERE id = ANY($1::uuid[])`, [[id, byEmployee]])) as Array<{
        n: number;
      }>;
      expect(n).toEqual([{ n: 0 }]);
    });
  });
});

suite("visit_photos (0036): rola aplikacji pod RLS salonu", () => {
  /** Polecenie jako rola aplikacji w kontekście salonu (SAVEPOINT; rola wraca do migracji). */
  async function asApp(c: Conn, salonId: string, query: string, params: unknown[]) {
    await c.unsafe("SAVEPOINT app");
    try {
      await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
      await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [salonId]);
      const rows = await c.unsafe(query, params);
      await c.unsafe("RESET ROLE");
      await c.unsafe("RELEASE SAVEPOINT app");
      return { rows: rows.length, code: null as unknown };
    } catch (e) {
      await c.unsafe("ROLLBACK TO SAVEPOINT app");
      await c.unsafe("RESET ROLE");
      return { rows: 0, code: (e as PgError).code };
    }
  }

  it("UPDATE kolumn stanu i DELETE przechodzą; nazwa, skrót, salon i powiązania → 42501", async () => {
    await inRolledBackTx(async (c) => {
      const { salonA, salonB, clientId } = await seed(c);
      const id = await photo(c, salonA, { client_id: clientId });
      await grant(c, salonA, id, clientId);
      expect(
        await asApp(
          c,
          salonA,
          `UPDATE visit_photos SET adult_confirmed_by = 'u1', adult_confirmed_at = now(), health_confirmed_by = 'u1', health_confirmed_at = now(), status = 'gotowy', caption = 'Nowa fryzura', caption_source = 'szablon' WHERE id = $1::uuid RETURNING 1`,
          [id],
        ),
      ).toEqual({ rows: 1, code: null });
      for (const set of [
        `object_name = '${objectOf(salonA)}'`,
        `content_hash = '${"f".repeat(64)}'`,
        `salon_id = '${salonB}'::uuid`,
        "appointment_id = NULL",
        "client_id = NULL",
        "employee_id = NULL",
        "service_id = NULL",
        "created_at = now()",
      ]) {
        expect((await asApp(c, salonA, `UPDATE visit_photos SET ${set} WHERE id = $1::uuid`, [id])).code, set).toBe("42501");
      }
      // Salon B nie widzi wiersza A: 0 wierszy, bez błędu.
      expect(await asApp(c, salonB, `DELETE FROM visit_photos WHERE id = $1::uuid RETURNING 1`, [id])).toEqual({ rows: 0, code: null });
      expect(await asApp(c, salonA, `DELETE FROM visit_photos WHERE id = $1::uuid RETURNING 1`, [id])).toEqual({ rows: 1, code: null });
    });
  });

  it("uprawnienia z katalogu: SELECT, INSERT, DELETE; bez UPDATE tabeli, TRUNCATE, REFERENCES, TRIGGER", async () => {
    const rows = (await h!.observer.unsafe(
      `SELECT p, has_table_privilege('${APP_ROLE}', 'public.visit_photos', p) AS ok
       FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p ORDER BY p`,
    )) as Array<{ p: string; ok: boolean }>;
    expect(rows).toEqual([
      { p: "DELETE", ok: true },
      { p: "INSERT", ok: true },
      { p: "REFERENCES", ok: false },
      { p: "SELECT", ok: true },
      { p: "TRIGGER", ok: false },
      { p: "TRUNCATE", ok: false },
      { p: "UPDATE", ok: false },
    ]);
    const upd = (await h!.observer.unsafe(
      `SELECT a.attname::text AS c FROM pg_attribute a
       WHERE a.attrelid = 'public.visit_photos'::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND has_column_privilege('${APP_ROLE}', 'public.visit_photos', a.attname::text, 'UPDATE')
       ORDER BY 1`,
    )) as Array<{ c: string }>;
    expect(upd.map((r) => r.c)).toEqual([
      "adult_confirmed_at",
      "adult_confirmed_by",
      "caption",
      "caption_source",
      // 0040: konto i czas oświadczenia personelu przy wydaniu linku decyzji.
      "consent_link_attested_at",
      "consent_link_issued_by",
      // 0041: wersja oświadczenia o adresie potwierdzonego przy wydaniu linku.
      "consent_link_statement_version",
      "consent_token_expires_at",
      "consent_token_hash",
      "health_confirmed_at",
      "health_confirmed_by",
      "shared_at",
      "status",
    ]);
  });
});
