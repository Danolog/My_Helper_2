/**
 * Token wypisania jednym kliknięciem z programu pocztowego (nagłówek
 * `List-Unsubscribe`, RFC 8058) — OSOBNY od stałego tokenu wypisania.
 *
 * Problem: RFC 8058 ustala treść POST (`List-Unsubscribe=One-Click`), więc token
 * musi być w adresie, a adres z zapytaniem trafia do logu żądań platformy. Stały
 * token wypisania (`/wypisz#<token>`) otwiera stronę wypisania ze stanem zgody
 * i nazwą salonu, dlatego nie może trafić do zapytania (E810-3: przeniesiony do
 * fragmentu adresu właśnie z tego powodu).
 *
 * Rozwiązanie bez migracji: token `o1.<base64url>` = 16 bajtów id salonu, 16 bajtów
 * id zgody i 16 bajtów HMAC-SHA256(klucz, cel + salon + zgoda). Klucz: HKDF
 * z `BETTER_AUTH_SECRET` z osobną etykietą (wzór: `visit-photos/recipient-binding.ts`).
 * Token służy wyłącznie trasie `POST /api/consents/unsubscribe/one-click`: nie ma
 * kształtu stałego tokenu, więc strona `/wypisz` i jej trasa go odrzucają, a sama
 * trasa jednego kliknięcia nie zwraca stanu zgody ani danych. Kto zobaczy go w logu,
 * może co najwyżej wypisać klientkę z tego celu — to samo, co ona sama klika.
 *
 * Bez sekretu (krótszego niż 32 znaki) token nie powstaje ani nie przechodzi
 * weryfikacji: wiadomość idzie bez nagłówków, link w treści działa dalej.
 * Zmiana sekretu unieważnia nagłówki wysłanych wiadomości (link w treści zostaje).
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { linkOrigin } from "./links";

/** Ścieżka wypisania jednym kliknięciem z programu pocztowego (RFC 8058). */
export const ONE_CLICK_UNSUBSCRIBE_PATH = "/api/consents/unsubscribe/one-click";

/** Kształt tokenu jednego kliknięcia: prefiks wersji i 48 bajtów base64url (64 znaki). */
export const ONE_CLICK_TOKEN_PATTERN = /^o1\.[A-Za-z0-9_-]{64}$/;

const TOKEN_PREFIX = "o1.";
const UUID_BYTES = 16;
const MAC_BYTES = 16;
const MIN_SECRET_LENGTH = 32;
const KEY_LABEL = "myhelper/consent-unsubscribe/one-click/v1";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let keyCache: { secret: string; key: Buffer } | null = null;

/** Klucz HMAC albo null, gdy sekretu brak (wtedy tokenów nie ma wcale). */
function derivedKey(): Buffer | null {
  const secret = process.env.BETTER_AUTH_SECRET ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return null;
  if (keyCache?.secret === secret) return keyCache.key;
  const key = Buffer.from(hkdfSync("sha256", secret, "", KEY_LABEL, 32));
  keyCache = { secret, key };
  return key;
}

function uuidToBytes(id: string): Buffer {
  return Buffer.from(id.replace(/-/g, ""), "hex");
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function mac(key: Buffer, ids: Buffer): Buffer {
  return createHmac("sha256", key).update(KEY_LABEL, "utf8").update("\n").update(ids).digest().subarray(0, MAC_BYTES);
}

/** Token jednego kliknięcia dla zgody albo null (brak sekretu albo id nie jest UUID). */
export function issueOneClickToken(salonId: string, consentId: string): string | null {
  const key = derivedKey();
  if (!key || !UUID_PATTERN.test(salonId) || !UUID_PATTERN.test(consentId)) return null;
  const ids = Buffer.concat([uuidToBytes(salonId), uuidToBytes(consentId)]);
  return TOKEN_PREFIX + Buffer.concat([ids, mac(key, ids)]).toString("base64url");
}

/** Salon i zgoda z tokenu, gdy kształt i podpis się zgadzają; inaczej null. */
export function verifyOneClickToken(token: unknown): { salonId: string; consentId: string } | null {
  if (typeof token !== "string" || !ONE_CLICK_TOKEN_PATTERN.test(token)) return null;
  const key = derivedKey();
  if (!key) return null;
  const bytes = Buffer.from(token.slice(TOKEN_PREFIX.length), "base64url");
  if (bytes.length !== 2 * UUID_BYTES + MAC_BYTES) return null;
  const ids = bytes.subarray(0, 2 * UUID_BYTES);
  if (!timingSafeEqual(bytes.subarray(2 * UUID_BYTES), mac(key, ids))) return null;
  return { salonId: bytesToUuid(ids.subarray(0, UUID_BYTES)), consentId: bytesToUuid(ids.subarray(UUID_BYTES)) };
}

/**
 * Nagłówki wypisania dla programów pocztowych (RFC 2369 i RFC 8058) albo null, gdy
 * tokenu albo adresu aplikacji (https) nie ma. W adresie wyłącznie token jednego
 * kliknięcia, nigdy stały token wypisania.
 */
export function consentListUnsubscribeHeaders(salonId: string, consentId: string): Record<string, string> | null {
  const token = issueOneClickToken(salonId, consentId);
  const origin = linkOrigin();
  if (!token || !origin) return null;
  return {
    "List-Unsubscribe": `<${origin}${ONE_CLICK_UNSUBSCRIBE_PATH}?token=${token}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
