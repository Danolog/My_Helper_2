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
 * - zgody udziela wyłącznie klient linkiem `/zdjecie#<token>` (token we
 *   fragmencie adresu, do serwera tylko w treści POST; strona w A4b).
 *   Surowy token istnieje tylko w pamięci żądania, które go wysyła; w bazie
 *   jest skrót (`visit_photos.consent_token_hash`) i termin ważności;
 * - zgoda „karta” jest warunkiem „social” i „galerii” (A4-Z, wariant b):
 *   wybór bez niej to błąd walidacji przed bazą, link zostaje ważny;
 * - po decyzji z jakąkolwiek zgodą klient dostaje TRWAŁY link wycofania (W1,
 *   art. 7 ust. 3): skrót jego tokenu leży w `client_consents.unsubscribe_token`
 *   wiersza „karta” (każdy wiersz ma własny skrót — indeks unikalny; skróty
 *   pozostałych zakresów pochodzą z tokenów, których nikt nie dostaje). Link
 *   działa do wycofania i nie wygasa; ogólna trasa wypisania odrzuca cele
 *   zdjęć (`registry.ts`), więc skrót odczytany z bazy niczego tam nie robi;
 * - brak jakiejkolwiek zgody (odmowa wszystkich zakresów) = zdjęcie usunięte
 *   od razu, razem z obiektem (warunek A2-2 recenzji #760);
 * - wycofanie = usunięcie WSZYSTKICH kopii w jednej transakcji (kopia
 *   publiczna i wpis galerii, obiekt prywatny, wiersz zdjęcia), potem ślad
 *   w rejestrze (`withdrawn_at`); status `wycofany` nie zostaje na wierszu,
 *   bo wiersza już nie ma (R1(b) recenzji #769). Wyzwalacz w bazie odrzuca
 *   wycofanie zgody na zdjęcie, które wciąż istnieje.
 *
 * - link decyzji idzie wyłącznie na adres, który karta miała przy zrobieniu zdjęcia (migracja 0040,
 *   SEC-A4b-1): zdjęcie trzyma skrót tego adresu (`client_email_hash`), a bieżący adres karty
 *   o innym skrócie blokuje wydanie linku (`CARD_EMAIL_CHANGED`). Wydanie zapisuje konto personelu
 *   i czas jego oświadczenia, że adres podała klientka; decyzja z linku kopiuje do wierszy zgody
 *   skrót adresu odbiorcy (kanał e-mail) oraz konto i czas oświadczenia — trwały dowód, a nie
 *   tylko wpis w logu (baza sprawdza zgodność z wierszem zdjęcia wyzwalaczem).
 *
 * Wszystko przez `forSalon(salonId)` z jawnym `eq(salonId)`. salonId dla
 * linku klienta rozwiąże wyjście systemowe w A4 (strona bez sesji); tutaj
 * przychodzi od wołającego. Log: tylko id salonu i zdjęcia, zakresy i liczniki;
 * nigdy token, karta ani dane klienta.
 */
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { PHOTO_CONSENT_PURPOSES, type PhotoConsentPurpose } from "@/lib/consents/constants";
import { generateConfirmToken, hashConfirmToken, isConfirmTokenShape } from "@/lib/consents/confirm-token";
import { consentContactHash, normalizeConsentContact } from "@/lib/consents/contact";
import { PHOTO_CONSENT_VERSION } from "@/lib/consents/texts";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { clientConsents, clients, notifications, visitPhotos } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { issueBoundPhotoLinkToken, photoLinkTokenBoundTo } from "./recipient-binding";
import { deletePhotosInTx, recordVisitPhotoAudit } from "./repository";
import { STATEMENT_VERSION_PATTERN } from "./staff-statements";
import { photoWithdrawalNoticeText } from "./withdrawal-notice";

/** Ważność linku decyzji: 14 dni (obiekt prywatny i tak znika po 30 dniach). */
export const PHOTO_CONSENT_LINK_TTL_MS = 14 * 24 * 60 * 60_000;

export type PhotoConsentErrorCode =
  | "DISABLED"
  | "NOT_FOUND"
  | "NO_CLIENT"
  | "NO_EMAIL"
  /** Adres e-mail na karcie jest inny niż przy zrobieniu zdjęcia (albo karta nie miała go wtedy). */
  | "CARD_EMAIL_CHANGED"
  /** Personel nie potwierdził, że adres na karcie podała klientka. */
  | "RECIPIENT_NOT_CONFIRMED"
  | "ALREADY_DECIDED"
  | "CARD_REQUIRED";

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
  clientEmailHash: string | null;
  consentLinkIssuedBy: string | null;
  consentLinkStatementVersion: string | null;
  createdAt: Date;
  sharedAt: Date | null;
};

const PHOTO_COLUMNS = {
  id: visitPhotos.id,
  clientId: visitPhotos.clientId,
  objectName: visitPhotos.objectName,
  contentHash: visitPhotos.contentHash,
  consentTokenExpiresAt: visitPhotos.consentTokenExpiresAt,
  clientEmailHash: visitPhotos.clientEmailHash,
  consentLinkIssuedBy: visitPhotos.consentLinkIssuedBy,
  consentLinkStatementVersion: visitPhotos.consentLinkStatementVersion,
  createdAt: visitPhotos.createdAt,
  sharedAt: visitPhotos.sharedAt,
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

/** Znormalizowany adres e-mail karty salonu albo null (brak karty, brak albo zły adres). */
async function cardEmailInTx(tx: DbTx, salonId: string, clientId: string): Promise<string | null> {
  const [card] = await tx
    .select({ email: clients.email })
    .from(clients)
    .where(and(eq(clients.salonId, salonId), eq(clients.id, clientId)))
    .limit(1);
  return normalizeConsentContact("email", card?.email);
}

/**
 * Czy link decyzji jest powiązany z adresem, który karta zdjęcia ma TERAZ (SEC-A4b-1,
 * `./recipient-binding.ts`). Niezgodność = link nieważny; log bez tokenu i adresu.
 */
export async function photoLinkMatchesCardInTx(
  tx: DbTx,
  salonId: string,
  photoId: string,
  clientId: string | null,
  token: string
): Promise<boolean> {
  const email = clientId ? await cardEmailInTx(tx, salonId, clientId) : null;
  if (photoLinkTokenBoundTo(token, photoId, email)) return true;
  logger.warn("[VisitPhotos] decision link does not match card email", { salonId, photoId });
  return false;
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

/**
 * Zakresy zależne od zgody „karta” (A4-Z, wariant b): bez przechowania oryginału nie ma czego
 * publikować, więc „social” albo „galeria” bez „karta” to błąd, a nie zgoda.
 */
const CARD_DEPENDENT_PURPOSES: readonly PhotoConsentPurpose[] = ["zdjecie_social", "zdjecie_galeria"];

/** Czy wybór zakresów spełnia warunek „karta” (czysta funkcja; strona sprawdza to samo). */
export function photoConsentSelectionValid(granted: ReadonlySet<PhotoConsentPurpose>): boolean {
  return granted.has("zdjecie_karta") || !CARD_DEPENDENT_PURPOSES.some((purpose) => granted.has(purpose));
}

/** Skrót tokenu, którego nikt nie dostaje (kolumna wymagana i unikalna; w bazie nigdy jawny token). */
function unusedTokenHash(): string {
  return hashConfirmToken(generateConfirmToken());
}

/**
 * Kto zapisuje decyzję. Decyzja klientki z linku niesie dowód odbiorcy i wydającego (0040): skrót
 * adresu, na który poszedł link (kanał e-mail), konto personelu, które link wydało, i numer wersji
 * treści jego oświadczenia (0041). Czas
 * oświadczenia personelu baza kopiuje z wiersza zdjęcia podzapytaniem — wartość z bazy, bez
 * utraty mikrosekund w JS (wyzwalacz porównuje ją z wierszem zdjęcia).
 */
type DecisionRecorder =
  | {
      source: "link_zdjecia";
      recordedBy: null;
      recipientHash: string;
      linkIssuedBy: string;
      linkStatementVersion: string;
    }
  | { source: "personel"; recordedBy: string };

/** Wiersze decyzji dla wszystkich trzech zakresów (czas z bazy; decyzja zapada przy zapisie). */
function decisionRows(
  salonId: string,
  photo: PhotoRow & { clientId: string },
  granted: ReadonlySet<PhotoConsentPurpose>,
  recorder: DecisionRecorder,
  withdrawalTokenHash: string | null = null
) {
  const linkEvidence =
    recorder.source === "link_zdjecia"
      ? {
          channel: "email",
          contactHash: recorder.recipientHash,
          linkIssuedBy: recorder.linkIssuedBy,
          linkStatementVersion: recorder.linkStatementVersion,
          linkAttestedAt: sql`(SELECT ${visitPhotos.consentLinkAttestedAt} FROM ${visitPhotos} WHERE ${visitPhotos.id} = ${photo.id})`,
        }
      : { channel: null, contactHash: null, linkIssuedBy: null, linkStatementVersion: null, linkAttestedAt: null };
  return PHOTO_CONSENT_PURPOSES.map((purpose) => ({
    salonId,
    clientId: photo.clientId,
    purpose,
    ...linkEvidence,
    source: recorder.source,
    recordedBy: recorder.recordedBy,
    contentVersion: PHOTO_CONSENT_VERSION[purpose],
    // Skrót tokenu linku wycofania (W1) tylko w udzielonej zgodzie „karta”; w pozostałych
    // wierszach skrót tokenu, którego nikt nie dostaje. Ogólny link wypisania (registry)
    // odrzuca cele zdjęć, więc żaden z tych skrótów nie działa jako token wypisania.
    unsubscribeToken:
      purpose === "zdjecie_karta" && granted.has(purpose) && withdrawalTokenHash ? withdrawalTokenHash : unusedTokenHash(),
    grantedAt: sql`now()`,
    confirmedAt: sql`now()`,
    visitPhotoId: photo.id,
    photoHash: photo.contentHash,
    decision: granted.has(purpose) ? ("udzielona" as const) : ("odmowa" as const),
  }));
}

export type IssuedPhotoConsentLink = {
  /**
   * SUROWY token do linku `/zdjecie#<token>` (w bazie tylko skrót). Wyłącznie
   * do wiadomości do klienta w tym samym żądaniu — nie do odpowiedzi, logu ani bazy.
   */
  token: string;
  expiresAt: Date;
  /**
   * Znormalizowany adres z karty, z którym token jest powiązany (SEC-A4b-1). Wiadomość idzie
   * wyłącznie na ten adres — odczytany w tej samej transakcji, w której powstał token.
   */
  recipient: string;
};

/**
 * Kto wydaje link: konto personelu i jego oświadczenie (warunek Ryana z recenzji #792), że adres
 * e-mail na karcie podała klientka i link trafi do niej, z numerem wersji treści tego oświadczenia
 * (`./staff-statements.ts`). Bez oświadczenia albo z niepoprawnym numerem link nie powstaje.
 */
export type PhotoLinkIssuer = { actorUserId: string; recipientConfirmed: true; statementVersion: string };

/**
 * Wydaje (albo wydaje ponownie, unieważniając poprzedni) link decyzji klienta.
 * Tylko przy włączonej fladze, dla zdjęcia z kartą klienta i bez decyzji.
 * Token jest powiązany z adresem e-mail karty (SEC-A4b-1): karta bez poprawnego adresu →
 * `NO_EMAIL` (nic nie zmienione, poprzedni link zostaje); późniejsza zmiana adresu na karcie
 * unieważnia link. Adres inny niż przy zrobieniu zdjęcia (skrót `client_email_hash`, 0040)
 * albo zdjęcie bez tego skrótu → `CARD_EMAIL_CHANGED`: link dla tego zdjęcia nie powstanie
 * (zdjęcie zniknie samo po 30 dniach; następne zdjęcie działa normalnie).
 * Wydanie zapisuje na wierszu zdjęcia konto personelu, czas jego oświadczenia (z bazy) i numer
 * wersji treści oświadczenia; decyzja kopiuje je do wierszy zgody.
 * Ślad `visit_photo.consent_link_issued` z kanałem (W4) zapisuje wysyłający
 * dopiero po udanej wysyłce (`./link-email.ts`): dowód mówi, że link poszedł,
 * a nie tylko, że powstał.
 */
export async function issuePhotoConsentLink(
  salonId: string,
  photoId: string,
  issuer: PhotoLinkIssuer,
  now: Date = new Date()
): Promise<IssuedPhotoConsentLink> {
  if (!isVisitPhotosEnabled()) throw new PhotoConsentError("DISABLED");
  // Typ wymaga `true`; sprawdzenie w czasie działania chroni przed wołającym spoza TypeScriptu.
  if (
    issuer.recipientConfirmed !== true ||
    !issuer.actorUserId ||
    typeof issuer.statementVersion !== "string" ||
    !STATEMENT_VERSION_PATTERN.test(issuer.statementVersion)
  ) {
    throw new PhotoConsentError("RECIPIENT_NOT_CONFIRMED");
  }
  const expiresAt = new Date(now.getTime() + PHOTO_CONSENT_LINK_TTL_MS);
  return forSalon(salonId).raw(async (tx) => {
    const photo = await lockPhoto(tx, salonId, photoId);
    if (!photo) throw new PhotoConsentError("NOT_FOUND");
    if (!photo.clientId) throw new PhotoConsentError("NO_CLIENT");
    if (await hasDecision(tx, salonId, photoId)) throw new PhotoConsentError("ALREADY_DECIDED");
    const recipient = await cardEmailInTx(tx, salonId, photo.clientId);
    if (!recipient) throw new PhotoConsentError("NO_EMAIL");
    if (!photo.clientEmailHash || consentContactHash("email", recipient) !== photo.clientEmailHash) {
      // Log bez adresu i skrótu: wystarczą id do ustalenia, którego zdjęcia dotyczy blokada.
      logger.warn("[VisitPhotos] consent link blocked: card email differs from photo", { salonId, photoId });
      throw new PhotoConsentError("CARD_EMAIL_CHANGED");
    }
    const token = issueBoundPhotoLinkToken(photo.id, recipient);
    await tx
      .update(visitPhotos)
      .set({
        consentTokenHash: hashConfirmToken(token),
        consentTokenExpiresAt: expiresAt,
        consentLinkIssuedBy: issuer.actorUserId,
        consentLinkAttestedAt: sql`now()`,
        consentLinkStatementVersion: issuer.statementVersion,
      })
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photoId)));
    return { token, expiresAt, recipient };
  });
}

