import { randomUUID } from "crypto";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import { join, resolve, sep } from "path";
import { gcsPublicTarget } from "@/lib/gcs-config";
import { resolveStorageDriver } from "@/lib/storage";

/**
 * Prywatny magazyn zdjęć wizyt (autopilot, A1).
 *
 * Zdjęcie pracy przed zgodą klientki nie może mieć publicznego adresu, więc
 * ten moduł nigdy go nie zwraca: zapis oddaje tylko nazwę obiektu, a odczyt
 * oddaje bajty. Pokazanie zdjęcia to trasa serwera, która sprawdza
 * uprawnienia i strumieniuje odpowiedź (A2+).
 *
 * Dlaczego strumieniowanie przez serwer, a nie podpisany adres V4:
 * - podpisany adres na Cloud Run bez klucza wymaga API IAM Credentials
 *   (signBlob) i roli iam.serviceAccountTokenCreator konta usługi na samym
 *   sobie — dodatkowe uprawnienie i dodatkowy krok w chmurze;
 * - podpisany adres działa jak hasło do zdjęcia: kto go ma (historia, logi,
 *   przekazany link), ten widzi zdjęcie do wygaśnięcia, bez sprawdzenia
 *   uprawnień; trasa serwera sprawdza je przy każdym odczycie.
 *
 * Zasady (fail-closed):
 * - `STORAGE_DRIVER=gcs` → wymagany `GCS_VISIT_PHOTOS_BUCKET`, inny niż publiczny
 *   `GCS_BUCKET`; brak albo ten sam zasobnik → błąd (także poza produkcją);
 * - `vercel-blob` albo `local` przy `NODE_ENV=production` → błąd (Vercel Blob
 *   nie ma tu trybu prywatnego, dysk Cloud Run jest ulotny);
 * - poza produkcją sterownik inny niż gcs pisze do `.data/private` w katalogu
 *   projektu — nigdy pod `public/`, więc Next tego nie serwuje;
 * - nazwa obiektu: `<uuid salonu>/<uuid>.<jpg|png|webp>` — bez danych
 *   osobowych i bez nazwy pliku od klienta; każda operacja sprawdza, że nazwa
 *   należy do podanego salonu.
 */

type PrivateStorageEnv = Readonly<Record<string, string | undefined>>;

export type PrivateStorageTarget =
  | { kind: "gcs"; bucket: string }
  | { kind: "local"; dir: string };

/** Typy zdjęć przyjmowane do prywatnego magazynu i ich rozszerzenia w nazwie obiektu. */
export const PRIVATE_IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;

export type PrivateImageType = keyof typeof PRIVATE_IMAGE_TYPES;

/** Górna granica zdjęcia z telefonu; Cloud Run przyjmuje żądanie do 32 MiB. */
export const PRIVATE_MAX_BYTES = 10 * 1024 * 1024;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SALON_ID_RE = new RegExp(`^${UUID}$`);
const OBJECT_NAME_RE = new RegExp(`^(${UUID})/${UUID}\\.(jpg|png|webp)$`);

/** Ta sama reguła nazwy zasobnika co dla publicznego (lib/gcs-config). */
const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;

/** Katalog lokalnego magazynu prywatnego (tylko poza produkcją). */
export const LOCAL_PRIVATE_DIR = join(".data", "private");

const CONTENT_TYPE_BY_EXT: Record<string, PrivateImageType> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export function resolvePrivateStorage(env: PrivateStorageEnv = process.env): PrivateStorageTarget {
  const driver = resolveStorageDriver(env);

  if (driver === "gcs") {
    const bucket = env.GCS_VISIT_PHOTOS_BUCKET?.trim();
    if (!bucket) {
      throw new Error("Private storage requires GCS_VISIT_PHOTOS_BUCKET when STORAGE_DRIVER=gcs");
    }
    if (!BUCKET_RE.test(bucket) || bucket.includes("..")) {
      throw new Error("GCS_VISIT_PHOTOS_BUCKET is not a valid bucket name");
    }
    // Publiczny zasobnik ma odczyt dla allUsers — zdjęcie przed zgodą byłoby publiczne.
    const publicBucket = gcsPublicTarget(env)?.bucket;
    if (publicBucket === bucket) {
      throw new Error("GCS_VISIT_PHOTOS_BUCKET must differ from the public GCS_BUCKET");
    }
    return { kind: "gcs", bucket };
  }

  if (env.NODE_ENV === "production") {
    throw new Error(
      `Private storage is disabled for STORAGE_DRIVER=${driver} in production. Set STORAGE_DRIVER=gcs with GCS_VISIT_PHOTOS_BUCKET.`,
    );
  }
  return { kind: "local", dir: resolve(process.cwd(), LOCAL_PRIVATE_DIR) };
}

function assertSalonId(salonId: string): void {
  if (!SALON_ID_RE.test(salonId)) {
    throw new Error("Invalid salon id for private storage");
  }
}

