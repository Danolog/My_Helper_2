/**
 * Zgody na zdjęcie wizyty (autopilot A3, migracja 0038) na PRAWDZIWYM Postgresie.
 *
 * Część 1 — baza (rola migracji i rola aplikacji, transakcje wycofywane):
 * 1. CHECK-i rejestru: cel zdjęcia tylko z id i skrótem zdjęcia, odmowa tylko dla zdjęcia,
 *    zgoda na zdjęcie tylko linkiem klienta (personel: tylko odmowa), link zdjęcia tylko dla
 *    zdjęcia, decyzja potwierdzona przy zapisie;
 * 2. wyzwalacz rejestru (MHC01): zgoda tylko na istniejące zdjęcie tej karty o tym skrócie,
 *    id/skrót/decyzja niezmienne, wycofanie udzielonej zgody dopiero po usunięciu zdjęcia;
 *    jedna decyzja na zdjęcie i zakres (23505), osobne zgody dla dwóch zdjęć tej samej karty;
 * 3. wyzwalacz zdjęć (MHC03): „gotowy” tylko z aktywną zgodą social na to zdjęcie (odmowa
 *    i zgoda na inny zakres nie wystarczą); wpis galerii tylko ze zgodą na galerię, bez zdjęcia
 *    „przed”, z kopią z folderu własnego salonu pod zakotwiczonym prefiksem (obcy początek adresu → MHC03);
 *    powiązanie i adres kopii we wpisie powiązanym niezmienne; wpisy bez powiązania bez zmian;
 * 4. rola aplikacji: UPDATE kolumn linku decyzji przechodzi, UPDATE id zdjęcia i decyzji
 *    w rejestrze → 42501.
 *
 * Część 2 — repozytorium `src/lib/visit-photos/consents.ts` (forSalon na prawdziwej bazie,
 * zasobniki zmockowane): wydanie linku (skrót w bazie, nie token), decyzja linkiem (wiersze
 * z wersją treści, token jednorazowy, odmowa wszystkiego usuwa zdjęcie), wygasły i obcy
 * token, wycofanie (kopie i wiersz usunięte, ślad w rejestrze; nierozpoznana kopia nie blokuje
 * wycofania ani usunięcia zdjęcia przez salon — ślad public_copy_orphaned), odmowa przez personel,
 * aktywne zakresy, a ogólne wycofanie z karty nie dotyka zgód na zdjęcie.
 *
 * Część 3 — link klientki (A4b, `src/lib/visit-photos/public-link.ts` i wyjście systemowe
 * `resolvePhotoLinkToken`): „social”/„galeria” bez „karta” → CARD_REQUIRED bez zapisu, link
 * dalej ważny; trwały link wycofania (W1): w bazie skrót w unsubscribe_token zgody „karta”,
 * wycofuje jednym krokiem i usuwa zdjęcie, nie wygasa po 14 dniach, a link decyzji po decyzji
 * daje invalid; podgląd stanu niczego nie zmienia (A4-T2). Flaga wyłączona (art. 7 ust. 3 RODO):
 * trwały link wycofania przez trasę → 200, zdjęcie usunięte, ślad w rejestrze; link decyzji → 404
 * bez zapisu; miniatura za flagą.
 *
 * Część 4 — SEC-A4b-1: link decyzji powiązany z adresem e-mail karty. Zmiana adresu na karcie
 * → podgląd, miniatura i decyzja `invalid` bez zapisu; powrót adresu (także inna wielkość liter)
 * przywraca link; karta bez adresu → `NO_EMAIL` bez zmiany poprzedniego linku; trwały link
 * wycofania działa po zmianie adresu.
 *
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const storage = vi.hoisted(() => ({ deletePrivate: vi.fn(), deleteFile: vi.fn(), readPrivate: vi.fn() }));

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
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/storage-private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-private")>()),
  deletePrivate: (...a: unknown[]) => storage.deletePrivate(...a),
  readPrivate: (...a: unknown[]) => storage.readPrivate(...a),
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  deleteFile: (...a: unknown[]) => storage.deleteFile(...a),
}));

import { POST as photoLinkPost } from "@/app/api/visit-photos/link/route";
import { withdrawConsentsInTx } from "@/lib/consents/registry";
import { logger } from "@/lib/logger";
import { clientConsents, clients, galleryPhotos, salons, user, visitPhotos } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  activePhotoConsentScopes,
  decidePhotoConsentByToken,
  issuePhotoConsentLink,
  PHOTO_CONSENT_LINK_TTL_MS,
  PhotoConsentError,
  refusePhotoByStaff,
  withdrawPhotoConsent,
} from "@/lib/visit-photos/consents";
import { decidePhotoLink, openPhotoLink, readPhotoForLink, withdrawPhotoLink } from "@/lib/visit-photos/public-link";
import { deleteVisitPhoto } from "@/lib/visit-photos/repository";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; constraint_name?: unknown };

const HASH = "0123456789abcdef".repeat(4);
const OTHER_HASH = "f".repeat(64);
const token43 = () => randomBytes(32).toString("base64url");

// ——— Część 1: baza ———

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

/** Salon A i B, w A dwie karty i zdjęcie pierwszej karty. */
async function seedTx(c: Conn) {
  const run = randomUUID().slice(0, 8);
  const ownerA = `it-zgz-${run}-a`;
  const ownerB = `it-zgz-${run}-b`;
  const salonA = randomUUID();
  const salonB = randomUUID();
  await c.unsafe(
    `INSERT INTO "user" (id, name, email) VALUES ($1, 'IT ZGZ A', $1 || '@example.invalid'), ($2, 'IT ZGZ B', $2 || '@example.invalid')`,
    [ownerA, ownerB],
  );
  await c.unsafe(`INSERT INTO salons (id, name, owner_id) VALUES ($1::uuid, 'IT ZGZ A', $3), ($2::uuid, 'IT ZGZ B', $4)`, [
    salonA,
    salonB,
    ownerA,
    ownerB,
  ]);
  const cards = (await c.unsafe(
    `INSERT INTO clients (salon_id, first_name, last_name) VALUES ($1::uuid, 'IT', 'Z1'), ($1::uuid, 'IT', 'Z2') RETURNING id`,
    [salonA],
  )) as Array<{ id: string }>;
  const clientId = cards[0]!.id;
  const otherClientId = cards[1]!.id;
  const photoId = await photoTx(c, salonA, clientId);
  return { salonA, salonB, clientId, otherClientId, photoId };
}

