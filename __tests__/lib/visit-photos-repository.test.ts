/**
 * Repozytorium zdjęć wizyt (A2b): usuwanie metadanych, zapis, usuwanie i flaga.
 *
 * - `stripImageMetadata` na prawdziwym sharp: JPEG z EXIF (GPS, producent telefonu)
 *   → wynik bez EXIF i bez tych bajtów; orientacja naniesiona na piksele; PNG i WebP
 *   przechodzą; GIF, śmieci i pusty plik → INVALID_IMAGE;
 * - `createVisitPhoto`: flaga wyłączona / salon demo / brak osoby / obce powiązanie →
 *   odmowa PRZED zapisem do zasobnika; zapis: do `uploadPrivate` trafiają bajty bez
 *   EXIF, skrót SHA-256 z tych bajtów, nazwa z prefiksem salonu; błąd wiersza → obiekt
 *   usunięty; trwały ślad (`visit_photo_audit_events`) w transakcji zapisu z numerem wersji
 *   oświadczeń personelu, bez danych wprost identyfikujących klientkę; błąd zapisu śladu → brak wiersza, obiekt usunięty;
 * - `deleteVisitPhoto`: obiekt przed wierszem; błąd `deletePrivate` → wiersz nieusunięty;
 *   błąd bazy po usunięciu obiektu → ponowienie kończy się sukcesem; wpis galerii (A3) →
 *   kopia publiczna z folderu salonu usunięta przed obiektem i wierszem; nierozpoznany
 *   adres kopii przy usunięciu zdjęcia przez salon i usunięciu karty (art. 17) nie blokuje:
 *   ślad public_copy_orphaned do ręcznego sprzątnięcia; wołający z polityką "throw"
 *   (domyślną) → PUBLIC_COPY_UNRECOGNIZED i nic nie znika (fail-closed);
 *   brak zdjęcia → false; ślad usunięć w tej samej transakcji (błąd śladu → błąd operacji).
 */
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queues: { select: [] as unknown[], insert: [] as unknown[], delete: [] as unknown[] },
  ops: [] as string[],
  values: [] as unknown[],
  /** Wiersze śladu (`visit_photo_audit_events`) i opcjonalny błąd jego zapisu. */
  audits: [] as unknown[],
  auditError: null as Error | null,
  uploadPrivate: vi.fn(),
  deletePrivate: vi.fn(),
  deleteFile: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

/** Łańcuch drizzle: każda metoda zwraca łańcuch, await bierze kolejny wynik z kolejki operacji. */
function chain(op: "select" | "insert" | "delete"): unknown {
  const proxy: unknown = new Proxy(() => {}, {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
          m.ops.push(op);
          const next = m.queues[op].shift();
          if (next instanceof Error) reject(next);
          else resolve(next ?? []);
        };
      }
      // Wartości INSERT do sprawdzenia (np. skrót adresu karty, 0040).
      if (prop === "values") {
        return (v: unknown) => {
          m.values.push(v);
          return proxy;
        };
      }
      return () => proxy;
    },
  });
  return proxy;
}

/** INSERT śladu: osobna operacja „audit” (kolejność względem zapisu i usunięcia), wiersz w `m.audits`. */
function auditChain(): unknown {
  return {
    values: (v: unknown) => ({
      then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
        m.ops.push("audit");
        if (m.auditError) return reject(m.auditError);
        m.audits.push(v);
        resolve([]);
      },
    }),
  };
}

const fakeTx = {
  select: () => chain("select"),
  insert: (table: unknown) => (table === visitPhotoAuditEvents ? auditChain() : chain("insert")),
  delete: () => chain("delete"),
};

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => ({
    salonId,
    raw: (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    findOne: vi.fn(),
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  deleteFile: (...a: unknown[]) => {
    m.ops.push("deleteFile");
    return m.deleteFile(...a);
  },
}));
vi.mock("@/lib/storage-private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-private")>()),
  uploadPrivate: (...a: unknown[]) => {
    m.ops.push("uploadPrivate");
    return m.uploadPrivate(...a);
  },
  deletePrivate: (...a: unknown[]) => {
    m.ops.push("deletePrivate");
    return m.deletePrivate(...a);
  },
}));

import { consentContactHash } from "@/lib/consents/contact";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { isVisitPhotosEnabled, VISIT_PHOTOS_ON_VALUE } from "@/lib/features";
import { visitPhotoAuditEvents } from "@/lib/schema";
import {
  createVisitPhoto,
  deletePhotosInTx,
  deleteGalleryEntryOfVisitPhoto,
  deleteVisitPhoto,
  deleteVisitPhotosOfClient,
  PUBLIC_COPY_AUDIT_FAILED_CODE,
  PUBLIC_COPY_ORPHANED_CODE,
  stripImageMetadata,
  VISIT_PHOTO_MAX_CONCURRENT,
  VISIT_PHOTO_MAX_DECODED_BYTES,
  VISIT_PHOTO_MAX_INPUT_PIXELS,
  VISIT_PHOTO_MAX_QUEUED,
  VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS,
  VISIT_PHOTO_QUEUE_WAIT_MS,
  VisitPhotoError,
} from "@/lib/visit-photos/repository";
import { PHOTO_UPLOAD_STATEMENTS_VERSION } from "@/lib/visit-photos/staff-statements";

