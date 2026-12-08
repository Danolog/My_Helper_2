/**
 * Kolejka „Gotowe do publikacji” (autopilot A5) na PRAWDZIWYM Postgresie (forSalon, RLS,
 * wyzwalacz MHC03, CHECK visit_photos_ready_confirmed). Zasobniki zmockowane.
 *
 * - w kolejce tylko zdjęcie z aktywną zgodą social/galeria (decyzja z linku), bez zdjęć bez
 *   decyzji, z samą zgodą „karta” i zdjęć innego salonu;
 * - „opublikowane”: opis, źródło i czas zapisane, status bez zmian (CHECK nie blokuje);
 *   bez zgody social → NO_SOCIAL_CONSENT; zdjęcie innego salonu → NOT_FOUND;
 * - dodanie do galerii: wpis powiązany z kopią z folderu salonu (MHC03 przepuszcza),
 *   drugi raz → ALREADY_IN_GALLERY; bez zgody na galerię → NO_GALLERY_CONSENT bez wysyłki kopii;
 *   bajty niezgodne ze skrótem → PHOTO_UNAVAILABLE;
 * - usunięcie wpisu z galerii: kopia publiczna i wpis usunięte, ślad public_copy_deleted;
 *   błąd zasobnika → wpis usunięty, ślad public_copy_orphaned (sprząta cron).
 *
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const storage = vi.hoisted(() => ({ deletePrivate: vi.fn(), deleteFile: vi.fn(), readPrivate: vi.fn(), upload: vi.fn() }));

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
  upload: (...a: unknown[]) => storage.upload(...a),
}));

import { consentContactHash } from "@/lib/consents/contact";
import { clients, galleryPhotos, salons, user, visitPhotoAuditEvents, visitPhotos } from "@/lib/schema";
import {
  addVisitPhotoToGallery,
  listPublicationQueue,
  markVisitPhotoPublished,
  PublicationError,
} from "@/lib/visit-photos/publication";
import { decidePhotoConsentByToken, issuePhotoConsentLink } from "@/lib/visit-photos/consents";
import { deleteGalleryEntryOfVisitPhoto } from "@/lib/visit-photos/repository";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";

const suite = h ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-pub-${RUN}-a`;
const OWNER_B = `it-pub-${RUN}-b`;
const BYTES = Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
const BYTES_HASH = createHash("sha256").update(BYTES).digest("hex");
let salonA = "";
let salonB = "";

type Scope = "zdjecie_social" | "zdjecie_galeria";

/**
 * Zdjęcie z kartą; gdy `granted` podane — decyzja klientki przez prawdziwy link zgody
 * (wiersze rejestru z dowodem odbiorcy jak w aplikacji; zakres „karta” zawsze udzielony,
 * zakresy spoza `granted` jako odmowa). `null` = zdjęcie czeka na zgodę.
 */
async function photoWith(salonId: string, owner: string, granted: Scope[] | null): Promise<string> {
  const email = "klientka@example.invalid";
  const [card] = await h!.db
    .insert(clients)
    .values({ salonId, firstName: "Klientka", lastName: "Testowa", email })
    .returning({ id: clients.id });
  const [photo] = await h!.db
    .insert(visitPhotos)
    .values({
      salonId,
      clientId: card!.id,
      objectName: `${salonId}/${randomUUID()}.webp`,
      contentHash: BYTES_HASH,
      clientEmailHash: consentContactHash("email", email),
    })
    .returning({ id: visitPhotos.id });
  if (granted) {
    const issuer = { actorUserId: owner, recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION } as const;
    const { token } = await issuePhotoConsentLink(salonId, photo!.id, issuer);
    await decidePhotoConsentByToken(salonId, token, ["zdjecie_karta", ...granted]);
  }
  return photo!.id;
}

beforeAll(async () => {
  if (!h) return;
  await h.db.insert(user).values([
    { id: OWNER_A, name: "IT PUB A", email: `${OWNER_A}@example.invalid` },
    { id: OWNER_B, name: "IT PUB B", email: `${OWNER_B}@example.invalid` },
  ]);
  const [a] = await h.db.insert(salons).values({ name: `IT PUB A ${RUN}`, ownerId: OWNER_A }).returning();
  const [b] = await h.db.insert(salons).values({ name: `IT PUB B ${RUN}`, ownerId: OWNER_B }).returning();
  salonA = a!.id;
  salonB = b!.id;
});