async function photoTx(c: Conn, salonId: string, clientId: string): Promise<string> {
  const [row] = (await c.unsafe(
    `INSERT INTO visit_photos (salon_id, client_id, object_name, content_hash) VALUES ($1::uuid, $2::uuid, $3, $4) RETURNING id`,
    [salonId, clientId, `${salonId}/${randomUUID()}.jpg`, HASH],
  )) as Array<{ id: string }>;
  return row!.id;
}

type ConsentRow = {
  salon_id: string;
  client_id: string;
  purpose: string;
  source?: string;
  recorded_by?: string | null;
  decision?: string;
  visit_photo_id?: string | null;
  photo_hash?: string | null;
  confirmed?: boolean;
};

/** INSERT wiersza rejestru w SAVEPOINT; domyślnie zgoda klienta linkiem na zdjęcie. */
function consentTx(c: Conn, row: ConsentRow) {
  return failure(
    c,
    `INSERT INTO client_consents (salon_id, client_id, purpose, source, recorded_by, content_version, unsubscribe_token, confirmed_at, decision, visit_photo_id, photo_hash)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $3 || '.link.v1', $6, CASE WHEN $7::boolean THEN now() END, $8, $9::uuid, $10)`,
    [
      row.salon_id,
      row.client_id,
      row.purpose,
      row.source ?? "link_zdjecia",
      row.recorded_by ?? null,
      token43(),
      row.confirmed ?? true,
      row.decision ?? "udzielona",
      row.visit_photo_id === undefined ? null : row.visit_photo_id,
      row.photo_hash === undefined ? HASH : row.photo_hash,
    ],
  );
}

const confirmPhoto = `adult_confirmed_by = 'u1', adult_confirmed_at = now(), health_confirmed_by = 'u1', health_confirmed_at = now()`;
const copyOf = (salonId: string) => `https://storage.googleapis.com/test-bucket/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`;

suite("client_consents (0038): CHECK-i zgód na zdjęcie", () => {
  it.each([
    ["cel zdjęcia bez id zdjęcia", { purpose: "zdjecie_social", visit_photo_id: null }, "client_consents_photo_shape"],
    ["skrót bez zdjęcia przy celu karty", { purpose: "publikacja_zdjecia", source: "personel", recorded_by: "u1", visit_photo_id: null }, "client_consents_photo_shape"],
    ["id zdjęcia przy celu karty", { purpose: "publikacja_zdjecia", source: "personel", recorded_by: "u1" }, "client_consents_photo_shape"],
    ["odmowa dla celu karty", { purpose: "publikacja_zdjecia", source: "personel", recorded_by: "u1", decision: "odmowa", visit_photo_id: null, photo_hash: null }, "client_consents_refusal_photo_only"],
    ["decyzja spoza listy", { purpose: "zdjecie_social", decision: "moze" }, "client_consents_decision_valid"],
    ["zgoda na zdjęcie zapisana przez personel", { purpose: "zdjecie_galeria", source: "personel", recorded_by: "u1" }, "client_consents_photo_source"],
    ["zgoda na zdjęcie z rezerwacji", { purpose: "zdjecie_karta", source: "rezerwacja" }, "client_consents_photo_source"],
    ["link zdjęcia dla celu karty", { purpose: "publikacja_zdjecia", visit_photo_id: null, photo_hash: null }, "client_consents_photo_source"],
    ["decyzja o zdjęciu niepotwierdzona", { purpose: "zdjecie_karta", confirmed: false }, "client_consents_photo_confirmed"],
  ])("%s → 23514 (%s)", async (_name, extra, constraint) => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const err = await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, visit_photo_id: s.photoId, ...extra } as ConsentRow);
      expect(err?.code).toBe("23514");
      expect(err?.constraint_name).toBe(constraint);
    });
  });

  it("odmowa zapisana przez personel przechodzi; wycofanie źródłem link_zdjecia tylko dla zdjęcia", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      expect(
        await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_social", source: "personel", recorded_by: "u1", decision: "odmowa", visit_photo_id: s.photoId }),
      ).toBeNull();
      const [card] = (await c.unsafe(
        `INSERT INTO client_consents (salon_id, client_id, purpose, source, recorded_by, content_version, unsubscribe_token, confirmed_at)
         VALUES ($1::uuid, $2::uuid, 'publikacja_zdjecia', 'personel', 'u1', 'publikacja_zdjecia.personel.v1', $3, now()) RETURNING id`,
        [s.salonA, s.clientId, token43()],
      )) as Array<{ id: string }>;
      const err = await failure(c, `UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link_zdjecia' WHERE id = $1::uuid`, [card!.id]);
      expect(err?.constraint_name).toBe("client_consents_photo_withdrawal_source");
    });
  });
});