const SALON = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const OBJECT = `${SALON}/44444444-4444-4444-8444-444444444444.jpg`;
const MAKER = "TestPhoneMakerXYZ";

/** JPEG 20×10 z EXIF: producent telefonu (IFD0) i położenie GPS (IFD3). */
async function jpegWithGps(extra: { orientation?: number } = {}): Promise<Buffer> {
  let img = sharp({ create: { width: 20, height: 10, channels: 3, background: { r: 200, g: 120, b: 80 } } }).withExif({
    IFD0: { Make: MAKER, Model: "TestModel" },
    IFD3: { GPSLatitudeRef: "N", GPSLatitude: "52/1 13/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "21/1 0/1 0/1" },
  });
  if (extra.orientation) img = img.withMetadata({ orientation: extra.orientation });
  return img.jpeg().toBuffer();
}

function errorCode(e: unknown) {
  return e instanceof VisitPhotoError ? e.code : String(e);
}

beforeEach(() => {
  m.queues.select = [];
  m.queues.insert = [];
  m.queues.delete = [];
  m.ops.length = 0;
  m.values.length = 0;
  m.audits.length = 0;
  m.auditError = null;
  m.uploadPrivate.mockReset().mockImplementation(async (_s: string, pathname: string) => ({ pathname }));
  m.deletePrivate.mockReset().mockResolvedValue(undefined);
  m.deleteFile.mockReset().mockResolvedValue(undefined);
  m.logger.info.mockReset();
  m.logger.warn.mockReset();
  m.logger.error.mockReset();
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isVisitPhotosEnabled — flaga VISIT_PHOTOS_ENABLED", () => {
  it("włączona tylko przy dokładnie „on”", () => {
    expect(VISIT_PHOTOS_ON_VALUE).toBe("on");
    expect(isVisitPhotosEnabled()).toBe(true);
    for (const value of ["", "On", " on", "true", "1", "off"]) {
      vi.stubEnv("VISIT_PHOTOS_ENABLED", value);
      expect(isVisitPhotosEnabled(), value).toBe(false);
    }
  });
});

describe("stripImageMetadata — EXIF z GPS usuwany przed zapisem", () => {
  it("plik z GPS i producentem telefonu → wynik bez EXIF i bez tych bajtów", async () => {
    const input = await jpegWithGps();
    const before = await sharp(input).metadata();
    expect(before.exif, "plik testowy musi mieć EXIF").toBeDefined();
    expect(input.includes(Buffer.from(MAKER))).toBe(true);

    const { data, contentType } = await stripImageMetadata(input);
    const after = await sharp(data).metadata();
    expect(contentType).toBe("image/jpeg");
    expect(after.format).toBe("jpeg");
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.icc).toBeUndefined();
    expect(data.includes(Buffer.from(MAKER))).toBe(false);
    expect(data.includes(Buffer.from("GPS"))).toBe(false);
  });

  it("orientacja z EXIF naniesiona na piksele (zdjęcie się nie obraca)", async () => {
    const input = await jpegWithGps({ orientation: 6 });
    const { data } = await stripImageMetadata(input);
    const after = await sharp(data).metadata();
    expect(after.orientation).toBeUndefined();
    expect([after.width, after.height]).toEqual([10, 20]);
  });

  it("PNG i WebP przechodzą z własnym typem", async () => {
    const base = sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } });
    expect((await stripImageMetadata(await base.clone().png().toBuffer())).contentType).toBe("image/png");
    expect((await stripImageMetadata(await base.clone().webp().toBuffer())).contentType).toBe("image/webp");
  });

  it("GIF, nie-obraz i pusty plik → INVALID_IMAGE", async () => {
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } }).gif().toBuffer();
    for (const input of [gif, Buffer.from("<svg></svg>"), Buffer.alloc(0)]) {
      await expect(stripImageMetadata(input).catch(errorCode)).resolves.toBe("INVALID_IMAGE");
    }
  });
});

