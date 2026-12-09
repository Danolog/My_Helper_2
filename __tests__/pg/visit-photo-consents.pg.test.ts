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
 *    „przed”, z kopią z folderu własnego salonu pod zakotwiczonym prefiksem (obcy początek adresu → MHC03;
 *    od 0045 reguły INSERT obowiązują rolę aplikacji, właściciel tabeli wstawia wiersz ze źródła);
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
 * Część 5 — migracja 0040: skrót adresu karty przy zdjęciu blokuje wydanie linku po zmianie
 * adresu (`CARD_EMAIL_CHANGED`) i dla zdjęcia bez skrótu; wydanie zapisuje konto personelu i czas
 * oświadczenia; decyzja z linku ma kanał e-mail, skrót adresu odbiorcy oraz konto i czas oświadczenia
 * (wyzwalacz MHC01 sprawdza zgodność z wierszem zdjęcia, pola niezmienne, rola aplikacji bez UPDATE);
 * odmowa personelu bez tych pól; CHECK-i kanału i pary pól.
 *
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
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
import { consentContactHash } from "@/lib/consents/contact";
import { PhotoConsentSalonContactError } from "@/lib/consents/texts";
import { withdrawConsentsInTx } from "@/lib/consents/registry";
import { logger } from "@/lib/logger";
import { clientConsents, clients, galleryPhotos, notifications, salons, user, visitPhotoAuditEvents, visitPhotos } from "@/lib/schema";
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
import { markVisitPhotoPublished } from "@/lib/visit-photos/publication";
import { deleteVisitPhoto } from "@/lib/visit-photos/repository";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; constraint_name?: unknown };

const HASH = "0123456789abcdef".repeat(4);
const OTHER_HASH = "f".repeat(64);
const token43 = () => randomBytes(32).toString("base64url");
/** Skrót adresu karty przy zdjęciu w części 1 (0040); kształt jak consentContactHash. */
const EMAIL_HASH = createHash("sha256").update("klientka@example.invalid", "utf8").digest("base64url");
const PHOTO_PURPOSES = ["zdjecie_karta", "zdjecie_social", "zdjecie_galeria"];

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
  await c.unsafe(`INSERT INTO salons (id, name, owner_id, phone) VALUES ($1::uuid, 'IT ZGZ A', $3, '500600700'), ($2::uuid, 'IT ZGZ B', $4, '500600701')`, [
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
    // 0040: skrót adresu karty i bieżące wydanie linku (konto + czas oświadczenia), z których decyzja kopiuje dowód.
    // 0041: także wersja oświadczenia o adresie potwierdzonego przy wydaniu linku.
    `INSERT INTO visit_photos (salon_id, client_id, object_name, content_hash, client_email_hash, consent_link_issued_by, consent_link_attested_at,
                               consent_link_statement_version)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'u1', now(), '${PHOTO_RECIPIENT_STATEMENT_VERSION}') RETURNING id`,
    [salonId, clientId, `${salonId}/${randomUUID()}.jpg`, HASH, EMAIL_HASH],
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
  /**
   * Dowód odbiorcy i wydającego (0040). Domyślnie dla decyzji z linku zdjęcia: kanał e-mail, a skrót
   * adresu, konto i czas oświadczenia przepisane z wiersza zdjęcia (jak robi aplikacja); dla
   * pozostałych wierszy brak. Jawny obiekt nadpisuje każde pole (do sprawdzania odmów).
   */
  evidence?: {
    channel: string | null;
    contact_hash: string | null;
    link_issued_by: string | null;
    link_attested_at: "photo" | "now" | null;
    /** 0041: wersja oświadczenia; brak pola = z wiersza zdjęcia przy decyzji z linku, inaczej NULL. */
    link_statement_version?: string | null;
  };
};

/** INSERT wiersza rejestru w SAVEPOINT; domyślnie zgoda klienta linkiem na zdjęcie. */
function consentTx(c: Conn, row: ConsentRow) {
  const source = row.source ?? "link_zdjecia";
  // Bez id zdjęcia nie ma z czego przepisać dowodu: wiersz idzie bez kanału (sprawdzają go CHECK-i kształtu).
  const linkDecision = source === "link_zdjecia" && PHOTO_PURPOSES.includes(row.purpose) && row.visit_photo_id != null;
  const ev = row.evidence;
  const fromPhoto = (col: string) => `(SELECT vp.${col} FROM visit_photos vp WHERE vp.id = $9::uuid)`;
  const channel = ev ? "$11" : linkDecision ? "'email'" : "NULL";
  const contact = ev ? "$12" : linkDecision ? fromPhoto("client_email_hash") : "NULL";
  const issuer = ev ? "$13" : linkDecision ? fromPhoto("consent_link_issued_by") : "NULL";
  const attestedMode = ev ? ev.link_attested_at : linkDecision ? "photo" : null;
  const attested = attestedMode === "photo" ? fromPhoto("consent_link_attested_at") : attestedMode === "now" ? "now()" : "NULL";
  const explicitVersion = ev?.link_statement_version;
  const version =
    explicitVersion === undefined ? (linkDecision ? fromPhoto("consent_link_statement_version") : "NULL") : explicitVersion === null ? "NULL" : ev ? "$14" : "NULL";
  return failure(
    c,
    `INSERT INTO client_consents (salon_id, client_id, purpose, source, recorded_by, content_version, unsubscribe_token, confirmed_at, decision, visit_photo_id, photo_hash,
                                  channel, contact_hash, link_issued_by, link_attested_at, link_statement_version)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $3 || '.link.v1', $6, CASE WHEN $7::boolean THEN now() END, $8, $9::uuid, $10,
             ${channel}, ${contact}, ${issuer}, ${attested}, ${version})`,
    [
      row.salon_id,
      row.client_id,
      row.purpose,
      source,
      row.recorded_by ?? null,
      token43(),
      row.confirmed ?? true,
      row.decision ?? "udzielona",
      row.visit_photo_id === undefined ? null : row.visit_photo_id,
      row.photo_hash === undefined ? HASH : row.photo_hash,
      ...(ev ? [ev.channel, ev.contact_hash, ev.link_issued_by] : []),
      ...(ev && typeof explicitVersion === "string" ? [explicitVersion] : []),
    ],
  );
}

/**
 * Ten sam INSERT rolą aplikacji w kontekście salonu wiersza. Od 0042 reguły zapisu wyzwalacza
 * (MHC01) obowiązują rolę aplikacji; właściciel tabeli wstawia wiersz w stanie ze źródła
 * (odtwarzanie kopii, restore-owner-guards.pg).
 */
async function consentTxAsApp(c: Conn, row: ConsentRow) {
  await c.unsafe("SAVEPOINT app_role");
  try {
    await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [row.salon_id]);
    return await consentTx(c, row);
  } finally {
    await c.unsafe("ROLLBACK TO SAVEPOINT app_role");
  }
}