suite("client_consents (0038): wyzwalacz dowodu dla zdjęć", () => {
  it("zgoda tylko na istniejące zdjęcie tej karty i tego salonu, o tym skrócie → inaczej MHC01", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const base = { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_social" };
      expect((await consentTx(c, { ...base, visit_photo_id: randomUUID() }))?.code).toBe("MHC01");
      expect((await consentTx(c, { ...base, visit_photo_id: s.photoId, photo_hash: OTHER_HASH }))?.code).toBe("MHC01");
      expect((await consentTx(c, { ...base, client_id: s.otherClientId, visit_photo_id: s.photoId }))?.code).toBe("MHC01");
      expect((await consentTx(c, { ...base, salon_id: s.salonB, visit_photo_id: s.photoId }))?.code).toBe("MHC01");
      expect(await consentTx(c, { ...base, visit_photo_id: s.photoId })).toBeNull();
    });
  });

  it("jedna decyzja na zdjęcie i zakres (23505); dwa zdjęcia tej samej karty mają osobne zgody", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const second = await photoTx(c, s.salonA, s.clientId);
      const base = { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_social" };
      expect(await consentTx(c, { ...base, visit_photo_id: s.photoId })).toBeNull();
      const dup = await consentTx(c, { ...base, visit_photo_id: s.photoId, decision: "odmowa" });
      expect(dup?.code).toBe("23505");
      expect(dup?.constraint_name).toBe("client_consents_photo_decision_uq");
      expect(await consentTx(c, { ...base, visit_photo_id: second })).toBeNull();
    });
  });

  it("id zdjęcia, skrót i decyzja niezmienne; wycofanie udzielonej zgody dopiero po usunięciu zdjęcia", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId })).toBeNull();
      const where = `WHERE visit_photo_id = '${s.photoId}'::uuid`;
      for (const set of [`decision = 'odmowa'`, `photo_hash = '${OTHER_HASH}'`, `visit_photo_id = '${randomUUID()}'::uuid`]) {
        expect((await failure(c, `UPDATE client_consents SET ${set} ${where}`))?.code, set).toBe("MHC01");
      }
      const withdraw = `UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link_zdjecia' ${where}`;
      expect((await failure(c, withdraw))?.code).toBe("MHC01");
      await c.unsafe(`DELETE FROM visit_photos WHERE id = $1::uuid`, [s.photoId]);
      expect(await failure(c, withdraw)).toBeNull();
    });
  });
});