describe("createVisitPhoto", () => {
  const input = async (extra: Record<string, unknown> = {}) => ({
    salonId: SALON,
    actorUserId: "user-1",
    clientId: CLIENT,
    data: await jpegWithGps(),
    statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    ...extra,
  });

  it.each([
    ["flaga wyłączona", { env: "" }, "DISABLED"],
    ["salon demo", { salonId: DEMO_SALON_ID }, "DEMO_SALON"],
    ["bez wizyty i bez karty", { clientId: null, appointmentId: null }, "SUBJECT_REQUIRED"],
  ])("%s → %s, nic nie trafia do zasobnika ani bazy", async (_name, extra, code) => {
    const { env, ...rest } = extra as { env?: string };
    if (env !== undefined) vi.stubEnv("VISIT_PHOTOS_ENABLED", env);
    await expect(createVisitPhoto(await input(rest)).catch(errorCode)).resolves.toBe(code);
    expect(m.ops).toEqual([]);
  });

  it("karta spoza salonu → FOREIGN_REFERENCE, bez zapisu do zasobnika", async () => {
    m.queues.select.push([]);
    await expect(createVisitPhoto(await input()).catch(errorCode)).resolves.toBe("FOREIGN_REFERENCE");
    expect(m.ops).toEqual(["select"]);
  });

  it("zapis: bajty bez EXIF, skrót z nich, nazwa z prefiksem salonu, ślad bez danych wprost identyfikujących klientkę", async () => {
    // Wczesne sprawdzenie karty, potem adres karty w transakcji zapisu (0040).
    m.queues.select.push([{ id: CLIENT }], [{ email: "  Ania@Example.PL " }]);
    m.queues.insert.push([{ id: PHOTO, salonId: SALON }]);
    const row = await createVisitPhoto(await input());

    expect(row.id).toBe(PHOTO);
    expect(m.ops).toEqual(["select", "uploadPrivate", "select", "insert", "audit"]);
    // 0040: skrót adresu z karty w chwili zdjęcia (ten sam kształt co contact_hash rejestru zgód).
    expect(m.values[0]).toMatchObject({ clientEmailHash: consentContactHash("email", "ania@example.pl") });
    expect(JSON.stringify(m.values)).not.toMatch(/example\.pl/i);
    const [salonArg, name, bytes, type] = m.uploadPrivate.mock.calls[0]!;
    expect(salonArg).toBe(SALON);
    expect(name).toMatch(new RegExp(`^${SALON}/[0-9a-f-]{36}\\.jpg$`));
    expect(type).toBe("image/jpeg");
    expect((await sharp(bytes as Buffer).metadata()).exif).toBeUndefined();
    expect((bytes as Buffer).includes(Buffer.from(MAKER))).toBe(false);
    expect(createHash("sha256").update(bytes as Buffer).digest("hex")).toMatch(/^[0-9a-f]{64}$/);
    // Trwały ślad w transakcji zapisu: numer wersji oświadczeń, bez danych wprost identyfikujących klientkę.
    expect(m.audits).toEqual([
      {
        salonId: SALON,
        photoId: PHOTO,
        event: "visit_photo.created",
        actorUserId: "user-1",
        reason: null,
        statementVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
        recipientHash: null,
      },
    ]);
    expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
      event: "visit_photo.created",
      salonId: SALON,
      photoId: PHOTO,
      actorUserId: "user-1",
      statementVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    });
  });

  it("błąd zapisu śladu → transakcja zapisu przerwana, obiekt usunięty, bez wpisu w logu", async () => {
    m.queues.select.push([{ id: CLIENT }]);
    m.queues.insert.push([{ id: PHOTO, salonId: SALON }]);
    m.auditError = new Error("audit down");
    await expect(createVisitPhoto(await input())).rejects.toThrow("audit down");
    expect(m.ops).toEqual(["select", "uploadPrivate", "select", "insert", "audit", "deletePrivate"]);
    expect(m.logger.info).not.toHaveBeenCalledWith("[VisitPhotos] audit", expect.anything());
  });

  it("błąd zapisu wiersza → obiekt usunięty, błąd przekazany dalej", async () => {
    m.queues.select.push([{ id: CLIENT }]);
    m.queues.insert.push(new Error("db down"));
    await expect(createVisitPhoto(await input())).rejects.toThrow("db down");
    expect(m.ops).toEqual(["select", "uploadPrivate", "select", "insert", "deletePrivate"]);
    expect(m.deletePrivate.mock.calls[0]![1]).toBe(m.uploadPrivate.mock.calls[0]![1]);
  });
});

