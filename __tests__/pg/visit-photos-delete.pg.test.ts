/**
 * Zdjęcia wizyt (A2b) — ścieżki usuwania na PRAWDZIWYM Postgresie:
 * 1. `DELETE /api/clients/[id]` (RODO): zdjęcie przypięte do karty i zdjęcie przypięte
 *    tylko do wizyty tej karty znikają (obiekt przez `deletePrivate`, potem wiersz), karta
 *    znika, odpowiedź 200; błąd `deletePrivate` → 500, karta i zdjęcia zostają; kontrola:
 *    surowy DELETE karty ze zdjęciem → 23503 (klucz NO ACTION z 0036 działa);
 * 2. retencja w cronie (`cleanupExpiredVisitPhotos`): zdjęcie starsze niż 32 dni znika
 *    razem z obiektem, świeże zostaje, starsze z wpisem galerii zostaje (decyzja A3);
 * 3. teardown E2E (`purgeE2eAppointments`): wizyta `[E2E]` ze zdjęciem znika razem
 *    ze zdjęciem (bez 23503);
 * 4. (A3, warunek Z2) usunięcie karty, której zdjęcie ma wpis galerii (kopię publiczną po
 *    zgodzie): 200, kopia publiczna usunięta (`deleteFile`), wpis galerii, obiekt i wiersz
 *    znikają w tej samej transakcji, zgody na zdjęcie zostają jako ślad z wycofaniem
 *    `usuniecie_klienta`; błąd zasobnika publicznego → 500 i nic nie znika; kopia, której
 *    aplikacja nie umie usunąć (inne źródło niż bieżący sterownik) → 200 bez blokady (art. 17),
 *    plik zostaje do ręcznego sprzątnięcia.
 *
 * Zasobnik prywatny zmockowany (`deletePrivate` — spy); sesja zmockowana; baza prawdziwa.
 * Dane: użytkownicy `it-t3-vpdel-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "@/app/api/clients/[id]/route";
import { account, appointments, clientConsents, clients, employees, galleryPhotos, salons, user, visitPhotos } from "@/lib/schema";
import { cleanupExpiredVisitPhotos } from "@/lib/server/system";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import { E2E_MARKER, purgeE2eAppointments } from "../../tests/e2e-cleanup";
import { createMockRequest, createRouteParams, parseResponse } from "../api/helpers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ salonId: "", userId: "" }));
const storage = vi.hoisted(() => ({ deletePrivate: vi.fn(), deleteFile: vi.fn() }));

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
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: async () => ({ user: { id: ctl.userId } }) } },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: async () => ({ salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId }),
  hasFeatureAccess: async () => false,
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/storage-private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-private")>()),
  deletePrivate: (...a: unknown[]) => storage.deletePrivate(...a),
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  deleteFile: (...a: unknown[]) => storage.deleteFile(...a),
}));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-vpdel-${RUN}`;
const PASSWORD = `IT-haslo-${RUN}`;
const HASH = "0123456789abcdef".repeat(4);
const DAY_MS = 24 * 60 * 60_000;

let salonId = "";
let employeeId = "";
let slot = 0;

const deleteReq = (clientId: string) =>
  createMockRequest(`http://localhost/api/clients/${clientId}`, { method: "DELETE", body: { password: PASSWORD } });

/** Wizyta w przeszłości (bez blokady „przyszłe wizyty”), każda w osobnym terminie. */
async function pastAppointment(fields: { clientId?: string | null; notes?: string | null } = {}) {
  const start = new Date(Date.UTC(2020, 0, 1, 8) + slot++ * 3_600_000);
  const [row] = await h!.db
    .insert(appointments)
    .values({
      salonId,
      employeeId,
      clientId: fields.clientId ?? null,
      startTime: start,
      endTime: new Date(start.getTime() + 1_800_000),
      status: "completed",
      notes: fields.notes ?? null,
    })
    .returning({ id: appointments.id });
  return row!.id;
}