export type PhotoConsentDecisionResult =
  | {
      status: "decided";
      granted: PhotoConsentPurpose[];
      photoDeleted: boolean;
      /**
       * SUROWY token trwałego linku wycofania (`/zdjecie#<token>`, W1) albo null, gdy nic nie
       * udzielono. W bazie tylko skrót; wyłącznie do odpowiedzi dla klienta i wiadomości na kontakt
       * z karty — nie do logu.
       */
      withdrawalToken: string | null;
      /** Salon i zdjęcie — do wysyłki linku wycofania na kontakt z karty (nie do odpowiedzi). */
      photoId: string;
      clientId: string;
      /** Skrót adresu, na który poszedł link decyzji; link wycofania wychodzi tylko na ten adres. */
      recipientHash: string;
    }
  | { status: "expired" }
  | { status: "invalid" };

/**
 * Decyzja klienta z linku: jeden wiersz na każdy zakres (`granted` = zaznaczone,
 * reszta = odmowa), token unieważniony. Bez żadnej zgody zdjęcie jest usuwane
 * w tej samej transakcji. Link jest jednorazowy: drugi raz → `invalid`.
 * Zły kształt, nieznany token albo zdjęcie innego salonu → `invalid`. Adres e-mail karty inny
 * niż przy wydaniu linku (SEC-A4b-1) → `invalid` bez zapisu.
 * „social” albo „galeria” bez „karta” → `PhotoConsentError("CARD_REQUIRED")`
 * przed bazą: żaden wiersz nie powstaje, a link zostaje ważny.
 */
