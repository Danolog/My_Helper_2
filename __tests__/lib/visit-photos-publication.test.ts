/**
 * Kolejka „Gotowe do publikacji” (autopilot A5), warstwa danych:
 * - `buildTemplateCaption`: usługa i salon, bez danych klientki, w limicie posta;
 * - `listPublicationQueue`: tylko zdjęcia z aktywną zgodą (social albo galeria), bez drugiego
 *   zapytania, gdy zgód nie ma; flagi social/galeria/w galerii, opis z szablonu;
 * - `markVisitPhotoPublished`: zdjęcie zablokowane, wymagana zgoda na media społecznościowe,
 *   zapis opisu, źródła i czasu z bazy; status bez zmian;
 * - `addVisitPhotoToGallery`: sprawdzenia przed odczytem bajtów; skrót bajtów = skrót zdjęcia;
 *   kopia w folderze salonu z adresem tylko z wyniku zapisu; błąd wpisu → kopia usunięta;
 *   kody bazy (MHC03, 23505) → czytelne błędy; nieudane sprzątnięcie → log public_copy_orphaned;
 * - `loadPublicationCaptionData`: tylko nazwa usługi i tylko przy aktywnej zgodzie.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queues: { select: [] as unknown[], insert: [] as unknown[], update: [] as unknown[] },
  ops: [] as string[],
  sets: [] as unknown[],
  values: [] as unknown[],
  locks: [] as string[],
  upload: vi.fn(),
  deleteFile: vi.fn(),
  readPrivate: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

function chain(op: "select" | "insert" | "update"): unknown {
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
      if (prop === "set") return (v: unknown) => (m.sets.push(v), proxy);
      if (prop === "values") return (v: unknown) => (m.values.push(v), proxy);
      if (prop === "for") return (mode: string) => (m.locks.push(mode), proxy);
      return () => proxy;
    },
  });
  return proxy;
}

const fakeTx = { select: () => chain("select"), insert: () => chain("insert"), update: () => chain("update") };

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx) }),
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  upload: (...a: unknown[]) => {
    m.ops.push("upload");
    return m.upload(...a);
  },
  deleteFile: (...a: unknown[]) => {
    m.ops.push("deleteFile");
    return m.deleteFile(...a);
  },
}));
vi.mock("@/lib/storage-private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-private")>()),
  readPrivate: (...a: unknown[]) => {
    m.ops.push("readPrivate");
    return m.readPrivate(...a);
  },
}));

import { VISIT_PHOTO_CAPTION_MAX } from "@/lib/schema";
import { PRIVATE_MAX_BYTES } from "@/lib/storage-private";
import {
  addVisitPhotoToGallery,
  buildTemplateCaption,
  listPublicationQueue,
  loadPublicationCaptionData,
  markVisitPhotoPublished,
  PublicationError,
  VISIT_PHOTO_COPY_CACHE_SECONDS,
} from "@/lib/visit-photos/publication";

const SALON = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const PHOTO_2 = "33333333-3333-4333-8333-333333333333";
const EMP = "44444444-4444-4444-8444-444444444444";
const SVC = "55555555-5555-4555-8555-555555555555";
const ENTRY = "66666666-6666-4666-8666-666666666666";
const OBJECT = `${SALON}/77777777-7777-4777-8777-777777777777.jpg`;
const BYTES = Buffer.from([0xff, 0xd8, 0xff, 0x01, 0x02, 0x03]);
const HASH = createHash("sha256").update(BYTES).digest("hex");
const GCS = "https://storage.googleapis.com/mh-media";
const COPY_RE = new RegExp(`^${GCS}/zdjecia-wizyt/${SALON}/[0-9a-f-]{36}\\.jpg$`);

const code = (e: unknown) => (e instanceof PublicationError ? e.code : String(e));
const photoRow = { id: PHOTO, objectName: OBJECT, contentHash: HASH, employeeId: EMP, serviceId: SVC };
const consent = (purpose: string, photoId = PHOTO) => ({ photoId, purpose });

beforeEach(() => {
  m.queues.select = [];
  m.queues.insert = [];
  m.queues.update = [];
  m.ops.length = 0;
  m.sets.length = 0;
  m.values.length = 0;
  m.locks.length = 0;
  m.upload.mockReset().mockImplementation(async (_b: Buffer, filename: string, folder: string) => ({
    url: `${GCS}/${folder}/${filename}`,
    pathname: `${folder}/${filename}`,
  }));
  m.deleteFile.mockReset().mockResolvedValue(undefined);
  m.readPrivate.mockReset().mockResolvedValue({ data: BYTES, contentType: "image/jpeg" });
  m.logger.info.mockReset();
  m.logger.error.mockReset();
  vi.stubEnv("STORAGE_DRIVER", "gcs");
  vi.stubEnv("GCS_BUCKET", "mh-media");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildTemplateCaption — opis z szablonu (0 zł)", () => {
  it("usługa i salon; zachęta neutralna językowo", () => {
    const text = buildTemplateCaption({ serviceName: " Koloryzacja ", salonName: "Studio Ola" });
    expect(text).toBe("Efekt usługi „Koloryzacja” w salonie Studio Ola. Chcesz taki sam? Umów wizytę — zapraszamy!");
  });

  it("bez usługi i bez salonu → ogólny opis", () => {
    expect(buildTemplateCaption({ serviceName: null, salonName: "  " })).toBe(
      "Efekt naszej pracy. Chcesz taki sam? Umów wizytę — zapraszamy!"
    );
  });

  it("długa nazwa → przycięte do limitu posta", () => {
    const text = buildTemplateCaption({ serviceName: "x".repeat(3000), salonName: "S" });
    expect(text.length).toBe(VISIT_PHOTO_CAPTION_MAX);
  });
});

describe("listPublicationQueue", () => {
  it("brak aktywnych zgód → pusta lista, jedno zapytanie", async () => {
    m.queues.select.push([]);
    await expect(listPublicationQueue(SALON)).resolves.toEqual([]);
    expect(m.ops).toEqual(["select"]);
  });

  it("zakresy zgody per zdjęcie, wpis w galerii, zapisany opis i opis z szablonu; bez danych klientki", async () => {
    const created = new Date("2026-12-01T10:00:00Z");
    m.queues.select.push(
      [consent("zdjecie_social"), consent("zdjecie_galeria"), consent("zdjecie_galeria", PHOTO_2)],
      [
        { id: PHOTO, createdAt: created, caption: null, captionSource: null, sharedAt: null, serviceName: "Manicure", galleryEntryId: null },
        { id: PHOTO_2, createdAt: created, caption: "Post", captionSource: "ai", sharedAt: created, serviceName: null, galleryEntryId: ENTRY },
      ],
      [{ name: "Studio Ola" }]
    );
    const items = await listPublicationQueue(SALON);
    expect(items).toEqual([
      {
        id: PHOTO,
        createdAt: created,
        serviceName: "Manicure",
        social: true,
        gallery: true,
        inGallery: false,
        caption: null,
        captionSource: null,
        sharedAt: null,
        templateCaption: "Efekt usługi „Manicure” w salonie Studio Ola. Chcesz taki sam? Umów wizytę — zapraszamy!",
      },
      {
        id: PHOTO_2,
        createdAt: created,
        serviceName: null,
        social: false,
        gallery: true,
        inGallery: true,
        caption: "Post",
        captionSource: "ai",
        sharedAt: created,
        templateCaption: "Efekt naszej pracy w salonie Studio Ola. Chcesz taki sam? Umów wizytę — zapraszamy!",
      },
    ]);
    expect(JSON.stringify(items)).not.toMatch(/client|klient/i);
  });
});

describe("markVisitPhotoPublished", () => {
  const input = { caption: "Post", captionSource: "szablon" as const };

  it("zgoda na media społecznościowe → zapis opisu, źródła i czasu; wiersz zablokowany FOR UPDATE; status bez zmian", async () => {
    const sharedAt = new Date("2026-12-08T09:00:00Z");
    m.queues.select.push([photoRow], [consent("zdjecie_social")]);
    m.queues.update.push([{ sharedAt }]);
    await expect(markVisitPhotoPublished(SALON, PHOTO, input)).resolves.toEqual({ sharedAt });
    expect(m.locks).toEqual(["update"]);
    expect(m.sets).toHaveLength(1);
    const set = m.sets[0] as Record<string, unknown>;
    expect(set.caption).toBe("Post");
    expect(set.captionSource).toBe("szablon");
    expect(set.sharedAt).toBeDefined();
    expect(set).not.toHaveProperty("status");
    expect(m.logger.info).toHaveBeenCalledWith("[VisitPhotos] marked as published", { salonId: SALON, photoId: PHOTO });
  });

  it("zdjęcie spoza salonu → NOT_FOUND bez zapisu", async () => {
    m.queues.select.push([]);
    await expect(markVisitPhotoPublished(SALON, PHOTO, input).catch(code)).resolves.toBe("NOT_FOUND");
    expect(m.ops).not.toContain("update");
  });

  it("zgoda tylko na galerię → NO_SOCIAL_CONSENT bez zapisu", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")]);
    await expect(markVisitPhotoPublished(SALON, PHOTO, input).catch(code)).resolves.toBe("NO_SOCIAL_CONSENT");
    expect(m.ops).not.toContain("update");
  });

  it("brak żadnej zgody → NO_SOCIAL_CONSENT", async () => {
    m.queues.select.push([photoRow], []);
    await expect(markVisitPhotoPublished(SALON, PHOTO, input).catch(code)).resolves.toBe("NO_SOCIAL_CONSENT");
  });
});

describe("addVisitPhotoToGallery", () => {
  /** Sprawdzenia (zdjęcie, zgoda, brak wpisu), potem blokada w transakcji wpisu. */
  const queueChecks = () => m.queues.select.push([photoRow], [consent("zdjecie_galeria")], [], [photoRow]);

  it("kopia z bajtów prywatnego obiektu w folderze salonu; wpis z adresem z wyniku zapisu", async () => {
    queueChecks();
    m.queues.insert.push([{ id: ENTRY }]);
    await expect(addVisitPhotoToGallery(SALON, PHOTO)).resolves.toEqual({ galleryEntryId: ENTRY });
    expect(m.ops).toEqual(["select", "select", "select", "readPrivate", "upload", "select", "insert"]);
    expect(m.locks).toEqual(["share", "share"]);
    expect(m.readPrivate).toHaveBeenCalledWith(SALON, OBJECT);
    const [bytes, filename, folder, config] = m.upload.mock.calls[0]!;
    expect(Buffer.compare(bytes as Buffer, BYTES)).toBe(0);
    expect(filename).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    expect(folder).toBe(`zdjecia-wizyt/${SALON}`);
    // A6: krótka pamięć podręczna kopii publicznej — po wycofaniu zgody znika w mniej niż minutę.
    expect(config).toEqual({ maxSize: PRIVATE_MAX_BYTES, cacheMaxAgeSeconds: VISIT_PHOTO_COPY_CACHE_SECONDS });
    expect(VISIT_PHOTO_COPY_CACHE_SECONDS).toBeLessThan(60);
    const values = m.values[0] as Record<string, unknown>;
    expect(values).toMatchObject({ salonId: SALON, employeeId: EMP, serviceId: SVC, visitPhotoId: PHOTO });
    expect(values.afterPhotoUrl).toMatch(COPY_RE);
    expect(values).not.toHaveProperty("beforePhotoUrl");
    expect(m.deleteFile).not.toHaveBeenCalled();
  });

  it("rozszerzenie kopii z typu obiektu (webp)", async () => {
    m.readPrivate.mockResolvedValue({ data: BYTES, contentType: "image/webp" });
    queueChecks();
    m.queues.insert.push([{ id: ENTRY }]);
    await addVisitPhotoToGallery(SALON, PHOTO);
    expect(m.upload.mock.calls[0]![1]).toMatch(/\.webp$/);
  });

  it("zdjęcie spoza salonu → NOT_FOUND przed odczytem bajtów", async () => {
    m.queues.select.push([]);
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("NOT_FOUND");
    expect(m.ops).toEqual(["select"]);
  });

  it.each([
    ["zgoda tylko na media społecznościowe", [consent("zdjecie_social")]],
    ["brak zgody", []],
  ])("%s → NO_GALLERY_CONSENT przed odczytem bajtów", async (_label, consents) => {
    m.queues.select.push([photoRow], consents);
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("NO_GALLERY_CONSENT");
    expect(m.ops).not.toContain("readPrivate");
    expect(m.ops).not.toContain("upload");
  });

  it("zdjęcie już w galerii → ALREADY_IN_GALLERY bez kopii", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")], [{ id: ENTRY }]);
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("ALREADY_IN_GALLERY");
    expect(m.ops).not.toContain("upload");
  });

  it("brak obiektu (po retencji) → PHOTO_UNAVAILABLE bez kopii", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")], []);
    m.readPrivate.mockResolvedValue(null);
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("PHOTO_UNAVAILABLE");
    expect(m.ops).not.toContain("upload");
  });

  it("bajty o innym skrócie niż zdjęcie (zgoda dotyczy innych bajtów) → PHOTO_UNAVAILABLE bez kopii", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")], []);
    m.readPrivate.mockResolvedValue({ data: Buffer.from("inne"), contentType: "image/jpeg" });
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("PHOTO_UNAVAILABLE");
    expect(m.ops).not.toContain("upload");
    expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] private object differs from photo hash", {
      salonId: SALON,
      photoId: PHOTO,
    });
  });

  it("adres kopii spoza bieżącego magazynu → kopia usunięta, PUBLIC_COPY_UNRECOGNIZED, bez wpisu", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")], []);
    m.upload.mockResolvedValue({ url: `https://evil.example/zdjecia-wizyt/${SALON}/x.jpg`, pathname: "x" });
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("PUBLIC_COPY_UNRECOGNIZED");
    expect(m.deleteFile).toHaveBeenCalledTimes(1);
    expect(m.ops).not.toContain("insert");
  });

  it.each([
    ["MHC03 (wyzwalacz: brak zgody na galerię)", "MHC03", "NO_GALLERY_CONSENT"],
    ["23505 (wpis już jest)", "23505", "ALREADY_IN_GALLERY"],
    ["23503 (zdjęcie usunięte w międzyczasie)", "23503", "NOT_FOUND"],
  ])("błąd wpisu %s → kopia usunięta, błąd %s", async (_label, dbCode, expected) => {
    queueChecks();
    m.queues.insert.push(Object.assign(new Error("Failed query"), { cause: { code: dbCode } }));
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe(expected);
    expect(m.deleteFile).toHaveBeenCalledTimes(1);
    expect(m.deleteFile.mock.calls[0]![0]).toMatch(COPY_RE);
  });

  it("zdjęcie usunięte między kopią a wpisem → NOT_FOUND, kopia usunięta", async () => {
    m.queues.select.push([photoRow], [consent("zdjecie_galeria")], [], []);
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("NOT_FOUND");
    expect(m.deleteFile).toHaveBeenCalledTimes(1);
    expect(m.ops).not.toContain("insert");
  });

  it("nieznany błąd wpisu → ten sam błąd, kopia usunięta", async () => {
    queueChecks();
    m.queues.insert.push(new Error("db down"));
    await expect(addVisitPhotoToGallery(SALON, PHOTO)).rejects.toThrow("db down");
    expect(m.deleteFile).toHaveBeenCalledTimes(1);
  });

  it("nieudane sprzątnięcie kopii → log public_copy_orphaned bez adresu, błąd wpisu dalej", async () => {
    queueChecks();
    m.queues.insert.push(Object.assign(new Error("Failed query"), { cause: { code: "MHC03" } }));
    m.deleteFile.mockRejectedValue(new Error("gcs down"));
    await expect(addVisitPhotoToGallery(SALON, PHOTO).catch(code)).resolves.toBe("NO_GALLERY_CONSENT");
    expect(m.logger.error).toHaveBeenCalledWith(
      "[VisitPhotos] public copy orphaned",
      expect.objectContaining({ code: "public_copy_orphaned", salonId: SALON, photoId: PHOTO })
    );
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain("zdjecia-wizyt");
  });
});

describe("loadPublicationCaptionData", () => {
  it("aktywna zgoda → tylko nazwa usługi", async () => {
    m.queues.select.push([consent("zdjecie_social")], [{ serviceName: "Strzyżenie" }]);
    await expect(loadPublicationCaptionData(SALON, PHOTO)).resolves.toEqual({ serviceName: "Strzyżenie" });
  });

  it("zgoda tylko na galerię wystarcza (opis do galerii)", async () => {
    m.queues.select.push([consent("zdjecie_galeria")], [{ serviceName: null }]);
    await expect(loadPublicationCaptionData(SALON, PHOTO)).resolves.toEqual({ serviceName: null });
  });

  it("brak zgody → null bez odczytu danych zdjęcia", async () => {
    m.queues.select.push([]);
    await expect(loadPublicationCaptionData(SALON, PHOTO)).resolves.toBeNull();
    expect(m.ops).toEqual(["select"]);
  });

  it("zgoda bez wiersza zdjęcia → null", async () => {
    m.queues.select.push([consent("zdjecie_social")], []);
    await expect(loadPublicationCaptionData(SALON, PHOTO)).resolves.toBeNull();
  });
});
