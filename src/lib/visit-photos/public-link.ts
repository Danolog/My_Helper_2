/**
 * Link zdjęcia wizyty dla klientki (`/zdjecie#<token>`, autopilot A4b): podgląd stanu,
 * miniatura, decyzja i wycofanie zgody — bez logowania.
 *
 * Token jest we FRAGMENCIE adresu (Ethan A4-T1, wariant a wybrany przez Ryana): przeglądarka
 * nie wysyła fragmentu do serwera, więc token nie trafia do logu żądań. Strona przekazuje go
 * wyłącznie w treści POST (`/api/visit-photos/link`, `/api/visit-photos/link/photo`).
 *
 * Kolejność w każdej funkcji: kształt tokenu → wyjście systemowe `resolvePhotoLinkToken`
 * (tylko odczyt, zwraca rodzaj linku, salon i zdjęcie; A4-T3) → dalej wyłącznie
 * `forSalon(salonId z wyniku)` z jawnym `eq(salonId)`. Dwa rodzaje linku:
 * - `decision`: jednorazowy link decyzji (14 dni); po decyzji przestaje działać;
 * - `withdrawal`: trwały link wycofania (W1), działa do wycofania i nie wygasa.
 *
 * Nazwa salonu jest częścią treści zgody: pusta nazwa daje błąd (T6), nigdy zgodę z tekstem
 * bez nazwy. Brak kontaktu do salonu daje błąd tylko na stronie decyzji; trwały link wycofania
 * działa także bez kontaktu (art. 7 ust. 3), a strona kieruje wtedy do salonu przez MyHelper. Log i ślad: tylko id salonu i zdjęcia, nigdy token, karta ani dane klientki.
 * Flaga `VISIT_PHOTOS_ENABLED`: link decyzji i miniatura tylko przy włączonej (wyłączona →
 * `invalid`/null). Trwały link wycofania działa zawsze (art. 7 ust. 3 RODO: wycofanie tak łatwe
 * jak udzielenie, także po wyłączeniu funkcji — wzór: usunięcie zdjęcia przez salon).
 */
import { and, eq } from "drizzle-orm";
import { hashConfirmToken, isConfirmTokenShape } from "@/lib/consents/confirm-token";
import type { PhotoConsentPurpose } from "@/lib/consents/constants";
import {
  PhotoConsentSalonContactError,
  photoConsentText,
  salonContactLine,
  type SalonContactFields,
} from "@/lib/consents/texts";
import { isVisitPhotosEnabled } from "@/lib/features";
import { clientConsents, salons, visitPhotos } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { resolvePhotoLinkToken, type PhotoLinkTarget } from "@/lib/server/system";
import { readPrivate } from "@/lib/storage-private";
import { decidePhotoConsentByToken, photoLinkMatchesCardInTx, withdrawPhotoConsent } from "./consents";
import { sendPhotoWithdrawnEmail } from "./link-email";
import { auditVisitPhoto, findVisitPhoto } from "./repository";
import { pushPhotoWithdrawalToOwner } from "./withdrawal-notice";

/** Stan linku do pokazania na stronie (bez danych klientki; nazwa salonu tylko przy ważnym linku). */
export type PhotoLinkView =
  | { status: "invalid" }
  | { status: "expired" }
  | { status: "withdrawn" }
  /** Link decyzji ważny: strona pokazuje zdjęcie i pola zgody. */
  | { status: "pending"; salonName: string; salonContact: string }
  /** Trwały link wycofania, zgoda aktywna: strona pokazuje zdjęcie i przycisk wycofania. */
  /** `salonContact: null` = salon bez kontaktu w profilu; wycofanie działa mimo to (art. 7 ust. 3). */
  | { status: "active"; salonName: string; salonContact: string | null };

type ResolvedLink = PhotoLinkTarget & { token: string };

/**
 * Rozwiązanie tokenu: kształt przed bazą; null = link nieważny. Link decyzji tylko przy
 * włączonej fladze; rozpoznanie linku wycofania od flagi nie zależy.
 */
async function resolveLink(token: unknown): Promise<ResolvedLink | null> {
  if (!isConfirmTokenShape(token)) return null;
  const target = await resolvePhotoLinkToken(token);
  if (!target) return null;
  if (target.kind === "decision" && !isVisitPhotosEnabled()) return null;
  return { ...target, token };
}