suite("visit_photo_consent_guard (0038): publikacja i galeria tylko ze zgodą", () => {
  it("gotowy: bez zgody, z odmową albo ze zgodą na inny zakres → MHC03; ze zgodą social przechodzi", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const ready = () => failure(c, `UPDATE visit_photos SET ${confirmPhoto}, status = 'gotowy' WHERE id = $1::uuid`, [s.photoId]);
      expect((await ready())?.code).toBe("MHC03");
      const base = { salon_id: s.salonA, client_id: s.clientId, visit_photo_id: s.photoId };
      expect(await consentTx(c, { ...base, purpose: "zdjecie_galeria" })).toBeNull();
      expect(await consentTx(c, { ...base, purpose: "zdjecie_social", source: "personel", recorded_by: "u1", decision: "odmowa" })).toBeNull();
      expect((await ready())?.code).toBe("MHC03");
      // Odmowa zajmuje zakres social: druga para zdjęcie + zgoda social.
      const other = await photoTx(c, s.salonA, s.clientId);
      expect(await consentTx(c, { ...base, visit_photo_id: other, purpose: "zdjecie_social" })).toBeNull();
      expect(await failure(c, `UPDATE visit_photos SET ${confirmPhoto}, status = 'gotowy' WHERE id = $1::uuid`, [other])).toBeNull();
      // Podmiana bajtów (rola migracji) unieważnia zgodę: ponowny zapis stanu → MHC03.
      expect((await failure(c, `UPDATE visit_photos SET content_hash = $2 WHERE id = $1::uuid`, [other, OTHER_HASH]))?.code).toBe("MHC03");
    });
  });

  it("galeria: bez zgody, ze zdjęciem „przed”, z kopią spoza folderu salonu → MHC03; poprawny wpis przechodzi", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const insert = (before: string | null, after: string | null) =>
        failure(c, `INSERT INTO gallery_photos (salon_id, visit_photo_id, before_photo_url, after_photo_url) VALUES ($1::uuid, $2::uuid, $3, $4)`, [
          s.salonA,
          s.photoId,
          before,
          after,
        ]);
      expect((await insert(null, copyOf(s.salonA)))?.code).toBe("MHC03");
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_social", visit_photo_id: s.photoId })).toBeNull();
      expect((await insert(null, copyOf(s.salonA)))?.code).toBe("MHC03");
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_galeria", visit_photo_id: s.photoId })).toBeNull();
      expect((await insert(copyOf(s.salonA), copyOf(s.salonA)))?.code).toBe("MHC03");
      expect((await insert(null, copyOf(s.salonB)))?.code).toBe("MHC03");
      expect((await insert(null, `https://example.invalid/gallery/${randomUUID()}.jpg`))?.code).toBe("MHC03");
      // Wzorzec zakotwiczony: folder salonu pod obcym początkiem adresu nie przechodzi.
      for (const foreign of [
        `https://example.invalid/b/zdjecia-wizyt/${s.salonA}/${randomUUID()}.jpg`,
        `https://example.invalid/zdjecia-wizyt/${s.salonA}/${randomUUID()}.jpg`,
        `https://example.invalid/${copyOf(s.salonA)}`,
        `x/uploads/zdjecia-wizyt/${s.salonA}/${randomUUID()}.jpg`,
        `https://storage.googleapis.com.example.invalid/b/zdjecia-wizyt/${s.salonA}/${randomUUID()}.jpg`,
      ]) {
        expect((await insert(null, foreign))?.code, foreign).toBe("MHC03");
      }
      expect((await insert(null, null))?.code).toBe("MHC03");
      expect(await insert(null, copyOf(s.salonA))).toBeNull();
    });
  });

  it("galeria: powiązania i adresu kopii nie da się zmienić ani wyzerować; wpisy bez powiązania bez zmian", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_galeria", visit_photo_id: s.photoId })).toBeNull();
      const [linked] = (await c.unsafe(
        `INSERT INTO gallery_photos (salon_id, visit_photo_id, after_photo_url) VALUES ($1::uuid, $2::uuid, $3) RETURNING id`,
        [s.salonA, s.photoId, copyOf(s.salonA)],
      )) as Array<{ id: string }>;
      expect((await failure(c, `UPDATE gallery_photos SET visit_photo_id = NULL WHERE id = $1::uuid`, [linked!.id]))?.code).toBe("MHC03");
      expect(await failure(c, `UPDATE gallery_photos SET description = 'Nowa fryzura' WHERE id = $1::uuid`, [linked!.id])).toBeNull();
      expect(await failure(c, `UPDATE gallery_photos SET duration = 45, show_products_to_clients = false WHERE id = $1::uuid`, [linked!.id])).toBeNull();
      // Ten sam adres (zapis bez zmiany) przechodzi.
      expect(await failure(c, `UPDATE gallery_photos SET after_photo_url = after_photo_url WHERE id = $1::uuid`, [linked!.id])).toBeNull();
      // Inny poprawny adres kopii tego salonu: stara kopia zostałaby bez wpisu (Z2 recenzji #780).
      expect((await failure(c, `UPDATE gallery_photos SET after_photo_url = $2 WHERE id = $1::uuid`, [linked!.id, copyOf(s.salonA)]))?.code).toBe("MHC03");
      expect((await failure(c, `UPDATE gallery_photos SET before_photo_url = $2 WHERE id = $1::uuid`, [linked!.id, copyOf(s.salonA)]))?.code).toBe("MHC03");
      const [plain] = (await c.unsafe(
        `INSERT INTO gallery_photos (salon_id, before_photo_url, after_photo_url) VALUES ($1::uuid, 'https://example.invalid/a.jpg', 'https://example.invalid/b.jpg') RETURNING id`,
        [s.salonA],
      )) as Array<{ id: string }>;
      expect(await failure(c, `UPDATE gallery_photos SET description = 'x', before_photo_url = NULL WHERE id = $1::uuid`, [plain!.id])).toBeNull();
      expect((await failure(c, `UPDATE gallery_photos SET visit_photo_id = $2::uuid WHERE id = $1::uuid`, [plain!.id, s.photoId]))?.code).toBe("MHC03");
    });
  });
});

suite("rola aplikacji (0038): uprawnienia kolumnowe", () => {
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

  it("UPDATE linku decyzji przechodzi; UPDATE id zdjęcia, skrótu i decyzji w rejestrze → 42501", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      expect(
        await asApp(c, s.salonA, `UPDATE visit_photos SET consent_token_hash = $2, consent_token_expires_at = now() WHERE id = $1::uuid RETURNING 1`, [
          s.photoId,
          token43(),
        ]),
      ).toEqual({ rows: 1, code: null });
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId })).toBeNull();
      for (const set of [`decision = 'odmowa'`, `photo_hash = '${OTHER_HASH}'`, `visit_photo_id = NULL`]) {
        expect((await asApp(c, s.salonA, `UPDATE client_consents SET ${set} WHERE visit_photo_id = $1::uuid`, [s.photoId])).code, set).toBe("42501");
      }
    });
  });
});