/**
 * Polecenie rolą aplikacji w kontekście salonu (SAVEPOINT): błąd albo null. Od 0045 reguły zapisu
 * wyzwalacza zdjęć (MHC03) przy INSERT obowiązują rolę aplikacji; właściciel tabeli wstawia wiersz
 * w stanie ze źródła (odtwarzanie kopii, restore-visit-photo-guards.pg).
 */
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
      expect((await consentTxAsApp(c, { ...base, visit_photo_id: randomUUID() }))?.code).toBe("MHC01");
      expect((await consentTxAsApp(c, { ...base, visit_photo_id: s.photoId, photo_hash: OTHER_HASH }))?.code).toBe("MHC01");
      expect((await consentTxAsApp(c, { ...base, client_id: s.otherClientId, visit_photo_id: s.photoId }))?.code).toBe("MHC01");
      expect((await consentTxAsApp(c, { ...base, salon_id: s.salonB, visit_photo_id: s.photoId }))?.code).toBe("MHC01");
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

  it("galeria (rola aplikacji): bez zgody, ze zdjęciem „przed”, z kopią spoza folderu salonu → MHC03; poprawny wpis przechodzi", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const insert = (before: string | null, after: string | null) =>
        failureAsApp(c, s.salonA, `INSERT INTO gallery_photos (salon_id, visit_photo_id, before_photo_url, after_photo_url) VALUES ($1::uuid, $2::uuid, $3, $4)`, [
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
const SALON_PHONE = "500600700";
/** Kontakt z profilu salonu w informacji o przetwarzaniu (`salonContactLine`). */
const SALON_CONTACT = `tel. ${SALON_PHONE}`;
/** Wydający link z oświadczeniem, że adres podała klientka. */
const ISSUER = { actorUserId: OWNER, recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION } as const;
let salonId = "";

async function newPhoto(email: string | null = "klientka@example.invalid"): Promise<{ id: string; clientId: string; objectName: string }> {
  const [card] = await h!.db
    .insert(clients)
    .values({ salonId, firstName: "IT", lastName: "ZGZ", email })
    .returning({ id: clients.id });
  const objectName = `${salonId}/${randomUUID()}.jpg`;
  // 0040: skrót adresu karty z chwili zdjęcia, jak w createVisitPhoto.
  const [row] = await h!.db
    .insert(visitPhotos)
    .values({ salonId, clientId: card!.id, objectName, contentHash: HASH, clientEmailHash: consentContactHash("email", email) })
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

/** Wpisy panelu salonu o wycofaniu zgody na zdjęcie dla karty (A6). */
async function withdrawalNotices(clientId: string) {
  const rows = await h!.db
    .select({ type: notifications.type, message: notifications.message, status: notifications.status })
    .from(notifications)
    .where(and(eq(notifications.salonId, salonId), eq(notifications.clientId, clientId), eq(notifications.type, "system")));
  return rows.filter((row) => row.message.startsWith("Zgoda na zdjęcie z wizyty"));
}

async function photoExists(photoId: string): Promise<boolean> {
  const rows = await h!.db.select({ id: visitPhotos.id }).from(visitPhotos).where(eq(visitPhotos.id, photoId));
  return rows.length === 1;
}

beforeAll(async () => {
  if (!h) return;
  await h.db.insert(user).values({ id: OWNER, name: "IT ZGZ repo", email: `${OWNER}@example.invalid` });
  // Kontakt salonu do informacji o przetwarzaniu na stronie zdjęcia (bez niego strona daje błąd).
  const [s] = await h.db.insert(salons).values({ name: `IT ZGZ repo ${RUN}`, ownerId: OWNER, phone: SALON_PHONE }).returning();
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
    const { token, expiresAt } = await issuePhotoConsentLink(salonId, photo.id, ISSUER, now);
    expect(expiresAt.getTime()).toBe(now.getTime() + PHOTO_CONSENT_LINK_TTL_MS);
    const [row] = await h!.db
      .select({ hash: visitPhotos.consentTokenHash, exp: visitPhotos.consentTokenExpiresAt })
      .from(visitPhotos)
      .where(eq(visitPhotos.id, photo.id));
    expect(row!.hash).toBe(createHash("sha256").update(token, "utf8").digest("base64url"));
    expect(row!.hash).not.toBe(token);
    expect(row!.exp?.getTime()).toBe(expiresAt.getTime());
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
    await expect(issuePhotoConsentLink(salonId, photo.id, ISSUER)).rejects.toBeInstanceOf(PhotoConsentError);
  });

  it("decyzja: wiersz na każdy zakres z wersją treści i skrótem; token jednorazowy; aktywne zakresy", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_galeria", "zdjecie_karta"])).resolves.toEqual({
      status: "decided",
      granted: ["zdjecie_galeria", "zdjecie_karta"],
      photoDeleted: false,
      withdrawalToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      photoId: photo.id,
      clientId: photo.clientId,
      recipientHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(await consentRows(photo.id)).toEqual([
      { purpose: "zdjecie_galeria", decision: "udzielona", source: "link_zdjecia", contentVersion: "zdjecie_galeria.link.v1", withdrawnSource: null, photoHash: HASH },
      { purpose: "zdjecie_karta", decision: "udzielona", source: "link_zdjecia", contentVersion: "zdjecie_karta.link.v1", withdrawnSource: null, photoHash: HASH },
      { purpose: "zdjecie_social", decision: "odmowa", source: "link_zdjecia", contentVersion: "zdjecie_social.link.v1", withdrawnSource: null, photoHash: HASH },
    ]);
    expect(await activePhotoConsentScopes(salonId, photo.id)).toEqual(["zdjecie_karta", "zdjecie_galeria"]);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_social"])).resolves.toEqual({ status: "invalid" });
    await expect(issuePhotoConsentLink(salonId, photo.id, ISSUER)).rejects.toMatchObject({ code: "ALREADY_DECIDED" });
  });

  it("odmowa wszystkiego: zdjęcie i obiekt usunięte od razu, odmowy zostają w rejestrze", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await expect(decidePhotoConsentByToken(salonId, token, [])).resolves.toEqual({
      status: "decided",
      granted: [],
      photoDeleted: true,
      withdrawalToken: null,
      photoId: photo.id,
      clientId: photo.clientId,
      recipientHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(await photoExists(photo.id)).toBe(false);
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect((await consentRows(photo.id)).map((r) => r.decision)).toEqual(["odmowa", "odmowa", "odmowa"]);
  });

  it("wygasły link → expired bez zapisu; zły kształt, obcy salon → invalid", async () => {
    const photo = await newPhoto();
    const issuedAt = new Date(Date.now() - PHOTO_CONSENT_LINK_TTL_MS - 60_000);
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER, issuedAt);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toEqual({ status: "expired" });
    expect(await consentRows(photo.id)).toEqual([]);
    await expect(decidePhotoConsentByToken(salonId, "krótki", ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoConsentByToken(randomUUID(), token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
  });
});

suite("visit-photos/consents: wycofanie i odmowa przez personel", () => {
  it("wycofanie: kopia publiczna, wpis galerii, obiekt i wiersz usunięte w jednej transakcji; ślad w rejestrze", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria", "zdjecie_social"]);
    const copy = `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.webp`;
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: copy });

    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: true,
      withdrawn: 3,
      notice: { clientId: photo.clientId, wasPublished: false, recipientHash: consentContactHash("email", "klientka@example.invalid") },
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
    // Idempotentne: bez drugiego powiadomienia salonu.
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: false,
      withdrawn: 0,
      notice: null,
    });
    expect(await withdrawalNotices(photo.clientId)).toHaveLength(1);
  });

  it("A6: wycofanie zapisuje w tej samej transakcji wpis w panelu salonu z kartą klientki", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"]);
    await withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null });
    const [notice] = await withdrawalNotices(photo.clientId);
    expect(notice).toMatchObject({ type: "system", status: "sent" });
    expect(notice!.message).toContain("wycofana linkiem z e-maila");
    expect(notice!.message).not.toContain("Usuń post");
  });

  it("A6: zdjęcie oznaczone jako opublikowane → wpis w panelu z zadaniem „usuń post”", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_social"]);
    await markVisitPhotoPublished(salonId, photo.id, { caption: "Efekt", captionSource: "szablon" });
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER })).resolves.toMatchObject({
      photoDeleted: true,
      notice: { clientId: photo.clientId, wasPublished: true },
    });
    const [notice] = await withdrawalNotices(photo.clientId);
    expect(notice!.message).toContain("wycofana w panelu salonu");
    expect(notice!.message).toContain("Usuń post z Instagrama i Facebooka");
  });

  it("A6: błąd w transakcji wycofania → brak wpisu w panelu (wpis tylko razem z wycofaniem)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg` });
    storage.deleteFile.mockRejectedValue(new Error("public down"));
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).rejects.toThrow();
    expect(await withdrawalNotices(photo.clientId)).toEqual([]);
  });

  it("błąd zasobnika publicznego → nic nie znika (transakcja wycofana)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg` });
    storage.deleteFile.mockRejectedValue(new Error("public down"));
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER })).rejects.toThrow();
    expect(await photoExists(photo.id)).toBe(true);
    expect((await consentRows(photo.id)).every((r) => r.withdrawnSource === null)).toBe(true);
  });

  it("nierozpoznana kopia (inny zasobnik niż bieżący sterownik): wycofanie przechodzi (art. 7 ust. 3), ślad do ręcznego sprzątnięcia", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", "zdjecie_galeria"]);
    await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photo.id, afterPhotoUrl: copyOf(salonId) });
    await expect(withdrawPhotoConsent(salonId, photo.id, { source: "link_zdjecia", withdrawnBy: null })).resolves.toEqual({
      photoDeleted: true,
      withdrawn: 2,
      notice: { clientId: photo.clientId, wasPublished: false, recipientHash: consentContactHash("email", "klientka@example.invalid") },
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
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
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
    const { token } = await issuePhotoConsentLink(salonId, after.id, ISSUER);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"]);
    await expect(refusePhotoByStaff(salonId, after.id, OWNER)).resolves.toBe(true);
    expect(await photoExists(after.id)).toBe(false);
    expect((await consentRows(after.id)).find((r) => r.purpose === "zdjecie_karta")?.withdrawnSource).toBe("personel");
    await expect(refusePhotoByStaff(salonId, randomUUID(), OWNER)).resolves.toBe(false);
  });

  it("ogólne wycofanie zgód karty (withdrawConsentsInTx) nie dotyka zgód na zdjęcie", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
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
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_social"])).rejects.toMatchObject({ code: "CARD_REQUIRED" });
    await expect(decidePhotoLink(token, ["zdjecie_galeria"])).rejects.toMatchObject({ code: "CARD_REQUIRED" });
    expect(await consentRows(photo.id)).toEqual([]);
    expect(await photoExists(photo.id)).toBe(true);
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT });
    // Sprzątanie.
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("podgląd stanu i miniatura niczego nie zmieniają (A4-T2)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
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
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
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
    await expect(openPhotoLink(withdrawalToken, later)).resolves.toEqual({ status: "active", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT });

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
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER, issuedAt);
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
      const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
      const decided = await decidePhotoLink(token, ["zdjecie_karta"]);
      if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
      vi.mocked(logger.info).mockClear();

      vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
      const opened = await post({ action: "open", token: decided.withdrawalToken });
      expect(opened).toEqual({
        status: 200,
        body: { success: true, data: { status: "active", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT, preview: false } },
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
      const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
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
      await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT });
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
    const { token, recipient } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    expect(recipient).toBe("klientka@example.invalid");
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT });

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
    await expect(openPhotoLink(token)).resolves.toEqual({ status: "pending", salonName: `IT ZGZ repo ${RUN}`, salonContact: SALON_CONTACT });
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toMatchObject({ status: "decided" });
  });

  it("po zmianie adresu nowy link nie powstaje (CARD_EMAIL_CHANGED); stary link nieważny", async () => {
    const photo = await newPhoto();
    const first = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await setCardEmail(photo.clientId, "nowy@example.invalid");
    const before = await tokenHashOf(photo.id);
    await expect(issuePhotoConsentLink(salonId, photo.id, ISSUER)).rejects.toMatchObject({ code: "CARD_EMAIL_CHANGED" });
    expect(await tokenHashOf(photo.id)).toBe(before);
    await expect(openPhotoLink(first.token)).resolves.toEqual({ status: "invalid" });
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("karta bez poprawnego adresu → NO_EMAIL, poprzedni link bez zmian", async () => {
    const photo = await newPhoto();
    await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    const before = await tokenHashOf(photo.id);
    for (const email of [null, "bez-malpy"]) {
      await setCardEmail(photo.clientId, email);
      await expect(issuePhotoConsentLink(salonId, photo.id, ISSUER)).rejects.toMatchObject({ code: "NO_EMAIL" });
      expect(await tokenHashOf(photo.id)).toBe(before);
    }
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("trwały link wycofania działa po zmianie adresu na karcie (art. 7 ust. 3)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    const decided = await decidePhotoLink(token, ["zdjecie_karta"]);
    if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
    await setCardEmail(photo.clientId, "inny@example.invalid");
    await expect(openPhotoLink(decided.withdrawalToken)).resolves.toMatchObject({ status: "active" });
    await expect(withdrawPhotoLink(decided.withdrawalToken)).resolves.toMatchObject({ status: "withdrawn" });
    expect(await photoExists(photo.id)).toBe(false);
  });

  it("salon bez kontaktu w profilu: decyzja daje błąd, wycofanie działa (art. 7 ust. 3)", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    const decided = await decidePhotoLink(token, ["zdjecie_karta"]);
    if (decided.status !== "decided" || !decided.withdrawalToken) throw new Error("brak linku wycofania");
    const pending = await newPhoto();
    const pendingLink = await issuePhotoConsentLink(salonId, pending.id, ISSUER);
    await h!.db.update(salons).set({ phone: null, email: null, address: null, city: null }).where(eq(salons.id, salonId));
    try {
      await expect(openPhotoLink(pendingLink.token)).rejects.toBeInstanceOf(PhotoConsentSalonContactError);
      await expect(openPhotoLink(decided.withdrawalToken)).resolves.toEqual({
        status: "active",
        salonName: `IT ZGZ repo ${RUN}`,
        salonContact: null,
      });
      // Miniatura przy wycofaniu nie pada przez brak kontaktu.
      await expect(readPhotoForLink(decided.withdrawalToken)).resolves.toBeDefined();
      await expect(withdrawPhotoLink(decided.withdrawalToken)).resolves.toMatchObject({ status: "withdrawn" });
      expect(await photoExists(photo.id)).toBe(false);
    } finally {
      await h!.db.update(salons).set({ phone: SALON_PHONE }).where(eq(salons.id, salonId));
    }
    await refusePhotoByStaff(salonId, pending.id, OWNER);
  });
});

