/**
 * Zgody klienta na zdjęcie wizyty (autopilot A3): jednorazowy link decyzji,
 * zapis decyzji w rejestrze zgód (`client_consents`) i wycofanie.
 *
 * Model (migracja 0038, opis w nagłówku pliku SQL):
 * - zgoda dotyczy jednego zdjęcia: wiersz rejestru wiąże id zdjęcia i skrót
 *   SHA-256 jego bajtów; trzy niezależne zakresy (`PHOTO_CONSENT_PURPOSES`):
 *   karta, media społecznościowe salonu, galeria. Każdy zakres to osobny
 *   wiersz z decyzją `udzielona` albo `odmowa`, wersją treści, czasem z bazy
 *   i źródłem (`link_zdjecia` = klient sam, `personel` = tylko odmowa);
 * - zgody udziela wyłącznie klient linkiem `/zdjecie/<token>` (strona w A4).
 *   Surowy token istnieje tylko w pamięci żądania, które go wysyła; w bazie
 *   jest skrót (`visit_photos.consent_token_hash`) i termin ważności;
 * - brak jakiejkolwiek zgody (odmowa wszystkich zakresów) = zdjęcie usunięte
 *   od razu, razem z obiektem (warunek A2-2 recenzji #760);
 * - wycofanie = usunięcie WSZYSTKICH kopii w jednej transakcji (kopia
 *   publiczna i wpis galerii, obiekt prywatny, wiersz zdjęcia), potem ślad
 *   w rejestrze (`withdrawn_at`); status `wycofany` nie zostaje na wierszu,
 *   bo wiersza już nie ma (R1(b) recenzji #769). Wyzwalacz w bazie odrzuca
 *   wycofanie zgody na zdjęcie, które wciąż istnieje.
 *
 * Wszystko przez `forSalon(salonId)` z jawnym `eq(salonId)`. salonId dla
 * linku klienta rozwiąże wyjście systemowe w A4 (strona bez sesji); tutaj
 * przychodzi od wołającego. Log: tylko id salonu i zdjęcia, zakresy i liczniki;
 * nigdy token, karta ani dane klienta.
 */
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { PHOTO_CONSENT_PURPOSES, type PhotoConsentPurpose } from "@/lib/consents/constants";
import { generateConfirmToken, hashConfirmToken, isConfirmTokenShape } from "@/lib/consents/confirm-token";
import { generateUnsubscribeToken } from "@/lib/consents/registry";
import { PHOTO_CONSENT_VERSION } from "@/lib/consents/texts";
import { isVisitPhotosEnabled } from "@/lib/features";
import { clientConsents, visitPhotos } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { auditVisitPhoto, deletePhotosInTx } from "./repository";

/** Ważność linku decyzji: 14 dni (obiekt prywatny i tak znika po 30 dniach). */
export const PHOTO_CONSENT_LINK_TTL_MS = 14 * 24 * 60 * 60_000;

export type PhotoConsentErrorCode = "DISABLED" | "NOT_FOUND" | "NO_CLIENT" | "ALREADY_DECIDED";

/** Błąd biznesowy ścieżki zgód; trasa (A4) mapuje kod na odpowiedź. */
export class PhotoConsentError extends Error {
  constructor(readonly code: PhotoConsentErrorCode) {
    super(`visit photo consent: ${code}`);
    this.name = "PhotoConsentError";
  }
}

type PhotoRow = {
  id: string;
  clientId: string | null;
  objectName: string;
  contentHash: string;
  consentTokenExpiresAt: Date | null;
};

const PHOTO_COLUMNS = {
  id: visitPhotos.id,
  clientId: visitPhotos.clientId,
  objectName: visitPhotos.objectName,
  contentHash: visitPhotos.contentHash,
  consentTokenExpiresAt: visitPhotos.consentTokenExpiresAt,
};

/** Zdjęcie salonu zablokowane do końca transakcji (decyzja i wycofanie nie biegną równolegle). */
async function lockPhoto(tx: DbTx, salonId: string, photoId: string): Promise<PhotoRow | null> {
  const [row] = await tx
    .select(PHOTO_COLUMNS)
    .from(visitPhotos)
    .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photoId)))
    .limit(1)
    .for("update");
  return row ?? null;
}

/** Czy zdjęcie ma już niewycofaną decyzję w którymkolwiek zakresie. */
async function hasDecision(tx: DbTx, salonId: string, photoId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: clientConsents.id })
    .from(clientConsents)
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        eq(clientConsents.visitPhotoId, photoId),
        isNull(clientConsents.withdrawnAt)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** Wiersze decyzji dla wszystkich trzech zakresów (czas z bazy; decyzja zapada przy zapisie). */