describe("createVisitPhoto — para wizyta–karta w transakcji zapisu (W2, rec. #785)", () => {
  const APPOINTMENT = "55555555-5555-4555-8555-555555555555";
  const OTHER_CLIENT = "66666666-6666-4666-8666-666666666666";
  const input = async () => ({
    salonId: SALON,
    actorUserId: "user-1",
    appointmentId: APPOINTMENT,
    clientId: CLIENT,
    data: await jpegWithGps(),
    statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
  });
  /** Wczesne sprawdzenie powiązań: wizyta i karta należą do salonu. */
  const queueEarlyChecks = () => m.queues.select.push([{ id: APPOINTMENT }], [{ id: CLIENT }]);

  it("wizyta nadal z tą kartą i zakończona → zapis wiersza po sprawdzeniu w transakcji", async () => {
    queueEarlyChecks();
    m.queues.select.push([{ clientId: CLIENT, status: "completed" }]);
    m.queues.insert.push([{ id: PHOTO, salonId: SALON }]);
    await expect(createVisitPhoto(await input())).resolves.toMatchObject({ id: PHOTO });
    expect(m.ops).toEqual(["select", "select", "uploadPrivate", "select", "select", "insert", "audit"]);
  });

  it("0040: karta bez adresu w chwili zdjęcia → skrót pusty (link decyzji nie powstanie)", async () => {
    queueEarlyChecks();
    m.queues.select.push([{ clientId: CLIENT, status: "completed" }], [{ email: null }]);
    m.queues.insert.push([{ id: PHOTO, salonId: SALON }]);
    await createVisitPhoto(await input());
    expect(m.values[0]).toMatchObject({ clientEmailHash: null });
  });

  it.each([
    ["wizyta przepięta na inną kartę", [{ clientId: OTHER_CLIENT, status: "completed" }]],
    ["karta odpięta od wizyty", [{ clientId: null, status: "completed" }]],
    ["wizyta już niezakończona", [{ clientId: CLIENT, status: "scheduled" }]],
    ["wizyta usunięta", []],
  ])("%s w chwili INSERT → FOREIGN_REFERENCE, brak wiersza, obiekt usunięty", async (_name, lockedRow) => {
    queueEarlyChecks();
    m.queues.select.push(lockedRow);
    await expect(createVisitPhoto(await input()).catch(errorCode)).resolves.toBe("FOREIGN_REFERENCE");
    expect(m.ops).toEqual(["select", "select", "uploadPrivate", "select", "deletePrivate"]);
    expect(m.ops).not.toContain("insert");
    expect(m.deletePrivate.mock.calls[0]![1]).toBe(m.uploadPrivate.mock.calls[0]![1]);
    expect(m.logger.info).not.toHaveBeenCalledWith("[VisitPhotos] audit", expect.objectContaining({ event: "visit_photo.created" }));
  });
});

