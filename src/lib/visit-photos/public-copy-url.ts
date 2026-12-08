/**
 * Adres kopii publicznej zdjęcia wizyty — jedno źródło kształtu dla aplikacji
 * i bazy (autopilot A3, migracja 0038).
 *
 * Kopia powstaje przez `lib/storage.upload` w folderze `zdjecia-wizyt/<salonId>/`
 * i ma adres zależny od sterownika (`lib/upload-url`). Wyzwalacz
 * `gallery_photos_consent_guard` nie zna konfiguracji zasobnika, więc obie
 * strony sprawdzają ten sam, zakotwiczony (`^…$`) wzorzec z TEGO modułu:
 *  - `/uploads/zdjecia-wizyt/<salonId>/<uuid>.<jpg|png|webp>` (dysk lokalny),
 *  - `https://storage.googleapis.com/<bucket>/zdjecia-wizyt/<salonId>/<uuid>.<ext>`
 *    (GCS z domyślnym adresem publicznym),
 *  - `https://<storeId>.public.blob.vercel-storage.com/zdjecia-wizyt/<salonId>/<uuid>[-<sufiks>].<ext>`
 *    (Vercel Blob dokleja losowy sufiks; GCS i dysk nie).
 *
 * Adres z dowolnym innym początkiem (obcy host, dodatkowa ścieżka przed
 * folderem, własny `GCS_PUBLIC_BASE_URL`) odpada w obu miejscach, więc baza
 * nie przyjmie kopii, której aplikacja potem nie rozpozna przy usuwaniu
 * (bez rozjazdu parserów). Własny host GCS dla kopii zdjęć wymaga zmiany
 * tego wzorca i nowej migracji z wyrażeniem z `visitPhotoCopyUrlSqlExpression`.
 *
 * Wzorzec używa tylko składni wspólnej dla RegExp w JS i wyrażeń ARE
 * w Postgresie (klasy znaków, `{m,n}`, grupy, `?`, `|`), bez flag
 * i bez ukośników wstecznych. Wielkość liter ma znaczenie (operator `~`).
 * Test `__tests__/lib/visit-photos-public-copy-url.test.ts` pilnuje, że
 * migracje 0038 i 0045 (ostatnia definicja funkcji wyzwalacza) zawierają
 * dokładnie wyrażenie zbudowane tutaj.
 */

export const VISIT_PHOTO_COPY_FOLDER = "zdjecia-wizyt";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
const EXT = "[.](jpg|png|webp)";
const BLOB_SUFFIX = "(-[A-Za-z0-9]{1,64})?";
/** Nazwa zasobnika według reguł GCS (jak BUCKET_RE w lib/gcs-config). */
const GCS_BUCKET = "[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]";
/** storeId Blob małymi literami (jak blobStoreId w lib/upload-url). */
const BLOB_STORE = "[a-z0-9]+";

/** Miejsce id salonu we wzorcu (w SQL: wyrażenie kolumny, w JS: zwalidowany UUID). */
const SALON_SLOT = "{salon}";
const FOLDER = `${VISIT_PHOTO_COPY_FOLDER}/${SALON_SLOT}/`;

const PATTERN_TEMPLATE =
  "^(" +
  [
    `/uploads/${FOLDER}${UUID}${EXT}`,
    `https://storage[.]googleapis[.]com/${GCS_BUCKET}/${FOLDER}${UUID}${EXT}`,
    `https://${BLOB_STORE}[.]public[.]blob[.]vercel-storage[.]com/${FOLDER}${UUID}${BLOB_SUFFIX}${EXT}`,
  ].join("|") +
  ")$";

/**
 * Wzorzec dla salonu albo null, gdy id salonu nie jest UUID małymi literami
 * (id trafia do wzorca, więc walidacja chroni przed wstrzyknięciem regexu).
 */
function copyUrlRegExp(salonId: string): RegExp | null {
  if (typeof salonId !== "string" || !UUID_RE.test(salonId)) return null;
  return new RegExp(PATTERN_TEMPLATE.split(SALON_SLOT).join(salonId));
}

/** Czy adres ma kształt kopii publicznej zdjęcia wizyty TEGO salonu (bez sprawdzania konfiguracji). */
export function isVisitPhotoCopyUrl(url: unknown, salonId: string): boolean {
  if (typeof url !== "string") return false;
  const re = copyUrlRegExp(salonId);
  return re !== null && re.test(url);
}

/** Wzorzec kopii dowolnego salonu (miejsce salonu zajmuje UUID), skompilowany raz. */
const ANY_SALON_COPY_RE = new RegExp(PATTERN_TEMPLATE.split(SALON_SLOT).join(UUID));

/**
 * Czy adres ma kształt kopii publicznej zdjęcia wizyty jakiegokolwiek salonu.
 * Ekrany galerii nie znają folderu salonu, a ta decyzja nie jest zabezpieczeniem
 * (tylko wyłącza optymalizator), więc nie trzeba wiązać adresu z konkretnym salonem.
 */
export function isAnyVisitPhotoCopyUrl(url: unknown): boolean {
  return typeof url === "string" && ANY_SALON_COPY_RE.test(url);
}

/**
 * Czy obraz ma omijać optymalizator `next/image` (`unoptimized`).
 * Optymalizator trzyma wynik w pamięci co najmniej `images.minimumCacheTTL`
 * (domyślnie 4 godziny) i podaje go spod `/_next/image` bez pytania GCS, więc po
 * wycofaniu zgody kopia żyłaby tam długo. Bez optymalizatora przeglądarka
 * pobiera plik wprost z GCS, gdzie kopia ma krótki `max-age`, i po usunięciu znika.
 * Dotyczy tylko kopii zdjęć wizyt; reszta galerii zostaje optymalizowana.
 */
export function shouldBypassImageOptimizer(url: unknown): boolean {
  return isAnyVisitPhotoCopyUrl(url);
}

/**
 * Ten sam wzorzec jako wyrażenie SQL, z id salonu z podanego wyrażenia,
 * np. `visitPhotoCopyUrlSqlExpression("NEW.salon_id::text")` dla wyzwalacza.
 */
export function visitPhotoCopyUrlSqlExpression(salonSqlExpr: string): string {
  const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
  return `(${PATTERN_TEMPLATE.split(SALON_SLOT).map(literal).join(` || ${salonSqlExpr} || `)})`;
}