function decisionRows(
  salonId: string,
  photo: PhotoRow & { clientId: string },
  granted: ReadonlySet<PhotoConsentPurpose>,
  recorder: { source: "link_zdjecia"; recordedBy: null } | { source: "personel"; recordedBy: string }
) {
  return PHOTO_CONSENT_PURPOSES.map((purpose) => ({
    salonId,
    clientId: photo.clientId,
    purpose,
    channel: null,
    source: recorder.source,
    recordedBy: recorder.recordedBy,
    contentVersion: PHOTO_CONSENT_VERSION[purpose],
    // Wiersz zgody na zdjęcie nie ma linku wypisania (registry zwraca dla niego „invalid”),
    // ale kolumna jest wymagana: losowa wartość bez użycia.
    unsubscribeToken: generateUnsubscribeToken(),
    grantedAt: sql`now()`,
    confirmedAt: sql`now()`,
    visitPhotoId: photo.id,
    photoHash: photo.contentHash,
    decision: granted.has(purpose) ? ("udzielona" as const) : ("odmowa" as const),
  }));
}

export type IssuedPhotoConsentLink = {
  /**
   * SUROWY token do linku `/zdjecie/<token>` (w bazie tylko skrót). Wyłącznie
   * do wiadomości do klienta w tym samym żądaniu — nie do odpowiedzi, logu ani bazy.
   */
  token: string;
  expiresAt: Date;
};

/**
 * Wydaje (albo wydaje ponownie, unieważniając poprzedni) link decyzji klienta.
 * Tylko przy włączonej fladze, dla zdjęcia z kartą klienta i bez decyzji.
 */
export async function issuePhotoConsentLink(
  salonId: string,
  photoId: string,
  actorUserId: string,
  now: Date = new Date()
): Promise<IssuedPhotoConsentLink> {
  if (!isVisitPhotosEnabled()) throw new PhotoConsentError("DISABLED");
  const token = generateConfirmToken();
  const expiresAt = new Date(now.getTime() + PHOTO_CONSENT_LINK_TTL_MS);
  await forSalon(salonId).raw(async (tx) => {
    const photo = await lockPhoto(tx, salonId, photoId);
    if (!photo) throw new PhotoConsentError("NOT_FOUND");
    if (!photo.clientId) throw new PhotoConsentError("NO_CLIENT");
    if (await hasDecision(tx, salonId, photoId)) throw new PhotoConsentError("ALREADY_DECIDED");
    await tx
      .update(visitPhotos)
      .set({ consentTokenHash: hashConfirmToken(token), consentTokenExpiresAt: expiresAt })
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photoId)));
  });
  auditVisitPhoto("visit_photo.consent_link_issued", { salonId, photoId, actorUserId });
  return { token, expiresAt };
}

export type PhotoConsentDecisionResult =
  | { status: "decided"; granted: PhotoConsentPurpose[]; photoDeleted: boolean }
  | { status: "expired" }
  | { status: "invalid" };

/**
 * Decyzja klienta z linku: jeden wiersz na każdy zakres (`granted` = zaznaczone,
 * reszta = odmowa), token unieważniony. Bez żadnej zgody zdjęcie jest usuwane
 * w tej samej transakcji. Link jest jednorazowy: drugi raz → `invalid`.
 * Zły kształt, nieznany token albo zdjęcie innego salonu → `invalid`.
 */
export async function decidePhotoConsentByToken(
  salonId: string,
  token: unknown,
  granted: readonly PhotoConsentPurpose[],
  now: Date = new Date()
): Promise<PhotoConsentDecisionResult> {
  if (!isVisitPhotosEnabled() || !isConfirmTokenShape(token)) return { status: "invalid" };
  const grantedSet = new Set(granted.filter((purpose) => PHOTO_CONSENT_PURPOSES.includes(purpose)));
  const result = await forSalon(salonId).raw(async (tx): Promise<PhotoConsentDecisionResult & { photoId?: string }> => {
    const [found] = await tx
      .select(PHOTO_COLUMNS)
      .from(visitPhotos)
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.consentTokenHash, hashConfirmToken(token))))
      .limit(1)
      .for("update");
    if (!found || !found.clientId) return { status: "invalid" };
    if (!found.consentTokenExpiresAt || found.consentTokenExpiresAt.getTime() <= now.getTime()) {
      return { status: "expired" };
    }
    const photo = { ...found, clientId: found.clientId };
    await tx.insert(clientConsents).values(decisionRows(salonId, photo, grantedSet, { source: "link_zdjecia", recordedBy: null }));
    await tx
      .update(visitPhotos)
      .set({ consentTokenHash: null, consentTokenExpiresAt: null })
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photo.id)));
    const photoDeleted =
      grantedSet.size === 0 && (await deletePhotosInTx(tx, salonId, [photo], null, "consent_refused")) > 0;
    return { status: "decided", granted: [...grantedSet], photoDeleted, photoId: photo.id };
  });
  if (result.status === "decided" && result.photoId) {
    auditVisitPhoto("visit_photo.consent_decided", {
      salonId,
      photoId: result.photoId,
      actorUserId: null,
      reason: result.granted.length > 0 ? `granted:${[...result.granted].sort().join(",")}` : "refused",
    });
    return { status: "decided", granted: result.granted, photoDeleted: result.photoDeleted };
  }
  return result;
}