/** Konto wydające link w danych testu (tekst, bez klucza obcego). */
const OWNER_EVIDENCE = "it-vpdel-issuer";

async function insertPhoto(fields: { clientId?: string | null; appointmentId?: string | null; createdAt?: Date }) {
  const [row] = await h!.db
    .insert(visitPhotos)
    .values({
      salonId,
      clientId: fields.clientId ?? null,
      appointmentId: fields.appointmentId ?? null,
      objectName: `${salonId}/${randomUUID()}.jpg`,
      contentHash: HASH,
      // 0040: skrót adresu karty i wydany link — dowód, który kopiuje decyzja z linku.
      clientEmailHash: randomBytes(32).toString("base64url"),
      consentLinkIssuedBy: OWNER_EVIDENCE,
      consentLinkAttestedAt: sql`now()`,
      // 0041: wersja oświadczenia o adresie z wydania linku (decyzja ją kopiuje).
      consentLinkStatementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION,
      ...(fields.createdAt ? { createdAt: fields.createdAt } : {}),
    })
    .returning({ id: visitPhotos.id, objectName: visitPhotos.objectName });
  return row!;
}

/** Aktywna zgoda klienta na galerię dla zdjęcia (0038) i wpis galerii z kopią z folderu salonu. */
async function publishToGallery(photoId: string, clientId: string, copyUrl?: string): Promise<string> {
  await h!.db.insert(clientConsents).values({
    salonId,
    clientId,
    purpose: "zdjecie_galeria",
    source: "link_zdjecia",
    contentVersion: "zdjecie_galeria.link.v1",
    unsubscribeToken: randomBytes(32).toString("base64url"),
    grantedAt: sql`now()`,
    confirmedAt: sql`now()`,
    visitPhotoId: photoId,
    photoHash: HASH,
    // 0040: kanał, skrót adresu odbiorcy oraz konto i czas oświadczenia z wydania linku (wyzwalacz MHC01).
    channel: "email",
    contactHash: sql`(SELECT ${visitPhotos.clientEmailHash} FROM ${visitPhotos} WHERE ${visitPhotos.id} = ${photoId})`,
    linkIssuedBy: OWNER_EVIDENCE,
    linkStatementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION,
    linkAttestedAt: sql`(SELECT ${visitPhotos.consentLinkAttestedAt} FROM ${visitPhotos} WHERE ${visitPhotos.id} = ${photoId})`,
  });
  const url = copyUrl ?? `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`;
  await h!.db.insert(galleryPhotos).values({ salonId, visitPhotoId: photoId, afterPhotoUrl: url });
  return url;
}

async function photoIdsLeft(ids: string[]) {
  const rows = await h!.db.select({ id: visitPhotos.id }).from(visitPhotos).where(inArray(visitPhotos.id, ids));
  return rows.map((r) => r.id).sort();
}

async function newClient() {
  const [row] = await h!.db.insert(clients).values({ salonId, firstName: "IT", lastName: "VP" }).returning({ id: clients.id });
  return row!.id;
}

const pgCode = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.cause?.code ?? err.code;
};

const suite = h ? describe : describe.skip;