afterAll(async () => {
  if (!h) return;
  try {
    for (const id of [salonA, salonB]) if (id) await h.db.delete(salons).where(eq(salons.id, id));
    for (const id of [OWNER_A, OWNER_B]) await h.db.delete(user).where(eq(user.id, id));
  } finally {
    await h.end();
  }
});

beforeEach(() => {
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  for (const key of ["STORAGE_DRIVER", "GCS_BUCKET", "GCS_PUBLIC_BASE_URL", "BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID"]) vi.stubEnv(key, "");
  storage.deletePrivate.mockReset().mockResolvedValue(undefined);
  storage.deleteFile.mockReset().mockResolvedValue(undefined);
  storage.readPrivate.mockReset().mockResolvedValue({ data: BYTES, contentType: "image/webp" });
  storage.upload.mockReset().mockImplementation(async (_data: Buffer, filename: string, folder: string) => ({
    url: `/uploads/${folder}/${filename}`,
    pathname: `${folder}/${filename}`,
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

suite("A5: kolejka publikacji", () => {
  it("tylko aktywna zgoda social/galeria; bez decyzji, samej karty i innego salonu", async () => {
    const both = await photoWith(salonA, OWNER_A, ["zdjecie_social", "zdjecie_galeria"]);
    const galleryOnly = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    const cardOnly = await photoWith(salonA, OWNER_A, []);
    const pending = await photoWith(salonA, OWNER_A, null);
    const otherSalon = await photoWith(salonB, OWNER_B, ["zdjecie_social"]);

    const queue = await listPublicationQueue(salonA);
    const byId = new Map(queue.map((i) => [i.id, i]));
    expect(byId.get(both)).toMatchObject({ social: true, gallery: true, inGallery: false, sharedAt: null });
    expect(byId.get(galleryOnly)).toMatchObject({ social: false, gallery: true });
    for (const id of [cardOnly, pending, otherSalon]) expect(byId.has(id)).toBe(false);
    // Opis z szablonu: nazwa salonu tak, dane klientki nie.
    for (const item of queue) {
      expect(item.templateCaption).toContain(`IT PUB A ${RUN}`);
      expect(item.templateCaption).not.toMatch(/Klientka|Testowa|example\.invalid/);
    }
  });

  it("„opublikowane”: opis, źródło i czas zapisane, status bez zmian; bez zgody social i obcy salon → błąd", async () => {
    const photo = await photoWith(salonA, OWNER_A, ["zdjecie_social"]);
    const { sharedAt } = await markVisitPhotoPublished(salonA, photo, { caption: "Opis", captionSource: "szablon" });
    const [row] = await h!.db
      .select({ status: visitPhotos.status, caption: visitPhotos.caption, source: visitPhotos.captionSource, sharedAt: visitPhotos.sharedAt })
      .from(visitPhotos)
      .where(eq(visitPhotos.id, photo));
    expect(row).toEqual({ status: "czeka_na_zgode", caption: "Opis", source: "szablon", sharedAt });

    const noSocial = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    await expect(markVisitPhotoPublished(salonA, noSocial, { caption: "x", captionSource: "ai" })).rejects.toMatchObject({
      code: "NO_SOCIAL_CONSENT",
    });
    await expect(markVisitPhotoPublished(salonB, photo, { caption: "x", captionSource: "ai" })).rejects.toBeInstanceOf(
      PublicationError
    );
  });

  it("galeria: wpis z kopią z folderu salonu; drugi raz → ALREADY_IN_GALLERY; kolejka pokazuje inGallery", async () => {
    const photo = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    const { galleryEntryId } = await addVisitPhotoToGallery(salonA, photo);
    const [entry] = await h!.db
      .select({ url: galleryPhotos.afterPhotoUrl, photoId: galleryPhotos.visitPhotoId, before: galleryPhotos.beforePhotoUrl })
      .from(galleryPhotos)
      .where(eq(galleryPhotos.id, galleryEntryId));
    expect(entry!.photoId).toBe(photo);
    expect(entry!.before).toBeNull();
    expect(entry!.url).toMatch(new RegExp(`^/uploads/zdjecia-wizyt/${salonA}/[0-9a-f-]{36}\\.webp$`));

    await expect(addVisitPhotoToGallery(salonA, photo)).rejects.toMatchObject({ code: "ALREADY_IN_GALLERY" });
    expect((await listPublicationQueue(salonA)).find((i) => i.id === photo)?.inGallery).toBe(true);
  });

  it("galeria bez zgody na galerię → NO_GALLERY_CONSENT bez wysyłki; bajty niezgodne ze skrótem → PHOTO_UNAVAILABLE", async () => {
    const socialOnly = await photoWith(salonA, OWNER_A, ["zdjecie_social"]);
    await expect(addVisitPhotoToGallery(salonA, socialOnly)).rejects.toMatchObject({ code: "NO_GALLERY_CONSENT" });
    expect(storage.upload).not.toHaveBeenCalled();

    const photo = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    storage.readPrivate.mockResolvedValue({ data: Buffer.from([9, 9, 9]), contentType: "image/webp" });
    await expect(addVisitPhotoToGallery(salonA, photo)).rejects.toMatchObject({ code: "PHOTO_UNAVAILABLE" });
    expect(storage.upload).not.toHaveBeenCalled();
    const entries = await h!.db.select({ id: galleryPhotos.id }).from(galleryPhotos).where(eq(galleryPhotos.visitPhotoId, photo));
    expect(entries).toEqual([]);
  });

  it("usunięcie wpisu: kopia publiczna i wpis usunięte, ślad public_copy_deleted", async () => {
    const photo = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    const { galleryEntryId } = await addVisitPhotoToGallery(salonA, photo);
    const [{ url }] = (await h!.db
      .select({ url: galleryPhotos.afterPhotoUrl })
      .from(galleryPhotos)
      .where(eq(galleryPhotos.id, galleryEntryId))) as [{ url: string }];

    await expect(deleteGalleryEntryOfVisitPhoto(salonA, galleryEntryId, OWNER_A)).resolves.toBe(true);
    expect(storage.deleteFile).toHaveBeenCalledWith(url);
    expect(await h!.db.select().from(galleryPhotos).where(eq(galleryPhotos.id, galleryEntryId))).toEqual([]);
    const events = await h!.db
      .select({ event: visitPhotoAuditEvents.event })
      .from(visitPhotoAuditEvents)
      .where(and(eq(visitPhotoAuditEvents.salonId, salonA), eq(visitPhotoAuditEvents.photoId, photo)));
    expect(events.map((e) => e.event)).toContain("visit_photo.public_copy_deleted");
  });

  it("usunięcie wpisu przy błędzie zasobnika → wpis usunięty, ślad public_copy_orphaned; inny salon → false", async () => {
    const photo = await photoWith(salonA, OWNER_A, ["zdjecie_galeria"]);
    const { galleryEntryId } = await addVisitPhotoToGallery(salonA, photo);
    await expect(deleteGalleryEntryOfVisitPhoto(salonB, galleryEntryId, OWNER_B)).resolves.toBe(false);

    storage.deleteFile.mockRejectedValue(new Error("gcs down"));
    await expect(deleteGalleryEntryOfVisitPhoto(salonA, galleryEntryId, OWNER_A)).resolves.toBe(true);
    expect(await h!.db.select().from(galleryPhotos).where(eq(galleryPhotos.id, galleryEntryId))).toEqual([]);
    const events = await h!.db
      .select({ event: visitPhotoAuditEvents.event })
      .from(visitPhotoAuditEvents)
      .where(and(eq(visitPhotoAuditEvents.salonId, salonA), eq(visitPhotoAuditEvents.photoId, photo)));
    expect(events.map((e) => e.event)).toContain("visit_photo.public_copy_orphaned");
  });
});
