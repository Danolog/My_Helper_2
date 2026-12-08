/**
 * Limity rozmiaru wgrania „Zdjęcia pracy” (A4a) wspólne dla trasy i next.config.
 * Moduł bez importów aplikacji, bo czyta go też next.config.ts przy budowie.
 *
 * Proxy Next (src/proxy.ts, matcher obejmuje /api/*) buforuje kopię ciała
 * najwyżej do `experimental.proxyClientMaxBodySize` (domyślnie 10 MiB), a nadmiar
 * ucina po cichu: trasa dostaje krótsze ciało bez błędu. Gdyby limit proxy był
 * niższy niż limit trasy, ucięte ciało przeszłoby licznik trasy i parser
 * multipart dałby 400 zamiast 413 (warunek W1, rec. #785). Dlatego limit proxy
 * jest ŚCIŚLE wyższy niż limit trasy: ciało ucięte na granicy proxy i tak
 * przekracza limit trasy, więc trasa odpowiada 413 bez względu na Content-Length.
 * Strażnik: __tests__/lib/visit-photo-upload-limits.test.ts.
 */

/** Największy plik zdjęcia; równy `PRIVATE_MAX_BYTES` z storage-private (sprawdza strażnik). */
export const VISIT_PHOTO_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** Narzut multipart ponad sam plik (granice, nagłówki części, pola deklaracji). */
export const VISIT_PHOTO_MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** Limit całego ciała żądania wgrania, liczony w trasie ze strumienia. */
export const VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES = VISIT_PHOTO_FILE_MAX_BYTES + VISIT_PHOTO_MULTIPART_OVERHEAD_BYTES;

/**
 * Limit bufora proxy Next dla wszystkich tras (`experimental.proxyClientMaxBodySize`).
 * Zapas 64 KiB ponad limit trasy: podniesienie z domyślnych 10 MiB jest pomijalne
 * dla pamięci, a ucięte ciało zawsze przekracza limit trasy (→ 413).
 */
export const PROXY_CLIENT_MAX_BODY_BYTES = VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES + 64 * 1024;