export async function decidePhotoConsentByToken(
  salonId: string,
  token: unknown,
  granted: readonly PhotoConsentPurpose[],
  now: Date = new Date()
): Promise<PhotoConsentDecisionResult> {
  if (!isVisitPhotosEnabled() || !isConfirmTokenShape(token)) return { status: "invalid" };
  const grantedSet = new Set(granted.filter((purpose) => PHOTO_CONSENT_PURPOSES.includes(purpose)));
  if (!photoConsentSelectionValid(grantedSet)) throw new PhotoConsentError("CARD_REQUIRED");
  const withdrawalToken = grantedSet.size > 0 ? generateConfirmToken() : null;
  const result = await forSalon(salonId).raw(async (tx): Promise<PhotoConsentDecisionResult> => {
    const [found] = await tx
      .select(PHOTO_COLUMNS)
      .from(visitPhotos)
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.consentTokenHash, hashConfirmToken(token))))
      .limit(1)
      .for("update");
    // Link sprzed 0040 (bez skrótu adresu przy zdjęciu albo bez konta wydającego) albo sprzed 0041
    // (bez numeru wersji oświadczenia) nie daje decyzji: brakowałoby trwałego dowodu odbiorcy
    // i treści oświadczenia (wyzwalacz i tak odrzuciłby taki zapis).
    if (
      !found ||
      !found.clientId ||
      !found.clientEmailHash ||
      !found.consentLinkIssuedBy ||
      !found.consentLinkStatementVersion
    ) {
      return { status: "invalid" };
    }
    if (!(await photoLinkMatchesCardInTx(tx, salonId, found.id, found.clientId, token))) return { status: "invalid" };
    if (!found.consentTokenExpiresAt || found.consentTokenExpiresAt.getTime() <= now.getTime()) {
      return { status: "expired" };
    }
    const photo = { ...found, clientId: found.clientId };
    await tx
      .insert(clientConsents)
      .values(
        decisionRows(
          salonId,
          photo,
          grantedSet,
          {
            source: "link_zdjecia",
            recordedBy: null,
            // Link powstał tylko dla adresu o skrócie ze zdjęcia, a token jest związany z tym adresem.
            recipientHash: found.clientEmailHash,
            linkIssuedBy: found.consentLinkIssuedBy,
            linkStatementVersion: found.consentLinkStatementVersion,
          },
          withdrawalToken ? hashConfirmToken(withdrawalToken) : null
        )
      );
    await tx
      .update(visitPhotos)
      .set({ consentTokenHash: null, consentTokenExpiresAt: null })
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photo.id)));
    const photoDeleted =
      grantedSet.size === 0 && (await deletePhotosInTx(tx, salonId, [photo], null, "consent_refused")) > 0;
    // Ślad decyzji w tej samej transakcji: bez wpisu nie ma decyzji.
    await recordVisitPhotoAudit(tx, "visit_photo.consent_decided", {
      salonId,
      photoId: photo.id,
      actorUserId: null,
      reason: grantedSet.size > 0 ? `granted:${[...grantedSet].sort().join(",")}` : "refused",
    });
    return {
      status: "decided",
      granted: [...grantedSet],
      photoDeleted,
      withdrawalToken,
      photoId: photo.id,
      clientId: photo.clientId,
      recipientHash: found.clientEmailHash,
    };
  });
  return result;
}