beforeAll(async () => {
  if (!h) return;
  const db = h.db;
  await db.insert(user).values({ id: OWNER, name: "IT T3 vpdel", email: `${OWNER}@example.invalid` });
  const now = new Date();
  await db.insert(account).values({
    id: `${OWNER}-acc`,
    accountId: OWNER,
    providerId: "credential",
    userId: OWNER,
    password: await hashPassword(PASSWORD),
    createdAt: now,
    updatedAt: now,
  });
  const [s] = await db.insert(salons).values({ name: `IT T3 vpdel ${RUN}`, ownerId: OWNER }).returning();
  salonId = s!.id;
  const [e] = await db.insert(employees).values({ salonId, firstName: "IT", lastName: "VP" }).returning();
  employeeId = e!.id;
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
  ctl.salonId = salonId;
  ctl.userId = OWNER;
  storage.deletePrivate.mockReset();
  storage.deletePrivate.mockResolvedValue(undefined);
  storage.deleteFile.mockReset();
  storage.deleteFile.mockResolvedValue(undefined);
  // Dysk lokalny jako źródło kopii publicznej (`/uploads/…`), jak w testach upload-url.
  for (const key of ["STORAGE_DRIVER", "GCS_BUCKET", "GCS_PUBLIC_BASE_URL", "BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

suite("DELETE /api/clients/[id]: zdjęcia karty i jej wizyt", () => {
  it("zdjęcie karty i zdjęcie tylko z wizyty karty znikają (obiekt, potem wiersz); 200", async () => {
    const clientId = await newClient();
    const apptId = await pastAppointment({ clientId });
    const byClient = await insertPhoto({ clientId });
    const byVisit = await insertPhoto({ appointmentId: apptId });

    const { status, body } = await parseResponse(await route.DELETE(deleteReq(clientId), createRouteParams(clientId)));

    expect(status, JSON.stringify(body)).toBe(200);
    expect(await photoIdsLeft([byClient.id, byVisit.id])).toEqual([]);
    expect(storage.deletePrivate).toHaveBeenCalledTimes(2);
    expect(storage.deletePrivate.mock.calls.map((c) => c[1]).sort()).toEqual([byClient.objectName, byVisit.objectName].sort());
    for (const call of storage.deletePrivate.mock.calls) expect(call[0]).toBe(salonId);
    const left = await h!.db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
    expect(left).toEqual([]);
  });

  it("błąd usunięcia obiektu → 500, karta i zdjęcie zostają (transakcja wycofana)", async () => {
    const clientId = await newClient();
    const photo = await insertPhoto({ clientId });
    storage.deletePrivate.mockRejectedValue(new Error("gcs down"));

    const { status } = await parseResponse(await route.DELETE(deleteReq(clientId), createRouteParams(clientId)));

    expect(status).toBe(500);
    expect(await photoIdsLeft([photo.id])).toEqual([photo.id]);
    const left = await h!.db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
    expect(left).toHaveLength(1);
  });

  it("zdjęcie w galerii (A3, Z2): 200; kopia publiczna, wpis galerii, obiekt i wiersz znikają; zgoda wycofana jako ślad", async () => {
    const clientId = await newClient();
    const photo = await insertPhoto({ clientId });
    const copyUrl = await publishToGallery(photo.id, clientId);

    const { status, body } = await parseResponse(await route.DELETE(deleteReq(clientId), createRouteParams(clientId)));

    expect(status, JSON.stringify(body)).toBe(200);
    expect(storage.deleteFile).toHaveBeenCalledWith(copyUrl);
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect(await photoIdsLeft([photo.id])).toEqual([]);
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toEqual([]);
    const trail = await h!.db
      .select({ withdrawnSource: clientConsents.withdrawnSource, clientId: clientConsents.clientId })
      .from(clientConsents)
      .where(and(eq(clientConsents.salonId, salonId), eq(clientConsents.visitPhotoId, photo.id)));
    expect(trail).toEqual([{ withdrawnSource: "usuniecie_klienta", clientId: null }]);
  });

  it("zdjęcie w galerii, błąd zasobnika publicznego → 500; karta, zdjęcie i wpis galerii zostają", async () => {
    const clientId = await newClient();
    const photo = await insertPhoto({ clientId });
    await publishToGallery(photo.id, clientId);
    storage.deleteFile.mockRejectedValue(new Error("public bucket down"));

    const { status } = await parseResponse(await route.DELETE(deleteReq(clientId), createRouteParams(clientId)));

    expect(status).toBe(500);
    expect(await photoIdsLeft([photo.id])).toEqual([photo.id]);
    expect(storage.deletePrivate).not.toHaveBeenCalled();
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toHaveLength(1);
  });

  it("kopia ze źródła spoza bieżącej konfiguracji (np. dawny zasobnik) → 200, karta i zdjęcie znikają, plik do ręcznego sprzątnięcia", async () => {
    const clientId = await newClient();
    const photo = await insertPhoto({ clientId });
    // Adres pasuje do wzorca bazy (GCS), ale sterownik testu to dysk lokalny: aplikacja go nie usunie.
    await publishToGallery(photo.id, clientId, `https://storage.googleapis.com/dawny-zasobnik/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`);

    const { status, body } = await parseResponse(await route.DELETE(deleteReq(clientId), createRouteParams(clientId)));

    expect(status, JSON.stringify(body)).toBe(200);
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, photo.objectName);
    expect(await photoIdsLeft([photo.id])).toEqual([]);
    const gallery = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo.id));
    expect(gallery).toEqual([]);
    const left = await h!.db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
    expect(left).toEqual([]);
  });

  it("kontrola: DELETE karty ze zdjęciem z pominięciem repozytorium → 23503", async () => {
    const clientId = await newClient();
    await insertPhoto({ clientId });
    const err = await h!.db
      .delete(clients)
      .where(eq(clients.id, clientId))
      .then(() => null, (e: unknown) => e);
    expect(pgCode(err)).toBe("23503");
  });
});

suite("cleanupExpiredVisitPhotos: retencja wierszy po cyklu życia zasobnika", () => {
  it("starsze niż 32 dni znika z obiektem; świeże i starsze z wpisem galerii zostają", async () => {
    const clientId = await newClient();
    const now = new Date();
    const old = await insertPhoto({ clientId, createdAt: new Date(now.getTime() - 33 * DAY_MS) });
    const fresh = await insertPhoto({ clientId, createdAt: new Date(now.getTime() - 29 * DAY_MS) });
    const published = await insertPhoto({ clientId, createdAt: new Date(now.getTime() - 40 * DAY_MS) });
    await publishToGallery(published.id, clientId);

    const result = await cleanupExpiredVisitPhotos(now);

    expect(result.complete).toBe(true);
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(await photoIdsLeft([old.id, fresh.id, published.id])).toEqual([fresh.id, published.id].sort());
    expect(storage.deletePrivate).toHaveBeenCalledWith(salonId, old.objectName);
    expect(storage.deletePrivate).not.toHaveBeenCalledWith(salonId, fresh.objectName);
    expect(storage.deletePrivate).not.toHaveBeenCalledWith(salonId, published.objectName);
  });

  it("błąd usunięcia obiektu → odrzucenie, wiersz zostaje do ponowienia", async () => {
    const clientId = await newClient();
    const old = await insertPhoto({ clientId, createdAt: new Date(Date.now() - 35 * DAY_MS) });
    storage.deletePrivate.mockRejectedValue(new Error("gcs down"));
    await expect(cleanupExpiredVisitPhotos()).rejects.toThrow();
    expect(await photoIdsLeft([old.id])).toEqual([old.id]);
    storage.deletePrivate.mockResolvedValue(undefined);
    await cleanupExpiredVisitPhotos();
    expect(await photoIdsLeft([old.id])).toEqual([]);
  });
});

suite("purgeE2eAppointments: wizyta [E2E] ze zdjęciem", () => {
  it("zdjęcie wizyty ze znacznikiem znika razem z wizytą (bez 23503)", async () => {
    const apptId = await pastAppointment({ notes: `${E2E_MARKER} zdjęcie` });
    const photo = await insertPhoto({ appointmentId: apptId });
    const result = await purgeE2eAppointments(h!.observer, [salonId]);

    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(await photoIdsLeft([photo.id])).toEqual([]);
    const left = await h!.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.id, apptId));
    expect(left).toEqual([]);
  });
});