export type PhotoWithdrawalSource =
  | { source: "link_zdjecia"; withdrawnBy: null }
  | { source: "personel"; withdrawnBy: string };

export type PhotoWithdrawalResult = { photoDeleted: boolean; withdrawn: number };

/**
 * Wycofanie zgody na zdjęcie (klient na stronie zdjęcia albo personel na
 * prośbę klienta): w JEDNEJ transakcji usuwa wszystkie kopie (kopia publiczna
 * i wpis galerii, obiekt prywatny, wiersz), a potem zapisuje wycofanie
 * wszystkich niewycofanych udzielonych zgód tego zdjęcia (ślad w rejestrze).
 * Wycofanie dotyczy całego zdjęcia, nie pojedynczego zakresu. Idempotentne:
 * zdjęcie już usunięte i zgody wycofane → `{ photoDeleted: false, withdrawn: 0 }`.
 */
export async function withdrawPhotoConsent(
  salonId: string,
  photoId: string,
  by: PhotoWithdrawalSource
): Promise<PhotoWithdrawalResult> {
  const result = await forSalon(salonId).raw(async (tx) => {
    const photo = await lockPhoto(tx, salonId, photoId);
    const photoDeleted = photo
      ? // Art. 7 ust. 3: wycofanie nie może się wywrócić na nierozpoznanej kopii (ślad + ręczne sprzątnięcie).
        (await deletePhotosInTx(tx, salonId, [photo], by.withdrawnBy, "consent_withdrawn", "orphan")) > 0
      : false;
    const rows = await tx
      .update(clientConsents)
      .set({ withdrawnAt: sql`now()`, withdrawnSource: by.source, withdrawnBy: by.withdrawnBy })
      .where(
        and(
          eq(clientConsents.salonId, salonId),
          eq(clientConsents.visitPhotoId, photoId),
          eq(clientConsents.decision, "udzielona"),
          isNull(clientConsents.withdrawnAt)
        )
      )
      .returning({ id: clientConsents.id });
    return { photoDeleted, withdrawn: rows.length };
  });
  if (result.photoDeleted || result.withdrawn > 0) {
    auditVisitPhoto("visit_photo.consent_withdrawn", {
      salonId,
      photoId,
      actorUserId: by.withdrawnBy,
      reason: by.source,
    });
  }
  return result;
}

/**
 * Odmowa przekazana personelowi (np. klient mówi w salonie „nie”), zanim
 * klient zdecydował linkiem: odmowa we wszystkich zakresach z kontem personelu
 * i usunięcie zdjęcia w tej samej transakcji. Gdy klient już udzielił zgody,
 * to jest wycofanie (`withdrawPhotoConsent`). false = brak zdjęcia w salonie.
 */
export async function refusePhotoByStaff(salonId: string, photoId: string, actorUserId: string): Promise<boolean> {
  const outcome = await forSalon(salonId).raw(async (tx) => {
    const photo = await lockPhoto(tx, salonId, photoId);
    if (!photo) return "missing" as const;
    if (await hasDecision(tx, salonId, photoId)) return "decided" as const;
    // Zdjęcie bez karty nie ma czyjej odmowy zapisać (CHECK: aktywny wiersz wskazuje kartę).
    if (photo.clientId) {
      await tx
        .insert(clientConsents)
        .values(
          decisionRows(salonId, { ...photo, clientId: photo.clientId }, new Set(), { source: "personel", recordedBy: actorUserId })
        );
    }
    await deletePhotosInTx(tx, salonId, [photo], actorUserId, "consent_refused");
    return "refused" as const;
  });
  if (outcome === "decided") {
    return (await withdrawPhotoConsent(salonId, photoId, { source: "personel", withdrawnBy: actorUserId })).photoDeleted;
  }
  return outcome === "refused";
}

/**
 * Zakresy z aktywną zgodą na to zdjęcie W OBECNEJ postaci (skrót bajtów
 * zgody = skrót zdjęcia). Pusta lista = brak podstawy do pokazania zdjęcia
 * poza salonem. Kolejka publikacji (A5) i galeria pytają tutaj; baza
 * i tak wymusza to samo wyzwalaczem.
 */
export async function activePhotoConsentScopes(salonId: string, photoId: string): Promise<PhotoConsentPurpose[]> {
  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .select({ purpose: clientConsents.purpose })
      .from(clientConsents)
      .innerJoin(
        visitPhotos,
        and(eq(visitPhotos.id, clientConsents.visitPhotoId), eq(visitPhotos.contentHash, clientConsents.photoHash))
      )
      .where(
        and(
          eq(clientConsents.salonId, salonId),
          eq(visitPhotos.salonId, salonId),
          eq(clientConsents.visitPhotoId, photoId),
          inArray(clientConsents.purpose, [...PHOTO_CONSENT_PURPOSES]),
          eq(clientConsents.decision, "udzielona"),
          isNotNull(clientConsents.confirmedAt),
          isNull(clientConsents.withdrawnAt)
        )
      )
  );
  return PHOTO_CONSENT_PURPOSES.filter((purpose) => rows.some((row) => row.purpose === purpose));
}