// ——— Część 2: repozytorium zgód ———

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-zgz-repo-${RUN}`;
let salonId = "";

async function newPhoto(email: string | null = "klientka@example.invalid"): Promise<{ id: string; clientId: string; objectName: string }> {
  const [card] = await h!.db
    .insert(clients)
    .values({ salonId, firstName: "IT", lastName: "ZGZ", email })
    .returning({ id: clients.id });
  const objectName = `${salonId}/${randomUUID()}.jpg`;
  const [row] = await h!.db
    .insert(visitPhotos)
    .values({ salonId, clientId: card!.id, objectName, contentHash: HASH })
    .returning({ id: visitPhotos.id });
  return { id: row!.id, clientId: card!.id, objectName };
}

async function consentRows(photoId: string) {
  return h!.db
    .select({
      purpose: clientConsents.purpose,
      decision: clientConsents.decision,
      source: clientConsents.source,
      contentVersion: clientConsents.contentVersion,
      withdrawnSource: clientConsents.withdrawnSource,
      photoHash: clientConsents.photoHash,
    })
    .from(clientConsents)
    .where(and(eq(clientConsents.salonId, salonId), eq(clientConsents.visitPhotoId, photoId)))
    .orderBy(clientConsents.purpose);
}

async function photoExists(photoId: string): Promise<boolean> {
  const rows = await h!.db.select({ id: visitPhotos.id }).from(visitPhotos).where(eq(visitPhotos.id, photoId));
  return rows.length === 1;
}

beforeAll(async () => {
  if (!h) return;
  await h.db.insert(user).values({ id: OWNER, name: "IT ZGZ repo", email: `${OWNER}@example.invalid` });
  const [s] = await h.db.insert(salons).values({ name: `IT ZGZ repo ${RUN}`, ownerId: OWNER }).returning();
  salonId = s!.id;
});

afterAll(async () => {
  if (!h) return;
  try {
    if (salonId) await h.db.delete(salons).where(eq(salons.id, salonId));
    await h.db.delete(user).where(eq(user.id, OWNER));
  } finally {
    await h.end();
  }
});

beforeEach(() => {
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  for (const key of ["STORAGE_DRIVER", "GCS_BUCKET", "GCS_PUBLIC_BASE_URL", "BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID"]) vi.stubEnv(key, "");
  storage.deletePrivate.mockReset().mockResolvedValue(undefined);
  storage.deleteFile.mockReset().mockResolvedValue(undefined);
  storage.readPrivate.mockReset().mockResolvedValue({ data: Buffer.from([1, 2, 3]), contentType: "image/webp" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

suite("visit-photos/consents: link i decyzja klienta", () => {
  it("link: w bazie skrót tokenu i termin; flaga wyłączona → DISABLED", async () => {
    const photo = await newPhoto();
    const now = new Date();
    const { token, expiresAt } = await issuePhotoConsentLink(salonId, photo.id, OWNER, now);
    expect(expiresAt.getTime()).toBe(now.getTime() + PHOTO_CONSENT_LINK_TTL_MS);
    const [row] = await h!.db
      .select({ hash: visitPhotos.consentTokenHash, exp: visitPhotos.consentTokenExpiresAt })
      .from(visitPhotos)
      .where(eq(visitPhotos.id, photo.id));
    expect(row!.hash).toBe(createHash("sha256").update(token, "utf8").digest("base64url"));
    expect(row!.hash).not.toBe(token);
    expect(row!.exp?.getTime()).toBe(expiresAt.getTime());
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
    await expect(issuePhotoConsentLink(salonId, photo.id, OWNER)).rejects.toBeInstanceOf(PhotoConsentError);
  });

  it("decyzja: wiersz na każdy zakres z wersją treści i skrótem; token jednorazowy; aktywne zakresy", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_galeria", "zdjecie_karta"])).resolves.toEqual({
      status: "decided",
      granted: ["zdjecie_galeria", "zdjecie_karta"],
      photoDeleted: false,
      withdrawalToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      photoId: photo.id,
      clientId: photo.clientId,
    });
    expect(await consentRows(photo.id)).toEqual([
      { purpose: "zdjecie_galeria", decision: "udzielona", source: "link_zdjecia", contentVersion: "zdjecie_galeria.link.v1", withdrawnSource: null, photoHash: HASH },
      { purpose: "zdjecie_karta", decision: "udzielona", source: "link_zdjecia", contentVersion: "zdjecie_karta.link.v1", withdrawnSource: null, photoHash: HASH },
      { purpose: "zdjecie_social", decision: "odmowa", source: "link_zdjecia", contentVersion: "zdjecie_social.link.v1", withdrawnSource: null, photoHash: HASH },
    ]);
    expect(await activePhotoConsentScopes(salonId, photo.id)).toEqual(["zdjecie_karta", "zdjecie_galeria"]);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_social"])).resolves.toEqual({ status: "invalid" });
    await expect(issuePhotoConsentLink(salonId, photo.id, OWNER)).rejects.toMatchObject({ code: "ALREADY_DECIDED" });
  });

  it("odmowa wszystkiego: zdjęcie i obiekt usunięte od razu, odmowy zostają w rejestrze", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await expect(decidePhotoConsentByToken(salonId, token, [])).resolves.toEqual({
      status: "decided",
      granted: [],
      photoDeleted: true,
      withdrawalToken: null,
      photoId: photo.id,
      clientId: photo.clientId,
    });
    expect(await photoExists(photo.id)).toBe(false);
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect((await consentRows(photo.id)).map((r) => r.decision)).toEqual(["odmowa", "odmowa", "odmowa"]);
  });

  it("wygasły link → expired bez zapisu; zły kształt, obcy salon → invalid", async () => {
    const photo = await newPhoto();
    const issuedAt = new Date(Date.now() - PHOTO_CONSENT_LINK_TTL_MS - 60_000);
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER, issuedAt);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toEqual({ status: "expired" });
    expect(await consentRows(photo.id)).toEqual([]);
    await expect(decidePhotoConsentByToken(salonId, "krótki", ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoConsentByToken(randomUUID(), token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
  });
});

suite("visit-photos/consents: wycofanie i odmowa przez personel", () => {
  it("wycofanie: kopia publiczna, wpis galerii, obiekt i wiersz usunięte w jednej transakcji; ślad w rejestrze", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria", "zdjecie_social"]);
    const copy = `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.webp`;
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: copy });

    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: true,
      withdrawn: 3,
    });
    expect(storage.deleteFile).toHaveBeenCalledWith(copy);
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect(await photoExists(photo.id)).toBe(false);
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toEqual([]);
    expect((await consentRows(photo.id)).map((r) => [r.purpose, r.withdrawnSource])).toEqual([
      ["zdjecie_galeria", "link_zdjecia"],
      ["zdjecie_karta", "link_zdjecia"],
      ["zdjecie_social", "link_zdjecia"],
    ]);
    // Idempotentne.
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: false,
      withdrawn: 0,
    });
  });

  it("błąd zasobnika publicznego → nic nie znika (transakcja wycofana)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg` });
    storage.deleteFile.mockRejectedValue(new Error("public down"));
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER })).rejects.toThrow();
    expect(await photoExists(photo.id)).toBe(true);
    expect((await consentRows(photo.id)).every((r) => r.withdrawnSource === null)).toBe(true);
  });

  it("nierozpoznana kopia (inny zasobnik niż bieżący sterownik): wycofanie przechodzi (art. 7 ust. 3), ślad do ręcznego sprzątnięcia", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: copyOf(salonId) });
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: true,
      withdrawn: 2,
    });
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect(await photoExists(photo.id)).toBe(false);
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toEqual([]);
    const granted = (await consentRows(photo.id)).filter((r) => r.decision === "udzielona");
    expect(granted.map((r) => [r.purpose, r.withdrawnSource])).toEqual([
      ["zdjecie_galeria", "link_zdjecia"],
      ["zdjecie_karta", "link_zdjecia"],
    ]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith("[VisitPhotos] audit", {
      event: "visit_photo.public_copy_orphaned",
      salonId,
      photoId: photo.id,
      actorUserId: null,
      reason: "consent_withdrawn",
    });
  });

  it("usunięcie zdjęcia przez salon (deleteVisitPhoto) z nierozpoznaną kopią: przechodzi (art. 17), ślad do ręcznego sprzątnięcia", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: copyOf(salonId) });
    await expect(deleteVisitPhoto(salonId, photo.id, OWNER)).resolves.toBe(true);
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect(await photoExists(photo.id)).toBe(false);
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toEqual([]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith("[VisitPhotos] audit", {
      event: "visit_photo.public_copy_orphaned",
      salonId,
      photoId: photo.id,
      actorUserId: OWNER,
      reason: "salon",
    });
  });

  it("odmowa przez personel przed decyzją: trzy odmowy z kontem i usunięcie; po zgodzie = wycofanie", async () => {
    const before = await newPhoto();
    await expect(refusePhotoByStaff(salonId, before.id, OWNER)).resolves.toBe(true);
    expect(await photoExists(before.id)).toBe(false);
    expect((await consentRows(before.id)).map((r) => [r.decision, r.source])).toEqual([
      ["odmowa", "personel"],
      ["odmowa", "personel"],
      ["odmowa", "personel"],
    ]);

    const after = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, after.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"]);
    await expect(refusePhotoByStaff(salonId, after.id, OWNER)).resolves.toBe(true);
    expect(await photoExists(after.id)).toBe(false);
    expect((await consentRows(after.id)).find((r) => r.purpose === "zdjecie_karta")?.withdrawnSource).toBe("personel");
    await expect(refusePhotoByStaff(salonId, randomUUID(), OWNER)).resolves.toBe(false);
  });

  it("ogólne wycofanie zgód karty (withdrawConsentsInTx) nie dotyka zgód na zdjęcie", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"]);
    const n = await forSalon(salonId).raw((tx) =>
      withdrawConsentsInTx(tx, salonId, { clientId: photo.clientId, source: "personel", withdrawnBy: OWNER }),
    );
    expect(n).toBe(0);
    expect(await activePhotoConsentScopes(salonId, photo.id)).toEqual(["zdjecie_karta"]);
    expect(await photoExists(photo.id)).toBe(true);
    // Sprzątanie: zdjęcie z aktywną zgodą wycofujemy właściwą ścieżką.
    await withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER });
  });
});