/**
 * Sprawdza nazwę obiektu i przynależność do salonu; zwraca typ treści
 * wynikający z rozszerzenia (nie z wejścia).
 */
function assertObjectOfSalon(salonId: string, pathname: string): PrivateImageType {
  assertSalonId(salonId);
  const match = OBJECT_NAME_RE.exec(pathname);
  if (!match || match[1] !== salonId) {
    throw new Error("Private object name is outside the salon prefix");
  }
  return CONTENT_TYPE_BY_EXT[match[2]!]!;
}

/** Nowa nazwa obiektu: `<salonId>/<uuid>.<ext>`. */
export function newPrivateObjectName(salonId: string, contentType: PrivateImageType): string {
  assertSalonId(salonId);
  const ext = PRIVATE_IMAGE_TYPES[contentType];
  if (!ext) throw new Error("Content type not allowed for private storage");
  return `${salonId}/${randomUUID()}.${ext}`;
}

/** Pierwsze bajty pliku muszą pasować do deklarowanego typu (nie ufamy nagłówkowi). */
function matchesSignature(data: Buffer, contentType: PrivateImageType): boolean {
  switch (contentType) {
    case "image/jpeg":
      return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    case "image/png":
      return (
        data.length >= 8 &&
        data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case "image/webp":
      return (
        data.length >= 12 &&
        data.subarray(0, 4).toString("latin1") === "RIFF" &&
        data.subarray(8, 12).toString("latin1") === "WEBP"
      );
    default:
      return false;
  }
}

/** Ścieżka lokalna; druga linia obrony obok wyrażenia nazwy. */
function localPath(dir: string, pathname: string): string {
  const full = resolve(dir, pathname);
  if (!full.startsWith(dir + sep)) {
    throw new Error("Private object name is outside the salon prefix");
  }
  return full;
}

async function gcsPrivateFile(bucket: string, pathname: string) {
  // Import leniwy, jak w lib/storage: bez SDK Google poza sterownikiem gcs.
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(bucket).file(pathname);
}

function isNotFound(error: unknown): boolean {
  const e = error as { code?: unknown } | null;
  return e?.code === 404 || e?.code === "ENOENT";
}

export interface PrivateUploadResult {
  /** Nazwa obiektu do zapisania w bazie. Celowo bez adresu. */
  pathname: string;
}

/**
 * Zapisuje zdjęcie w prywatnym magazynie. `pathname` z newPrivateObjectName;
 * istniejący obiekt nie jest nadpisywany.
 */
export async function uploadPrivate(
  salonId: string,
  pathname: string,
  data: Buffer,
  contentType: string,
): Promise<PrivateUploadResult> {
  const expectedType = assertObjectOfSalon(salonId, pathname);
  if (contentType !== expectedType) {
    throw new Error("Content type does not match the object name");
  }
  if (data.length === 0 || data.length > PRIVATE_MAX_BYTES) {
    throw new Error(`Private file must be between 1 byte and ${PRIVATE_MAX_BYTES / 1024 / 1024}MB`);
  }
  if (!matchesSignature(data, expectedType)) {
    throw new Error("File content does not match its content type");
  }

  const target = resolvePrivateStorage();
  if (target.kind === "gcs") {
    const file = await gcsPrivateFile(target.bucket, pathname);
    await file.save(data, {
      resumable: false,
      contentType: expectedType,
      metadata: { cacheControl: "private, no-store" },
      // Zapis tylko, gdy obiekt jeszcze nie istnieje.
      preconditionOpts: { ifGenerationMatch: 0 },
    });
    return { pathname };
  }

  const full = localPath(target.dir, pathname);
  await mkdir(resolve(full, ".."), { recursive: true });
  await writeFile(full, data, { flag: "wx" });
  return { pathname };
}

export interface PrivateObject {
  data: Buffer;
  contentType: PrivateImageType;
}

/** Odczyt bajtów zdjęcia salonu; brak obiektu (np. po retencji) → `null`. */
export async function readPrivate(salonId: string, pathname: string): Promise<PrivateObject | null> {
  const contentType = assertObjectOfSalon(salonId, pathname);
  const target = resolvePrivateStorage();
  try {
    if (target.kind === "gcs") {
      const [data] = await (await gcsPrivateFile(target.bucket, pathname)).download();
      return { data, contentType };
    }
    return { data: await readFile(localPath(target.dir, pathname)), contentType };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Usuwa zdjęcie salonu; brak obiektu nie jest błędem. */
export async function deletePrivate(salonId: string, pathname: string): Promise<void> {
  assertObjectOfSalon(salonId, pathname);
  const target = resolvePrivateStorage();
  if (target.kind === "gcs") {
    await (await gcsPrivateFile(target.bucket, pathname)).delete({ ignoreNotFound: true });
    return;
  }
  try {
    await unlink(localPath(target.dir, pathname));
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}