describe("deleteVisitPhoto — najpierw obiekt, potem wiersz", () => {
  const queuePhoto = () => {
    m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], []);
  };

  it("usuwa obiekt nazwą z wiersza, potem wiersz; ślad z powodem", async () => {
    queuePhoto();
    m.queues.delete.push([{ id: PHOTO }]);
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).resolves.toBe(true);
    expect(m.ops).toEqual(["select", "select", "deletePrivate", "delete", "audit"]);
    expect(m.deletePrivate).toHaveBeenCalledWith(SALON, OBJECT);
    expect(m.audits).toEqual([
      expect.objectContaining({ event: "visit_photo.deleted", photoId: PHOTO, actorUserId: "owner-1", reason: "salon", statementVersion: null }),
    ]);
    expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
      event: "visit_photo.deleted",
      salonId: SALON,
      photoId: PHOTO,
      actorUserId: "owner-1",
      reason: "salon",
    });
  });

  it("błąd zapisu śladu usunięcia → błąd operacji (transakcja wycofana: wiersz zostaje)", async () => {
    queuePhoto();
    m.queues.delete.push([{ id: PHOTO }]);
    m.auditError = new Error("audit down");
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).rejects.toThrow("audit down");
    expect(m.ops).toEqual(["select", "select", "deletePrivate", "delete", "audit"]);
  });

  it("błąd deletePrivate → wiersz nieusunięty (brak DELETE), błąd dalej", async () => {
    queuePhoto();
    m.deletePrivate.mockRejectedValueOnce(new Error("gcs down"));
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).rejects.toThrow("gcs down");
    expect(m.ops).not.toContain("delete");
  });

  it("błąd bazy po usunięciu obiektu → ponowienie kończy się sukcesem", async () => {
    queuePhoto();
    m.queues.delete.push(new Error("db down"));
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).rejects.toThrow("db down");
    queuePhoto();
    m.queues.delete.push([{ id: PHOTO }]);
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).resolves.toBe(true);
    expect(m.deletePrivate).toHaveBeenCalledTimes(2);
  });

  describe("zdjęcie z wpisem galerii (kopia publiczna, warunek Z2)", () => {
    const GCS = "https://storage.googleapis.com/mh-media";
    const COPY = `${GCS}/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`;
    beforeEach(() => {
      vi.stubEnv("STORAGE_DRIVER", "gcs");
      vi.stubEnv("GCS_BUCKET", "mh-media");
    });

    it("usuwa kopię publiczną, potem obiekt i wiersz; ślad obu usunięć", async () => {
      m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], [{ photoId: PHOTO, url: COPY }]);
      m.queues.delete.push([{ id: PHOTO }]);
      await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1", "consent_withdrawn")).resolves.toBe(true);
      expect(m.ops).toEqual(["select", "select", "deleteFile", "audit", "deletePrivate", "delete", "audit"]);
      expect(m.deleteFile).toHaveBeenCalledWith(COPY);
      expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
        event: "visit_photo.public_copy_deleted",
        salonId: SALON,
        photoId: PHOTO,
        actorUserId: "owner-1",
        reason: "consent_withdrawn",
      });
    });

    const UNRECOGNIZED = [
      [`${GCS}/zdjecia-wizyt/66666666-6666-4666-8666-666666666666/55555555-5555-4555-8555-555555555555.jpg`, "folder innego salonu"],
      [`https://evil.example/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "obcy host"],
      [`https://evil.example/b/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "obcy początek adresu"],
      [`https://storage.googleapis.com/inny-zasobnik/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "inny zasobnik GCS"],
      [`/uploads/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "dysk lokalny przy sterowniku gcs"],
    ];

    it.each(UNRECOGNIZED)("wołający z polityką \"throw\", nierozpoznana kopia (%s: %s) → PUBLIC_COPY_UNRECOGNIZED, nic nie znika", async (url) => {
      m.queues.select.push([{ photoId: PHOTO, url }]);
      await expect(
        deletePhotosInTx(fakeTx as never, SALON, [{ id: PHOTO, objectName: OBJECT }], "owner-1", "salon", "throw").catch(errorCode)
      ).resolves.toBe("PUBLIC_COPY_UNRECOGNIZED");
      expect(m.deleteFile).not.toHaveBeenCalled();
      expect(m.ops).toEqual(["select"]);
      expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] public copy not recognized", { salonId: SALON, photoId: PHOTO });
    });

    it("domyślna polityka deletePhotosInTx to \"throw\" (fail-closed dla nowych wołających)", async () => {
      m.queues.select.push([{ photoId: PHOTO, url: UNRECOGNIZED[0]![0] }]);
      await expect(
        deletePhotosInTx(fakeTx as never, SALON, [{ id: PHOTO, objectName: OBJECT }], "owner-1", "salon").catch(errorCode)
      ).resolves.toBe("PUBLIC_COPY_UNRECOGNIZED");
      expect(m.ops).toEqual(["select"]);
    });

    it.each(UNRECOGNIZED)("usunięcie zdjęcia przez salon (art. 17), nierozpoznana kopia (%s: %s) → nie blokuje; ślad do ręcznego sprzątnięcia", async (url) => {
      m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], [{ photoId: PHOTO, url }]);
      m.queues.delete.push([{ id: PHOTO }]);
      await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).resolves.toBe(true);
      expect(m.deleteFile).not.toHaveBeenCalled();
      expect(m.ops).toEqual(["select", "select", "audit", "deletePrivate", "delete", "audit"]);
      expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] public copy needs manual cleanup", { salonId: SALON, photoId: PHOTO });
      expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
        event: "visit_photo.public_copy_orphaned",
        salonId: SALON,
        photoId: PHOTO,
        actorUserId: "owner-1",
        reason: "salon",
      });
      expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(url);
    });

    it.each(UNRECOGNIZED)("usunięcie karty (art. 17), nierozpoznana kopia (%s: %s) → nie blokuje; ślad do ręcznego sprzątnięcia", async (url) => {
      m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], [{ photoId: PHOTO, url }]);
      m.queues.delete.push([{ id: PHOTO }]);
      await expect(deleteVisitPhotosOfClient(fakeTx as never, SALON, CLIENT, "owner-1")).resolves.toBe(1);
      expect(m.deleteFile).not.toHaveBeenCalled();
      expect(m.ops).toEqual(["select", "select", "audit", "deletePrivate", "delete", "audit"]);
      expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] public copy needs manual cleanup", { salonId: SALON, photoId: PHOTO });
      expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
        event: "visit_photo.public_copy_orphaned",
        salonId: SALON,
        photoId: PHOTO,
        actorUserId: "owner-1",
        reason: "client_deleted",
      });
      // Adres kopii nie trafia do logu.
      expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(url);
    });

    it("usunięcie karty z rozpoznaną kopią → kopia usunięta (bez śladu porzucenia)", async () => {
      m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], [{ photoId: PHOTO, url: COPY }]);
      m.queues.delete.push([{ id: PHOTO }]);
      await expect(deleteVisitPhotosOfClient(fakeTx as never, SALON, CLIENT, "owner-1")).resolves.toBe(1);
      expect(m.ops).toEqual(["select", "select", "deleteFile", "audit", "deletePrivate", "delete", "audit"]);
      expect(m.logger.error).not.toHaveBeenCalled();
    });

    it("błąd zasobnika publicznego → obiekt prywatny i wiersz zostają (ponowienie)", async () => {
      m.queues.select.push([{ id: PHOTO, objectName: OBJECT }], [{ photoId: PHOTO, url: COPY }]);
      m.deleteFile.mockRejectedValueOnce(new Error("gcs down"));
      await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).rejects.toThrow("gcs down");
      expect(m.ops).toEqual(["select", "select", "deleteFile"]);
    });
  });

  it("brak zdjęcia w salonie → false, bez wywołań zasobnika", async () => {
    m.queues.select.push([]);
    await expect(deleteVisitPhoto(SALON, PHOTO, "owner-1")).resolves.toBe(false);
    expect(m.ops).toEqual(["select"]);
  });
});

