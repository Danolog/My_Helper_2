/**
 * Powiązanie linku decyzji o zdjęciu z adresem e-mail karty (SEC-A4b-1).
 *
 * Problem: link decyzji idzie na adres z karty klientki, a adres na karcie zmienia personel.
 * Bez powiązania personel mógłby po wysyłce wpisać na kartę własny adres, wysłać link ponownie
 * do siebie albo (przy wycieku linku) zdecydować za klientkę, a stary link dalej by działał.
 *
 * Rozwiązanie bez migracji: surowy token (32 bajty, 43 znaki base64url — ten sam kształt co
 * dotąd, w bazie dalej tylko jego skrót SHA-256) to 16 bajtów losowych i 16 bajtów
 * HMAC-SHA256(klucz, id zdjęcia + adres + część losowa). Podgląd, miniatura i decyzja liczą
 * HMAC z adresem, który karta ma TERAZ: zmiana adresu na karcie (dowolną ścieżką, także
 * przyszłą) unieważnia link od razu; powrót do tego samego adresu przywraca go.
 *
 * Klucz: HKDF z `BETTER_AUTH_SECRET` z osobną etykietą (wzór: `email-recipient-limit.ts`).
 * Zmiana sekretu unieważnia oczekujące linki decyzji (14 dni) — salon wysyła je ponownie.
 * Linki wycofania (W1) nie są powiązane z adresem: wycofanie ma działać zawsze.
 *
 * Skrót adresu do śladu (`photoRecipientHash`): HMAC z osobną etykietą, więc z logu nie da się
 * odczytać adresu ani sprawdzić go słownikiem bez sekretu.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { isConfirmTokenShape } from "@/lib/consents/confirm-token";
import { normalizeConsentContact } from "@/lib/consents/contact";

const NONCE_BYTES = 16;
const MAC_BYTES = 16;
const BINDING_LABEL = "myhelper/visit-photo-link/recipient-binding/v1";
const AUDIT_LABEL = "myhelper/visit-photo-link/recipient-audit/v1";

const keyCache = new Map<string, { secret: string; key: Buffer }>();

function derivedKey(label: string): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET ?? "";
  const cached = keyCache.get(label);
  if (cached && cached.secret === secret) return cached.key;
  const key = Buffer.from(hkdfSync("sha256", secret, "", label, 32));
  keyCache.set(label, { secret, key });
  return key;
}

function bindingMac(photoId: string, email: string, nonce: Buffer): Buffer {
  return createHmac("sha256", derivedKey(BINDING_LABEL))
    .update(photoId, "utf8")
    .update("\n")
    .update(email, "utf8")
    .update("\n")
    .update(nonce)
    .digest()
    .subarray(0, MAC_BYTES);
}

/**
 * Nowy surowy token linku decyzji powiązany ze zdjęciem i adresem (znormalizowanym jak zgody:
 * bez spacji na brzegach, małe litery). Adres niepoprawny → błąd programisty (wołający sprawdza).
 */
export function issueBoundPhotoLinkToken(photoId: string, rawEmail: string): string {
  const email = normalizeConsentContact("email", rawEmail);
  if (!email) throw new Error("visit photo link: recipient email required");
  const nonce = randomBytes(NONCE_BYTES);
  return Buffer.concat([nonce, bindingMac(photoId, email, nonce)]).toString("base64url");
}

/**
 * Czy token linku decyzji powstał dla tego zdjęcia i tego adresu. Brak albo niepoprawny adres
 * karty, zły kształt tokenu albo token sprzed powiązania → false (link nieważny).
 */
export function photoLinkTokenBoundTo(token: string, photoId: string, rawEmail: string | null | undefined): boolean {
  const email = normalizeConsentContact("email", rawEmail);
  if (!email || !isConfirmTokenShape(token)) return false;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== NONCE_BYTES + MAC_BYTES) return false;
  const expected = bindingMac(photoId, email, bytes.subarray(0, NONCE_BYTES));
  return timingSafeEqual(bytes.subarray(NONCE_BYTES), expected);
}

/** Skrót adresu do śladu (HMAC, base64url, 43 znaki); null dla niepoprawnego adresu. */
export function photoRecipientHash(rawEmail: string | null | undefined): string | null {
  const email = normalizeConsentContact("email", rawEmail);
  return email ? createHmac("sha256", derivedKey(AUDIT_LABEL)).update(email, "utf8").digest("base64url") : null;
}