/** Nazwa salonu sprawdzona treścią zgody (T6): pusta → `PhotoConsentSalonNameError`. */
async function salonNameInTx(tx: DbTx, salonId: string): Promise<string> {
  const [salon] = await tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1);
  const name = salon?.name ?? "";
  photoConsentText("zdjecie_karta", name);
  return name.trim();
}

/**
 * Nazwa i kontakt salonu do strony zdjęcia (informacja art. 13 wymaga kontaktu z administratorem):
 * pusta nazwa → `PhotoConsentSalonNameError`, brak e-maila, telefonu i adresu →
 * `PhotoConsentSalonContactError` (strona decyzji: błąd zamiast pól zgody bez kontaktu).
 */
async function salonForPageInTx(tx: DbTx, salonId: string): Promise<{ salonName: string; salonContact: string }> {
  const { salonName, contact } = await salonWithContactInTx(tx, salonId);
  return { salonName, salonContact: salonContactLine(contact) };
}

/**
 * Jak `salonForPageInTx`, ale przy trwałym linku wycofania: brak kontaktu w profilu nie blokuje
 * wycofania zgody (art. 7 ust. 3 RODO) — `salonContact: null`, strona kieruje do salonu przez MyHelper.
 */
async function salonForWithdrawalPageInTx(
  tx: DbTx,
  salonId: string
): Promise<{ salonName: string; salonContact: string | null }> {
  const { salonName, contact } = await salonWithContactInTx(tx, salonId);
  try {
    return { salonName, salonContact: salonContactLine(contact) };
  } catch (error) {
    if (error instanceof PhotoConsentSalonContactError) return { salonName, salonContact: null };
    throw error;
  }
}

/** Nazwa salonu (sprawdzona treścią zgody, T6) i surowe pola kontaktu z profilu. */
async function salonWithContactInTx(
  tx: DbTx,
  salonId: string
): Promise<{ salonName: string; contact: SalonContactFields }> {
  const [salon] = await tx
    .select({ name: salons.name, email: salons.email, phone: salons.phone, address: salons.address, city: salons.city })
    .from(salons)
    .where(eq(salons.id, salonId))
    .limit(1);
  const name = salon?.name ?? "";
  photoConsentText("zdjecie_karta", name);
  return { salonName: name.trim(), contact: salon ?? {} };
}

/** Stan linku w salonie z wyniku wyjścia systemowego (czas z zegara aplikacji jak przy decyzji). */
async function linkState(link: ResolvedLink, now: Date): Promise<PhotoLinkView> {
  return forSalon(link.salonId).raw(async (tx): Promise<PhotoLinkView> => {
    if (link.kind === "decision") {
      const [photo] = await tx
        .select({ clientId: visitPhotos.clientId, expiresAt: visitPhotos.consentTokenExpiresAt })
        .from(visitPhotos)
        .where(
          and(
            eq(visitPhotos.salonId, link.salonId),
            eq(visitPhotos.id, link.photoId),
            eq(visitPhotos.consentTokenHash, hashConfirmToken(link.token))
          )
        )
        .limit(1);
      if (!photo) return { status: "invalid" };
      // SEC-A4b-1: adres karty inny niż przy wydaniu linku → link nieważny (bez podglądu zdjęcia).
      if (!(await photoLinkMatchesCardInTx(tx, link.salonId, link.photoId, photo.clientId, link.token))) {
        return { status: "invalid" };
      }
      if (!photo.expiresAt || photo.expiresAt.getTime() <= now.getTime()) return { status: "expired" };
      return { status: "pending", ...(await salonForPageInTx(tx, link.salonId)) };
    }
    const [consent] = await tx
      .select({ withdrawnAt: clientConsents.withdrawnAt })
      .from(clientConsents)
      .where(
        and(
          eq(clientConsents.salonId, link.salonId),
          eq(clientConsents.visitPhotoId, link.photoId),
          eq(clientConsents.unsubscribeToken, hashConfirmToken(link.token))
        )
      )
      .limit(1);
    if (!consent) return { status: "invalid" };
    if (consent.withdrawnAt) return { status: "withdrawn" };
    return { status: "active", ...(await salonForWithdrawalPageInTx(tx, link.salonId)) };
  });
}

/** Stan linku dla strony. Niczego nie zmienia (A4-T2). */
export async function openPhotoLink(token: unknown, now: Date = new Date()): Promise<PhotoLinkView> {
  const link = await resolveLink(token);
  return link ? linkState(link, now) : { status: "invalid" };
}

export type PhotoLinkImage = { data: Buffer; contentType: string };