/** PNG z samym nagłówkiem o podanych wymiarach (68 bajtów): dekodowanie opisałoby ogromny obraz. */
function pngHeaderOnly(width: number, height: number, format: { bitDepth: 8 | 16; colorType: 2 | 6 } = { bitDepth: 8, colorType: 2 }): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = format.bitDepth; // głębia bitowa
  ihdr[9] = format.colorType; // 2 = RGB, 6 = RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.alloc(10))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("limity przetwarzania obrazu (A4-1, rec. #775)", () => {
  it("mały plik PNG o wymiarach 10000 × 10000 (100 Mpx) → IMAGE_TOO_LARGE bez zapisu do zasobnika", async () => {
    const input = pngHeaderOnly(10_000, 10_000);
    expect(input.length).toBeLessThan(100);
    await expect(stripImageMetadata(input).catch(errorCode)).resolves.toBe("IMAGE_TOO_LARGE");

    m.queues.select.push([{ id: CLIENT }]);
    await expect(
      createVisitPhoto({ salonId: SALON, actorUserId: "user-1", clientId: CLIENT, data: input, statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION }).catch(errorCode)
    ).resolves.toBe("IMAGE_TOO_LARGE");
    expect(m.uploadPrivate).not.toHaveBeenCalled();
  });

  it("budżet bajtów (E785-1b): mały PNG 16-bit RGBA 40 Mpx (320 MB pikseli) → IMAGE_TOO_LARGE bez zapisu", async () => {
    // 8000 × 5000 = 40 Mpx: mieści się w limicie pikseli, ale 4 kanały × 2 bajty przekraczają budżet.
    const input = pngHeaderOnly(8_000, 5_000, { bitDepth: 16, colorType: 6 });
    expect(8_000 * 5_000).toBeLessThanOrEqual(VISIT_PHOTO_MAX_INPUT_PIXELS);
    expect(8_000 * 5_000 * 4 * 2).toBeGreaterThan(VISIT_PHOTO_MAX_DECODED_BYTES);
    await expect(stripImageMetadata(input).catch(errorCode)).resolves.toBe("IMAGE_TOO_LARGE");

    m.queues.select.push([{ id: CLIENT }]);
    await expect(
      createVisitPhoto({ salonId: SALON, actorUserId: "user-1", clientId: CLIENT, data: input, statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION }).catch(errorCode)
    ).resolves.toBe("IMAGE_TOO_LARGE");
    expect(m.uploadPrivate).not.toHaveBeenCalled();
  });

  it("budżet bajtów: ten sam rozmiar 8-bit RGBA (160 MB) mieści się w budżecie (granica włącznie)", async () => {
    expect(8_000 * 5_000 * 4).toBe(VISIT_PHOTO_MAX_DECODED_BYTES);
    // Nagłówek przechodzi budżet; brak poprawnych pikseli kończy się INVALID_IMAGE, nie IMAGE_TOO_LARGE.
    await expect(stripImageMetadata(pngHeaderOnly(8_000, 5_000, { bitDepth: 8, colorType: 6 })).catch(errorCode)).resolves.toBe(
      "INVALID_IMAGE"
    );
  });

  it("mały, poprawny PNG 16-bit RGBA w budżecie przechodzi", async () => {
    const png16 = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#336699" } })
      .toColourspace("rgb16")
      .png()
      .toBuffer();
    expect((await sharp(png16).metadata()).depth).toBe("ushort");
    await expect(stripImageMetadata(png16)).resolves.toMatchObject({ contentType: "image/png" });
  });

  it("poprawny nagłówek bez poprawnych pikseli → INVALID_IMAGE (nie błąd 500)", async () => {
    await expect(stripImageMetadata(pngHeaderOnly(100, 100)).catch(errorCode)).resolves.toBe("INVALID_IMAGE");
  });

  it(`ponad ${VISIT_PHOTO_MAX_CONCURRENT} przetworzenia naraz i ${VISIT_PHOTO_MAX_QUEUED} w kolejce → BUSY, reszta przechodzi`, async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer();
    const total = VISIT_PHOTO_MAX_CONCURRENT + VISIT_PHOTO_MAX_QUEUED + 1;
    const results = await Promise.all(
      Array.from({ length: total }, () => stripImageMetadata(png).then(() => "ok", errorCode))
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(total - 1);
    expect(results.at(-1)).toBe("BUSY");
    // Po zakończeniu kolejki sloty są wolne.
    await expect(stripImageMetadata(png).then(() => "ok")).resolves.toBe("ok");
  });

  it(`przetworzenie z limitem czasu ${VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS} s; przekroczenie → INVALID_IMAGE i slot wolny (E785-2)`, async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer();
    const timeoutSpy = vi.spyOn(sharp.prototype, "timeout");
    // libvips przerywa potok po limicie czasu błędem z toBuffer(); symulujemy to bez czekania 20 s.
    const toBufferSpy = vi
      .spyOn(sharp.prototype, "toBuffer")
      .mockImplementationOnce(() => Promise.reject(new Error("timeout: 20s")) as never);
    try {
      await expect(stripImageMetadata(png).catch(errorCode)).resolves.toBe("INVALID_IMAGE");
      expect(timeoutSpy).toHaveBeenCalledWith({ seconds: VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS });
      // Slot zwolniony: następne przetworzenie przechodzi od razu.
      await expect(stripImageMetadata(png).then(() => "ok")).resolves.toBe("ok");
    } finally {
      timeoutSpy.mockRestore();
      toBufferSpy.mockRestore();
    }
  });

  it(`czekanie w kolejce dłużej niż ${VISIT_PHOTO_QUEUE_WAIT_MS} ms → BUSY, kolejka nie zostaje zajęta (E785-2)`, async () => {
    expect(VISIT_PHOTO_MAX_CONCURRENT).toBe(1);
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer();
    // Pierwsze przetworzenie wisi na odczycie nagłówka, dopóki go nie zwolnimy.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const realMetadata = sharp.prototype.metadata;
    const metadataSpy = vi.spyOn(sharp.prototype, "metadata").mockImplementationOnce(async function (this: ReturnType<typeof sharp>) {
      await gate;
      return realMetadata.call(this);
    } as never);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const holder = stripImageMetadata(png).then(() => "ok", errorCode);
      const waiting = stripImageMetadata(png).then(() => "ok", errorCode);
      await vi.advanceTimersByTimeAsync(VISIT_PHOTO_QUEUE_WAIT_MS - 1);
      let settled = false;
      void waiting.then(() => (settled = true));
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(waiting).resolves.toBe("BUSY");
      vi.useRealTimers();
      release();
      await expect(holder).resolves.toBe("ok");
      // Czekający po limicie czasu nie dostał slotu i go nie zablokował: kolejne wgranie przechodzi.
      await expect(stripImageMetadata(png).then(() => "ok")).resolves.toBe("ok");
    } finally {
      vi.useRealTimers();
      release();
      metadataSpy.mockRestore();
    }
  });

  it("wynik w sRGB bez profilu ICC", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } })
      .png()
      .withIccProfile("p3")
      .toBuffer();
    const { data } = await stripImageMetadata(png);
    const meta = await sharp(data).metadata();
    expect(meta.space).toBe("srgb");
    expect(meta.icc).toBeUndefined();
  });
});