export type PhotoWithdrawalSource =
  | { source: "link_zdjecia"; withdrawnBy: null }
  | { source: "personel"; withdrawnBy: string };

/**
 * Co wycofanie zmieniło, do powiadomień po transakcji (`./withdrawal-notice.ts`, e-mail do klientki).
 * null = nic się nie zmieniło (powtórne wycofanie), więc nikogo nie powiadamiamy drugi raz.
 */
export type PhotoWithdrawalNotice = {
  /** Karta klientki (z wiersza zdjęcia albo zgody); null = karty już nie ma. */
  clientId: string | null;
  /** Salon oznaczył zdjęcie jako opublikowane: wpis w panelu niesie zadanie „usuń post”. */
  wasPublished: boolean;
  /**
   * Skrót adresu e-mail, na który poszedł link (`consentContactHash`, z wiersza zdjęcia albo zgody).
   * Potwierdzenie wycofania idzie tylko na adres karty o tym samym skrócie; null = nie wysyłać.
   */
  recipientHash: string | null;
};

export type PhotoWithdrawalResult = { photoDeleted: boolean; withdrawn: number; notice: PhotoWithdrawalNotice | null };

/**
 * Wycofanie zgody na zdjęcie (klient na stronie zdjęcia albo personel na
 * prośbę klienta): w JEDNEJ transakcji usuwa wszystkie kopie (kopia publiczna
 * i wpis galerii, obiekt prywatny, wiersz), a potem zapisuje wycofanie
 * wszystkich niewycofanych udzielonych zgód tego zdjęcia (ślad w rejestrze).
 * Wycofanie dotyczy całego zdjęcia, nie pojedynczego zakresu. W tej samej transakcji powstaje
 * wpis w powiadomieniach panelu salonu (A6) — z zadaniem „usuń post”, gdy zdjęcie było oznaczone
 * jako opublikowane (zdjęcia już nie będzie, więc tylko wpis to pamięta). Idempotentne:
 * zdjęcie już usunięte i zgody wycofane → `{ photoDeleted: false, withdrawn: 0, notice: null }`.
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
      .returning({ id: clientConsents.id, clientId: clientConsents.clientId, contactHash: clientConsents.contactHash });
    if (!photoDeleted && rows.length === 0) return { photoDeleted, withdrawn: 0, notice: null };
    // Ślad wycofania w tej samej transakcji: bez wpisu nie ma wycofania.
    await recordVisitPhotoAudit(tx, "visit_photo.consent_withdrawn", {
      salonId,
      photoId,
      actorUserId: by.withdrawnBy,
      reason: by.source,
    });
    const notice: PhotoWithdrawalNotice = {
      clientId: photo?.clientId ?? rows.find((row) => row.clientId)?.clientId ?? null,
      wasPublished: Boolean(photo?.sharedAt),
      recipientHash: photo?.clientEmailHash ?? rows.find((row) => row.contactHash)?.contactHash ?? null,
    };
    // Powiadomienie salonu w tej samej transakcji: salon dowie się o każdym wycofaniu.
    await tx.insert(notifications).values({
      salonId,
      clientId: notice.clientId,
      type: "system",
      message: photoWithdrawalNoticeText({
        source: by.source,
        takenAt: photo?.createdAt ?? null,
        sharedAt: photo?.sharedAt ?? null,
      }),
      status: "sent",
      sentAt: new Date(),
    });
    return { photoDeleted, withdrawn: rows.length, notice };
  });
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