/**
 * Bajty zdjęcia dla ważnego linku (miniatura przy polach zgody, W3). Link decyzji po terminie,
 * wycofany link, brak obiektu → null. Ślad `visit_photo.read` bez konta (`reason: link`).
 */
export async function readPhotoForLink(token: unknown, now: Date = new Date()): Promise<PhotoLinkImage | null> {
  // Miniatura zostaje za flagą: wycofanie przy wyłączonej fladze obywa się bez podglądu.
  if (!isVisitPhotosEnabled()) return null;
  const link = await resolveLink(token);
  if (!link) return null;
  const state = await linkState(link, now);
  if (state.status !== "pending" && state.status !== "active") return null;
  const photo = await findVisitPhoto(link.salonId, link.photoId);
  if (!photo || photo.status === "wygasly") return null;
  const object = await readPrivate(link.salonId, photo.objectName);
  if (!object) return null;
  // Ślad przed wydaniem bajtów: bez zapisanego wpisu odczyt nie wychodzi.
  await auditVisitPhoto("visit_photo.read", { salonId: link.salonId, photoId: photo.id, actorUserId: null, reason: "link" });
  return { data: object.data, contentType: object.contentType };
}

export type PhotoLinkDecision =
  | { status: "invalid" }
  | { status: "expired" }
  | {
      status: "decided";
      salonName: string;
      granted: PhotoConsentPurpose[];
      photoDeleted: boolean;
      /** Surowy token trwałego linku wycofania albo null (nic nie udzielono). */
      withdrawalToken: string | null;
      salonId: string;
      clientId: string;
      /** Skrót adresu, na który poszedł link decyzji (do wysyłki linku wycofania). */
      recipientHash: string;
    };

/**
 * Decyzja klientki linkiem decyzji. Trwały link wycofania nie decyduje (`invalid`).
 * Wybór bez „karta” → `PhotoConsentError("CARD_REQUIRED")` (bez zapisu).
 */
export async function decidePhotoLink(
  token: unknown,
  granted: readonly PhotoConsentPurpose[],
  now: Date = new Date()
): Promise<PhotoLinkDecision> {
  const link = await resolveLink(token);
  if (!link || link.kind !== "decision") return { status: "invalid" };
  const state = await linkState(link, now);
  if (state.status !== "pending") return state.status === "expired" ? { status: "expired" } : { status: "invalid" };
  const result = await decidePhotoConsentByToken(link.salonId, link.token, granted, now);
  if (result.status !== "decided") return result;
  return {
    status: "decided",
    salonName: state.salonName,
    granted: result.granted,
    photoDeleted: result.photoDeleted,
    withdrawalToken: result.withdrawalToken,
    salonId: link.salonId,
    clientId: result.clientId,
    recipientHash: result.recipientHash,
  };
}

export type PhotoLinkWithdrawal = { status: "invalid" } | { status: "withdrawn"; salonName: string | null };

/**
 * Wycofanie zgody trwałym linkiem (W1, art. 7 ust. 3): jeden krok, usuwa całe zdjęcie
 * (`withdrawPhotoConsent`, źródło `link_zdjecia`). Idempotentne: już wycofana → `withdrawn`.
 * Link decyzji nie wycofuje (`invalid`). Działa także przy wyłączonej fladze.
 * Po pierwszym wycofaniu (A6): wpis w panelu salonu powstał w transakcji wycofania; tu dochodzą
 * potwierdzenie e-mailem do klientki i push do właściciela — oba bez gwarancji, nie zmieniają
 * wyniku. Powtórne wycofanie nikogo nie powiadamia.
 */
export async function withdrawPhotoLink(token: unknown): Promise<PhotoLinkWithdrawal> {
  const link = await resolveLink(token);
  if (!link || link.kind !== "withdrawal") return { status: "invalid" };
  const { notice } = await withdrawPhotoConsent(link.salonId, link.photoId, { source: "link_zdjecia", withdrawnBy: null });
  const salonName = await forSalon(link.salonId)
    .raw((tx) => salonNameInTx(tx, link.salonId))
    .catch(() => null);
  if (notice) {
    const { clientId, wasPublished, recipientHash } = notice;
    await Promise.all([
      clientId
        ? sendPhotoWithdrawnEmail({ salonId: link.salonId, clientId, salonName, wasPublished, recipientHash })
        : null,
      pushPhotoWithdrawalToOwner({ salonId: link.salonId, photoId: link.photoId, wasPublished }),
    ]);
  }
  return { status: "withdrawn", salonName };
}