suite("visit-photos/public-link: link klientki (A4b)", () => {
  it("social bez karty: CARD_REQUIRED, żaden wiersz, zdjęcie bez decyzji, link dalej ważny", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_social"])).rejects.toMatchObject({ code: "CARD_REQUIRED" });
    await expect(decidePhotoLink(token, ["zdjecie_galeria"])).rejects.toMatchObject({ code: "CARD_REQUIRED" });
    expect(await consentRows(photo.id)).toEqual([]);
    expect(await photoExists(photo.id)).toBe(true);
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}` });
    // Sprzątanie.
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("podgląd stanu i miniatura niczego nie zmieniają (A4-T2)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    const [before] = await h!.db.select({ hash: visitPhotos.consentTokenHash }).from(visitPhotos).where(eq(visitPhotos.id, photo.id));
    await openPhotoLink(token);
    await expect(readPhotoForLink(token)).resolves.toEqual({ data: Buffer.from([1, 2, 3]), contentType: "image/webp" });
    const [after] = await h!.db.select({ hash: visitPhotos.consentTokenHash }).from(visitPhotos).where(eq(visitPhotos.id, photo.id));
    expect(after!.hash).toBe(before!.hash);
    expect(await consentRows(photo.id)).toEqual([]);
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("trwały link wycofania: skrót w bazie, wycofanie jednym krokiem usuwa zdjęcie, link decyzji → invalid", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    const decided = await decidePhotoLink(token, ["zdjecie_karta", "zdjecie_galeria"]);
    expect(decided).toMatchObject({ status: "decided", granted: ["zdjecie_karta", "zdjecie_galeria"], photoDeleted: false });
    if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
    const withdrawalToken = decided.withdrawalToken;

    // W bazie tylko skrót, w wierszu udzielonej zgody „karta”; pozostałe wiersze mają inne skróty.
    const rows = await h!.db
      .select({ purpose: clientConsents.purpose, token: clientConsents.unsubscribeToken })
      .from(clientConsents)
      .where(eq(clientConsents.visitPhotoId, photo.id));
    const hash = createHash("sha256").update(withdrawalToken, "utf8").digest("base64url");
    expect(rows.find((r) => r.purpose === "zdjecie_karta")?.token).toBe(hash);
    expect(rows.filter((r) => r.token === hash)).toHaveLength(1);
    expect(rows.some((r) => r.token === withdrawalToken)).toBe(false);

    // Link decyzji jest już nieważny; link wycofania nie decyduje.
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoLink(withdrawalToken, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await expect(withdrawPhotoLink(token)).resolves.toEqual({ status: "invalid" });

    // Nie wygasa po 14 dniach (termin dotyczy tylko linku decyzji).
    const later = new Date(Date.now() + PHOTO_CONSENT_LINK_TTL_MS + 60_000);
    await expect(openPhotoLink(withdrawalToken, later)).resolves.toEqual({ status: "active", salonName: `IT ZGZ repo ${RUN}` });

    await expect(withdrawPhotoLink(withdrawalToken)).resolves.toEqual({ status: "withdrawn", salonName: `IT ZGZ repo ${RUN}` });
    expect(await photoExists(photo.id)).toBe(false);
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect((await consentRows(photo.id)).filter((r) => r.decision === "udzielona").map((r) => r.withdrawnSource)).toEqual([
      "link_zdjecia",
      "link_zdjecia",
    ]);
    // Po wycofaniu: stan „withdrawn”, ponowne kliknięcie idempotentne, brak miniatury.
    await expect(openPhotoLink(withdrawalToken)).resolves.toEqual({ status: "withdrawn" });
    await expect(withdrawPhotoLink(withdrawalToken)).resolves.toMatchObject({ status: "withdrawn" });
    await expect(readPhotoForLink(withdrawalToken)).resolves.toBeNull();
  });

  it("link decyzji po terminie: expired, bez miniatury i bez zapisu; flaga wyłączona → invalid", async () => {
    const photo = await newPhoto();
    const issuedAt = new Date(Date.now() - PHOTO_CONSENT_LINK_TTL_MS - 60_000);
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER, issuedAt);
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "expired" });
    await expect(readPhotoForLink(token)).resolves.toBeNull();
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toEqual({ status: "expired" });
    expect(await consentRows(photo.id)).toEqual([]);
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "invalid" });
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  describe("flaga wyłączona (art. 7 ust. 3 RODO): wycofanie działa, decyzja nie", () => {
    const LINK_URL = "http://localhost/api/visit-photos/link";
    async function post(body: unknown) {
      const res = await photoLinkPost(
        new Request(LINK_URL, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost" },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    }

    it("trwały link wycofania → 200, zdjęcie usunięte, wycofanie w rejestrze; bez miniatury", async () => {
      const photo = await newPhoto();
      const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
      const decided = await decidePhotoLink(token, ["zdjecie_karta"]);
      if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
      vi.mocked(logger.info).mockClear();

      vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
      const opened = await post({ action: "open", token: decided.withdrawalToken });
      expect(opened).toEqual({
        status: 200,
        body: { success: true, data: { status: "active", salonName: `IT ZGZ repo ${RUN}`, preview: false } },
      });
      await expect(readPhotoForLink(decided.withdrawalToken)).resolves.toBeNull();

      const withdrawn = await post({ action: "withdraw", token: decided.withdrawalToken });
      expect(withdrawn).toEqual({
        status: 200,
        body: { success: true, data: { status: "withdrawn", salonName: `IT ZGZ repo ${RUN}` } },
      });
      expect(await photoExists(photo.id)).toBe(false);
      expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
      const granted = (await consentRows(photo.id)).filter((r) => r.decision === "udzielona");
      expect(granted.map((r) => r.withdrawnSource)).toEqual(["link_zdjecia"]);
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith("[VisitPhotos] audit", {
        event: "visit_photo.consent_withdrawn",
        salonId,
        photoId: photo.id,
        actorUserId: null,
        reason: "link_zdjecia",
      });
      // Po wycofaniu: stan „withdrawn” także bez flagi, ponowne kliknięcie idempotentne.
      expect(await post({ action: "open", token: decided.withdrawalToken })).toEqual({
        status: 200,
        body: { success: true, data: { status: "withdrawn" } },
      });
      expect((await post({ action: "withdraw", token: decided.withdrawalToken })).status).toBe(200);
    });

    it("link decyzji → 404 bez zapisu (open, decide, withdraw); po włączeniu flagi dalej ważny", async () => {
      const photo = await newPhoto();
      const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
      const [before] = await h!.db.select({ hash: visitPhotos.consentTokenHash }).from(visitPhotos).where(eq(visitPhotos.id, photo.id));

      vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
      expect((await post({ action: "open", token })).status).toBe(404);
      expect((await post({ action: "decide", token, granted: ["zdjecie_karta"] })).status).toBe(404);
      expect((await post({ action: "withdraw", token })).status).toBe(404);
      await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
      expect(await consentRows(photo.id)).toEqual([]);
      expect(await photoExists(photo.id)).toBe(true);
      const [after] = await h!.db.select({ hash: visitPhotos.consentTokenHash }).from(visitPhotos).where(eq(visitPhotos.id, photo.id));
      expect(after!.hash).toBe(before!.hash);

      vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
      await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}` });
      await refusePhotoByStaff(salonId, photo.id, OWNER);
    });
  });
});