// ——— Część 5: migracja 0040 ———

suite("0040: dowód odbiorcy i wydającego w bazie", () => {
  async function asApp(c: Conn, salonId: string, query: string, params: unknown[]) {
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

  const good = { channel: "email", contact_hash: EMAIL_HASH, link_issued_by: "u1", link_attested_at: "photo" as const };

  it.each([
    ["bez kanału i dowodu", { channel: null, contact_hash: null, link_issued_by: null, link_attested_at: null }],
    ["inny skrót adresu niż przy zdjęciu", { ...good, contact_hash: token43() }],
    ["inne konto niż wydające link", { ...good, link_issued_by: "u2" }],
    ["inny czas oświadczenia niż przy wydaniu", { ...good, link_attested_at: "now" as const }],
    ["bez konta i czasu oświadczenia", { ...good, link_issued_by: null, link_attested_at: null }],
    ["bez wersji oświadczenia (0041)", { ...good, link_statement_version: null }],
    ["inna wersja oświadczenia niż przy wydaniu (0041)", { ...good, link_statement_version: "zdjecie.adres.v0" }],
  ])("decyzja z linku %s → MHC01", async (_name, evidence) => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      // Czas oświadczenia przy zdjęciu różny od now() tej transakcji (wariant „inny czas”).
      await c.unsafe(`UPDATE visit_photos SET consent_link_attested_at = now() - interval '1 minute' WHERE id = $1::uuid`, [s.photoId]);
      const err = await consentTxAsApp(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId, evidence });
      expect(err?.code).toBe("MHC01");
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId, evidence: good })).toBeNull();
    });
  });

  it("zdjęcie bez skrótu adresu albo bez wydania linku → decyzja z linku MHC01", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      await c.unsafe(`UPDATE visit_photos SET client_email_hash = NULL WHERE id = $1::uuid`, [s.photoId]);
      expect((await consentTxAsApp(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId }))?.code).toBe("MHC01");
      const other = await photoTx(c, s.salonA, s.clientId);
      await c.unsafe(`UPDATE visit_photos SET consent_link_issued_by = NULL, consent_link_attested_at = NULL, consent_link_statement_version = NULL WHERE id = $1::uuid`, [other]);
      expect((await consentTxAsApp(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: other }))?.code).toBe("MHC01");
    });
  });

  it("0041: zdjęcie z wydanym linkiem, ale bez wersji oświadczenia → decyzja z linku MHC01; z wersją → wersja skopiowana", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      await c.unsafe(`UPDATE visit_photos SET consent_link_statement_version = NULL WHERE id = $1::uuid`, [s.photoId]);
      expect((await consentTxAsApp(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId }))?.code).toBe("MHC01");
      const other = await photoTx(c, s.salonA, s.clientId);
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: other })).toBeNull();
      const rows = (await c.unsafe(`SELECT link_statement_version AS v FROM client_consents WHERE visit_photo_id = $1::uuid`, [other])) as Array<{ v: string }>;
      expect(rows).toEqual([{ v: PHOTO_RECIPIENT_STATEMENT_VERSION }]);
      // Wersja bez wydającego link (CHECK) i wersja spoza wzorca (CHECK) na wierszu zdjęcia.
      const orphan = await failure(c, `UPDATE visit_photos SET consent_link_issued_by = NULL, consent_link_attested_at = NULL WHERE id = $1::uuid`, [other]);
      expect(orphan?.constraint_name).toBe("visit_photos_consent_link_statement_version");
      const badShape = await failure(c, `UPDATE visit_photos SET consent_link_statement_version = 'Zła wersja' WHERE id = $1::uuid`, [other]);
      expect(badShape?.constraint_name).toBe("visit_photos_consent_link_statement_version");
    });
  });

  it("CHECK-i: kanał e-mail tylko w decyzji z linku zdjęcia; konto wydającego parą z czasem i tylko przy linku", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      const refusal = { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_social", source: "personel", recorded_by: "u1", decision: "odmowa", visit_photo_id: s.photoId };
      const withEmail = await consentTx(c, { ...refusal, evidence: { channel: "email", contact_hash: EMAIL_HASH, link_issued_by: null, link_attested_at: null } });
      expect(withEmail?.constraint_name).toBe("client_consents_channel_by_purpose");
      const withIssuer = await consentTx(c, { ...refusal, evidence: { channel: null, contact_hash: null, link_issued_by: "u1", link_attested_at: "now" } });
      expect(withIssuer?.constraint_name).toBe("client_consents_link_issuer_scope");
      const sms = await consentTxAsApp(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId, evidence: { ...good, channel: "sms" } });
      // Wyzwalacz (BEFORE) odrzuca decyzję z linku z kanałem innym niż e-mail, zanim zadziałają CHECK-i.
      expect(sms?.code).toBe("MHC01");
      const half = await failure(c, `UPDATE visit_photos SET consent_link_attested_at = NULL WHERE id = $1::uuid`, [s.photoId]);
      expect(half?.constraint_name).toBe("visit_photos_consent_link_issuer_pair");
      const badHash = await failure(c, `UPDATE visit_photos SET client_email_hash = 'x' WHERE id = $1::uuid`, [s.photoId]);
      expect(badHash?.constraint_name).toBe("visit_photos_client_email_hash_format");
      // Odmowa personelu bez dowodu przechodzi jak dotąd.
      expect(await consentTx(c, refusal)).toBeNull();
    });
  });

  it("dowód niezmienny (MHC01 dla każdej roli); rola aplikacji: UPDATE wydania linku tak, skrótu i dowodu w rejestrze nie (42501)", async () => {
    await inRolledBackTx(async (c) => {
      const s = await seedTx(c);
      expect(await consentTx(c, { salon_id: s.salonA, client_id: s.clientId, purpose: "zdjecie_karta", visit_photo_id: s.photoId })).toBeNull();
      const where = `WHERE visit_photo_id = '${s.photoId}'::uuid`;
      for (const set of [`link_issued_by = 'u2'`, `link_attested_at = now() - interval '1 day'`, `contact_hash = '${token43()}'`, `link_statement_version = 'zdjecie.adres.v9'`]) {
        expect((await failure(c, `UPDATE client_consents SET ${set} ${where}`))?.code, set).toBe("MHC01");
      }
      for (const set of [`link_issued_by = 'u2'`, `channel = NULL`, `contact_hash = NULL`, `link_statement_version = 'zdjecie.adres.v9'`]) {
        expect(await asApp(c, s.salonA, `UPDATE client_consents SET ${set} ${where}`, []), set).toBe("42501");
      }
      const other = await photoTx(c, s.salonA, s.clientId);
      expect(await asApp(c, s.salonA, `UPDATE visit_photos SET client_email_hash = $2 WHERE id = $1::uuid`, [other, token43()])).toBe("42501");
      expect(
        await asApp(
          c,
          s.salonA,
          `UPDATE visit_photos SET consent_link_issued_by = 'u2', consent_link_attested_at = now(), consent_link_statement_version = 'zdjecie.adres.v1' WHERE id = $1::uuid`,
          [other],
        ),
      ).toBeNull();
    });
  });
});