describe("createVisitPhoto — sprzątanie po błędzie zapisu (U1, rec. #775)", () => {
  it("błąd usunięcia obiektu nie zasłania pierwotnego błędu; trafia do logu bez nazwy obiektu", async () => {
    m.queues.select.push([{ id: CLIENT }]);
    m.queues.insert.push(new Error("db down"));
    m.deletePrivate.mockRejectedValueOnce(new Error("gcs down"));
    await expect(
      createVisitPhoto({
        salonId: SALON,
        actorUserId: "user-1",
        clientId: CLIENT,
        data: await jpegWithGps(),
        statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
      })
    ).rejects.toThrow("db down");
    expect(m.logger.error).toHaveBeenCalledWith(
      "[VisitPhotos] orphan object cleanup failed",
      expect.objectContaining({ salonId: SALON })
    );
    const logged = JSON.stringify(m.logger.error.mock.calls);
    expect(logged).not.toContain(String(m.uploadPrivate.mock.calls[0]![1]));
  });

  it("powód w śladzie zapisu (deklaracje personelu)", async () => {
    m.queues.select.push([{ id: CLIENT }]);
    m.queues.insert.push([{ id: PHOTO, salonId: SALON }]);
    await createVisitPhoto({
      salonId: SALON,
      actorUserId: "user-1",
      clientId: CLIENT,
      data: await jpegWithGps(),
      auditReason: "staff_declarations_confirmed",
      statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    });
    expect(m.audits).toEqual([
      expect.objectContaining({ reason: "staff_declarations_confirmed", statementVersion: PHOTO_UPLOAD_STATEMENTS_VERSION }),
    ]);
    expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] audit", {
      event: "visit_photo.created",
      salonId: SALON,
      photoId: PHOTO,
      actorUserId: "user-1",
      reason: "staff_declarations_confirmed",
      statementVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    });
  });
});