// ——— Część 4: SEC-A4b-1, link powiązany z adresem karty ———

async function setCardEmail(clientId: string, email: string | null): Promise<void> {
  await h!.db.update(clients).set({ email }).where(eq(clients.id, clientId));
}

async function tokenHashOf(photoId: string): Promise<string | null> {
  const [row] = await h!.db.select({ hash: visitPhotos.consentTokenHash }).from(visitPhotos).where(eq(visitPhotos.id, photoId));
  return row?.hash ?? null;
}

suite("SEC-A4b-1: link decyzji powiązany z adresem e-mail karty", () => {
  it("podmiana adresu na karcie → link nieważny (podgląd, miniatura, decyzja), bez zapisu", async () => {
    const photo = await newPhoto("Klientka@Example.invalid");
    const { token, recipient } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    expect(recipient).toBe("klientka@example.invalid");
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}` });

    await setCardEmail(photo.clientId, "personel@example.invalid");
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "invalid" });
    await expect(readPhotoForLink(token)).resolves.toBeNull();
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    expect(await consentRows(photo.id)).toEqual([]);
    expect(await photoExists(photo.id)).toBe(true);

    // Adres usunięty z karty: dalej nieważny.
    await setCardEmail(photo.clientId, null);
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "invalid" });

    // Powrót tego samego adresu (inna wielkość liter, spacje) przywraca link klientki.
    await setCardEmail(photo.clientId, "  KLIENTKA@example.invalid ");
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}` });
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toMatchObject({ status: "decided" });
  });

  it("nowy link po zmianie adresu działa tylko dla nowego adresu; stary link nieważny", async () => {
    const photo = await newPhoto();
    const first = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    await setCardEmail(photo.clientId, "nowy@example.invalid");
    const second = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    expect(second.recipient).toBe("nowy@example.invalid");
    await expect(openPhotoLink(first.token)).resolves.toEqual({ status: "invalid" });
    await expect(openPhotoLink(second.token)).resolves.toMatchObject({ status: "pending" });
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("karta bez poprawnego adresu → NO_EMAIL, poprzedni link bez zmian", async () => {
    const photo = await newPhoto();
    await issuePhotoConsentLink(salonId, photo.id, OWNER);
    const before = await tokenHashOf(photo.id);
    for (const email of [null, "bez-malpy"]) {
      await setCardEmail(photo.clientId, email);
      await expect(issuePhotoConsentLink(salonId, photo.id, OWNER)).rejects.toMatchObject({ code: "NO_EMAIL" });
      expect(await tokenHashOf(photo.id)).toBe(before);
    }
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("trwały link wycofania działa po zmianie adresu na karcie (art. 7 ust. 3)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, OWNER);
    const decided = await decidePhotoLink(token, ["zdjecie_karta"]);
    if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
    await setCardEmail(photo.clientId, "inny@example.invalid");
    await expect(openPhotoLink(decided.withdrawalToken)).resolves.toMatchObject({ status: "active" });
    await expect(withdrawPhotoLink(decided.withdrawalToken)).resolves.toMatchObject({ status: "withdrawn" });
    expect(await photoExists(photo.id)).toBe(false);
  });
});