suite("0040: wydanie linku i decyzja w repozytorium", () => {
  async function photoState(photoId: string) {
    const [row] = await h!.db
      .select({
        hash: visitPhotos.consentTokenHash,
        issuedBy: visitPhotos.consentLinkIssuedBy,
        attestedAt: sql<string | null>`${visitPhotos.consentLinkAttestedAt}::text`,
      })
      .from(visitPhotos)
      .where(eq(visitPhotos.id, photoId));
    return row!;
  }

  it("wydanie zapisuje konto i czas oświadczenia; decyzja: kanał e-mail, skrót adresu odbiorcy, konto i czas z wydania", async () => {
    const photo = await newPhoto("  Klientka@Example.invalid ");
    await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    // Ponowne wydanie przez inne konto: dowód wskazuje wydającego ważny (ostatni) link.
    const second = { ...ISSUER, actorUserId: `${OWNER}-recepcja` } as const;
    const { token } = await issuePhotoConsentLink(salonId, photo.id, second);
    const issued = await photoState(photo.id);
    expect(issued.issuedBy).toBe(second.actorUserId);
    expect(issued.attestedAt).not.toBeNull();

    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toMatchObject({ status: "decided" });
    const rows = await h!.db
      .select({
        channel: clientConsents.channel,
        contactHash: clientConsents.contactHash,
        linkIssuedBy: clientConsents.linkIssuedBy,
        linkAttestedAt: sql<string | null>`${clientConsents.linkAttestedAt}::text`,
      })
      .from(clientConsents)
      .where(eq(clientConsents.visitPhotoId, photo.id));
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toEqual({
        channel: "email",
        contactHash: consentContactHash("email", "klientka@example.invalid"),
        linkIssuedBy: second.actorUserId,
        linkAttestedAt: issued.attestedAt,
      });
    }
    await withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER });
  });

  it("adres zmieniony po zdjęciu albo karta bez adresu przy zdjęciu → CARD_EMAIL_CHANGED, nic nie zapisane", async () => {
    const changed = await newPhoto();
    await setCardEmail(changed.clientId, "personel@example.invalid");
    await expect(issuePhotoConsentLink(salonId, changed.id, ISSUER)).rejects.toMatchObject({ code: "CARD_EMAIL_CHANGED" });
    expect(await photoState(changed.id)).toEqual({ hash: null, issuedBy: null, attestedAt: null });

    // Adres dopisany do karty dopiero po zdjęciu: zdjęcie nie ma skrótu, link nie powstaje.
    const noEmailAtPhoto = await newPhoto(null);
    await setCardEmail(noEmailAtPhoto.clientId, "klientka@example.invalid");
    await expect(issuePhotoConsentLink(salonId, noEmailAtPhoto.id, ISSUER)).rejects.toMatchObject({ code: "CARD_EMAIL_CHANGED" });

    // Powrót adresu z chwili zdjęcia (inna wielkość liter) odblokowuje wydanie.
    await setCardEmail(changed.clientId, "KLIENTKA@example.invalid");
    await expect(issuePhotoConsentLink(salonId, changed.id, ISSUER)).resolves.toMatchObject({ recipient: "klientka@example.invalid" });
    for (const id of [changed.id, noEmailAtPhoto.id]) await refusePhotoByStaff(salonId, id, OWNER);
  });

  it("bez oświadczenia personelu → RECIPIENT_NOT_CONFIRMED przed bazą", async () => {
    const photo = await newPhoto();
    const unconfirmed = { actorUserId: OWNER, recipientConfirmed: false } as unknown as typeof ISSUER;
    await expect(issuePhotoConsentLink(salonId, photo.id, unconfirmed)).rejects.toMatchObject({ code: "RECIPIENT_NOT_CONFIRMED" });
    expect(await photoState(photo.id)).toEqual({ hash: null, issuedBy: null, attestedAt: null });
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("odmowa personelu: wiersze bez kanału, skrótu i konta wydającego", async () => {
    const photo = await newPhoto();
    await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await refusePhotoByStaff(salonId, photo.id, OWNER);
    const rows = await h!.db
      .select({ channel: clientConsents.channel, contactHash: clientConsents.contactHash, linkIssuedBy: clientConsents.linkIssuedBy })
      .from(clientConsents)
      .where(eq(clientConsents.visitPhotoId, photo.id));
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toEqual({ channel: null, contactHash: null, linkIssuedBy: null });
  });

  it("link wydany przed 0040 (token bez konta wydającego) → decyzja invalid, bez zapisu", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await h!.db
      .update(visitPhotos)
      .set({ consentLinkIssuedBy: null, consentLinkAttestedAt: null, consentLinkStatementVersion: null })
      .where(eq(visitPhotos.id, photo.id));
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    expect(await consentRows(photo.id)).toEqual([]);
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("0041: link wydany przed zapisem wersji oświadczenia → decyzja invalid, bez zapisu", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    await h!.db.update(visitPhotos).set({ consentLinkStatementVersion: null }).where(eq(visitPhotos.id, photo.id));
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    expect(await consentRows(photo.id)).toEqual([]);
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("0041: wersja oświadczenia spoza wzorca → RECIPIENT_NOT_CONFIRMED przed bazą", async () => {
    const photo = await newPhoto();
    await expect(issuePhotoConsentLink(salonId, photo.id, { ...ISSUER, statementVersion: "Zła wersja" })).rejects.toMatchObject({
      code: "RECIPIENT_NOT_CONFIRMED",
    });
    expect(await photoState(photo.id)).toEqual({ hash: null, issuedBy: null, attestedAt: null });
    await refusePhotoByStaff(salonId, photo.id, OWNER);
  });

  it("0041: wersja oświadczenia na zdjęciu i w każdym wierszu decyzji; ślad decyzji w tabeli śladu", async () => {
    const photo = await newPhoto();
    const { token } = await issuePhotoConsentLink(salonId, photo.id, ISSUER);
    const [stored] = await h!.db
      .select({ v: visitPhotos.consentLinkStatementVersion })
      .from(visitPhotos)
      .where(eq(visitPhotos.id, photo.id));
    expect(stored).toEqual({ v: PHOTO_RECIPIENT_STATEMENT_VERSION });
    await expect(decidePhotoConsentByToken(salonId, token, ["zdjecie_karta"])).resolves.toMatchObject({ status: "decided" });
    const versions = await h!.db
      .select({ v: clientConsents.linkStatementVersion })
      .from(clientConsents)
      .where(eq(clientConsents.visitPhotoId, photo.id));
    expect(versions).toHaveLength(3);
    for (const row of versions) expect(row).toEqual({ v: PHOTO_RECIPIENT_STATEMENT_VERSION });
    const audit = await h!.db
      .select({ event: visitPhotoAuditEvents.event, version: visitPhotoAuditEvents.statementVersion })
      .from(visitPhotoAuditEvents)
      .where(eq(visitPhotoAuditEvents.photoId, photo.id));
    // Wydanie samo nie pisze śladu (pisze go wysyłka e-maila z kanałem); decyzja pisze w swojej transakcji.
    expect(audit).toEqual([expect.objectContaining({ event: "visit_photo.consent_decided", version: null })]);
    await withdrawPhotoConsent(salonId, photo.id, { source: "personel", withdrawnBy: OWNER });
  });
});