describe("deleteGalleryEntryOfVisitPhoto — usunięcie wpisu galerii ze zdjęcia wizyty (A5, Leo/Z3)", () => {
  const GCS = "https://storage.googleapis.com/mh-media";
  const COPY = `${GCS}/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`;
  const ENTRY = "77777777-7777-4777-8777-777777777777";
  beforeEach(() => {
    vi.stubEnv("STORAGE_DRIVER", "gcs");
    vi.stubEnv("GCS_BUCKET", "mh-media");
  });

  it("wpis usunięty i zatwierdzony PRZED usunięciem kopii; potem ślad public_copy_deleted; zdjęcie wizyty zostaje", async () => {
    m.queues.select.push([{ id: ENTRY, photoId: PHOTO, url: COPY }]);
    m.queues.delete.push([]);
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, "owner-1")).resolves.toBe(true);
    expect(m.ops).toEqual(["select", "delete", "deleteFile", "audit"]);
    expect(m.deleteFile).toHaveBeenCalledWith(COPY);
    expect(m.deletePrivate).not.toHaveBeenCalled();
    expect(m.audits).toEqual([
      expect.objectContaining({
        event: "visit_photo.public_copy_deleted",
        photoId: PHOTO,
        actorUserId: "owner-1",
        reason: "gallery_entry_deleted",
      }),
    ]);
  });

  it("błąd zasobnika → wpis i tak usunięty; log ze stałym kodem public_copy_orphaned bez adresu; ślad orphaned", async () => {
    m.queues.select.push([{ id: ENTRY, photoId: PHOTO, url: COPY }]);
    m.deleteFile.mockRejectedValueOnce(Object.assign(new Error(`gcs down ${COPY}`), { code: "ECONNRESET" }));
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, "owner-1")).resolves.toBe(true);
    expect(m.ops).toEqual(["select", "delete", "deleteFile", "audit"]);
    expect(m.logger.error).toHaveBeenCalledWith(
      "[VisitPhotos] public copy orphaned",
      expect.objectContaining({ code: PUBLIC_COPY_ORPHANED_CODE, salonId: SALON, photoId: PHOTO })
    );
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain("zdjecia-wizyt");
    expect(m.audits).toEqual([expect.objectContaining({ event: "visit_photo.public_copy_orphaned", photoId: PHOTO })]);
  });

  it.each([
    [`https://evil.example/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "obcy host"],
    [`/uploads/zdjecia-wizyt/${SALON}/55555555-5555-4555-8555-555555555555.jpg`, "dysk lokalny przy sterowniku gcs"],
    [`${GCS}/zdjecia-wizyt/66666666-6666-4666-8666-666666666666/55555555-5555-4555-8555-555555555555.jpg`, "folder innego salonu"],
  ])("nierozpoznany adres kopii (%s: %s) → bez deleteFile, wpis usunięty, log i ślad orphaned", async (url) => {
    m.queues.select.push([{ id: ENTRY, photoId: PHOTO, url }]);
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, null)).resolves.toBe(true);
    expect(m.deleteFile).not.toHaveBeenCalled();
    expect(m.ops).toEqual(["select", "delete", "audit"]);
    expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] public copy orphaned", {
      code: "public_copy_orphaned",
      salonId: SALON,
      photoId: PHOTO,
    });
    expect(m.audits).toEqual([expect.objectContaining({ event: "visit_photo.public_copy_orphaned" })]);
  });

  it("brak wpisu w salonie → false, nic nie znika", async () => {
    m.queues.select.push([]);
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, "owner-1")).resolves.toBe(false);
    expect(m.ops).toEqual(["select"]);
  });

  it("błąd zapisu śladu po zatwierdzeniu usunięcia → operacja się udała, log ze stałym kodem", async () => {
    m.queues.select.push([{ id: ENTRY, photoId: PHOTO, url: COPY }]);
    m.auditError = new Error("audit down");
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, "owner-1")).resolves.toBe(true);
    expect(m.logger.error).toHaveBeenCalledWith(
      "[VisitPhotos] public copy audit failed",
      expect.objectContaining({ code: PUBLIC_COPY_AUDIT_FAILED_CODE, salonId: SALON, photoId: PHOTO })
    );
  });

  it("błąd usunięcia wpisu → kopia nietknięta (plik znika dopiero po usunięciu wpisu)", async () => {
    m.queues.select.push([{ id: ENTRY, photoId: PHOTO, url: COPY }]);
    m.queues.delete.push(new Error("commit failed"));
    await expect(deleteGalleryEntryOfVisitPhoto(SALON, ENTRY, "owner-1")).rejects.toBeTruthy();
    expect(m.deleteFile).not.toHaveBeenCalled();
  });
});
