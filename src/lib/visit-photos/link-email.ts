/**
 * Wiadomości z linkiem zdjęcia wizyty do klientki (autopilot A4b).
 *
 * Kanał: e-mail na adres z karty klientki (najprostszy istniejący kanał: `sendEmail` z salonem,
 * blokadą salonu demo i zapisem w `notifications` samego tematu). Adres bierzemy wyłącznie
 * z karty wskazanej przez wiersz zdjęcia, nigdy z żądania (warunek listy kontrolnej A4).
 *
 * - `sendPhotoConsentRequestEmail`: prośba o decyzję. Najpierw sprawdza adres na karcie
 *   (brak → nic nie wydaje, poprzedni link zostaje ważny), potem wydaje link
 *   (`issuePhotoConsentLink`) i wysyła na adres, z którym link jest powiązany (SEC-A4b-1:
 *   ten sam odczyt karty co token; zmiana adresu na karcie unieważnia link). Link powstaje tylko
 *   z oświadczeniem personelu, że adres podała klientka (`PhotoLinkIssuer`), i tylko na adres
 *   z chwili zrobienia zdjęcia (0040; inny → `CARD_EMAIL_CHANGED`). Ślad
 *   `visit_photo.consent_link_issued` z kanałem (W4, `reason: "channel:email"`) i skrótem
 *   HMAC adresu (`recipientHash`, bez adresu jawnym tekstem) dopiero po udanej wysyłce;
 *   czas daje wpis logu.
 * - `sendPhotoWithdrawalLinkEmail`: trwały link wycofania po decyzji (W1), wysyłka bez gwarancji
 *   (link widzi też klientka na stronie po decyzji); tylko na adres, na który poszedł link decyzji.
 * - `sendPhotoWithdrawnEmail`: potwierdzenie wycofania zgody (A6), informacyjne, bez linku;
 *   wysyłka bez gwarancji (potwierdzenie widać też od razu na stronie).
 *
 * Surowy token istnieje tylko w treści wiadomości; log i ślad: id salonu i zdjęcia.
 */
import { eq, and } from "drizzle-orm";
import { consentContactHash, normalizeConsentContact } from "@/lib/consents/contact";
import { photoConsentUrl } from "@/lib/consents/links";
import { photoConsentText } from "@/lib/consents/texts";
import { renderEmailButton, renderEmailLayout, sendEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/escape-html";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { clients, salons, visitPhotos } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { issuePhotoConsentLink, PhotoConsentError, type PhotoLinkIssuer } from "./consents";
import { photoRecipientHash } from "./recipient-binding";
import { auditVisitPhoto } from "./repository";

export type PhotoLinkEmailResult =
  | { sent: true }
  /**
   * - `no_email`: karta nie ma poprawnego adresu e-mail (nic nie wydano);
   * - `no_url`: adres aplikacji nie nadaje się do linku (konfiguracja);
   * - `send_failed`: dostawca odrzucił wysyłkę albo salon demo (link wydany, ale nie poszedł).
   */
  | { sent: false; reason: "no_email" | "no_url" | "send_failed" };

/** Adres e-mail z karty zdjęcia i nazwa salonu (pusta nazwa → błąd treści zgody, T6). */
async function recipientOfPhoto(
  salonId: string,
  photoId: string
): Promise<{ clientId: string; email: string | null; salonName: string }> {
  return forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select({ clientId: visitPhotos.clientId, email: clients.email, salonName: salons.name })
      .from(visitPhotos)
      .innerJoin(salons, eq(salons.id, visitPhotos.salonId))
      .leftJoin(clients, and(eq(clients.id, visitPhotos.clientId), eq(clients.salonId, salonId)))
      .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.id, photoId)))
      .limit(1);
    if (!row) throw new PhotoConsentError("NOT_FOUND");
    if (!row.clientId) throw new PhotoConsentError("NO_CLIENT");
    photoConsentText("zdjecie_karta", row.salonName);
    return {
      clientId: row.clientId,
      email: normalizeConsentContact("email", row.email),
      salonName: row.salonName.trim(),
    };
  });
}

/** Prośba o decyzję o zdjęciu e-mailem na adres z karty. Błędy biznesowe: `PhotoConsentError`. */
export async function sendPhotoConsentRequestEmail(
  salonId: string,
  photoId: string,
  issuer: PhotoLinkIssuer
): Promise<PhotoLinkEmailResult> {
  const recipient = await recipientOfPhoto(salonId, photoId);
  if (!recipient.email) return { sent: false, reason: "no_email" };

  // Adres z transakcji wydania linku, nie ze wstępnego odczytu: token jest powiązany z nim.
  const { token, recipient: to } = await issuePhotoConsentLink(salonId, photoId, issuer);
  const url = photoConsentUrl(token);
  if (!url) return { sent: false, reason: "no_url" };

  const name = escapeHtml(recipient.salonName);
  const result = await sendEmail({
    to,
    salonId,
    clientId: recipient.clientId,
    subject: `${recipient.salonName}: prośba o zgodę na zdjęcie z wizyty`,
    html: renderEmailLayout(
      "Zdjęcie z Twojej wizyty",
      `<p>${name} zrobił zdjęcie efektu Twojej wizyty i pyta, co może z nim zrobić. Na stronie zobaczysz to zdjęcie i zdecydujesz osobno o każdym miejscu. Nie musisz się zgadzać.</p>` +
        renderEmailButton(url, "Zobacz zdjęcie i zdecyduj") +
        "<p>Link działa 14 dni. Bez Twojej zgody zdjęcie widzi tylko personel salonu, a po 30 dniach zostanie usunięte automatycznie.</p>"
    ),
  });
  if (!result.success) {
    logger.warn("[VisitPhotos] consent link e-mail not sent", { salonId, photoId, reason: result.error ?? "unknown" });
    return { sent: false, reason: "send_failed" };
  }
  const recipientHash = photoRecipientHash(to);
  await auditVisitPhoto("visit_photo.consent_link_issued", {
    salonId,
    photoId,
    actorUserId: issuer.actorUserId,
    reason: "channel:email",
    statementVersion: issuer.statementVersion,
    ...(recipientHash ? { recipientHash } : {}),
  });
  return { sent: true };
}

/** Stały kod logu: adres na karcie inny niż ten, na który poszedł link — link wycofania nie wychodzi. */
export const WITHDRAWAL_LINK_EMAIL_RECIPIENT_CHANGED_CODE = "withdrawal_link_email_recipient_changed";

/** Stały kod logu: adres na karcie inny niż ten, na który poszedł link — potwierdzenie nie wychodzi. */
export const WITHDRAWN_EMAIL_RECIPIENT_CHANGED_CODE = "withdrawn_email_recipient_changed";

/**
 * Bieżący adres e-mail z karty, ale tylko gdy ma ten sam skrót co adres, na który poszedł link
 * (`recipientHash`, zapisany przy zdjęciu i zgodzie). Adres zmieniony na karcie po zdjęciu mógłby
 * należeć do kogoś innego, a wiadomość dotyczy zdjęcia klientki. Brak karty albo adresu → null
 * bez logu; inny adres albo brak skrótu → null i log ze stałym kodem (bez adresu).
 */
async function cardEmailBoundToLink(input: {
  salonId: string;
  clientId: string;
  recipientHash: string | null;
  mismatchCode: string;
  mismatchMessage: string;
}): Promise<string | null> {
  const { salonId, clientId, recipientHash, mismatchCode, mismatchMessage } = input;
  const [card] = await forSalon(salonId).raw((tx) =>
    tx
      .select({ email: clients.email })
      .from(clients)
      .where(and(eq(clients.salonId, salonId), eq(clients.id, clientId)))
      .limit(1)
  );
  const email = normalizeConsentContact("email", card?.email);
  if (!email) return null;
  if (!recipientHash || consentContactHash("email", email) !== recipientHash) {
    logger.warn(mismatchMessage, { code: mismatchCode, salonId });
    return null;
  }
  return email;
}

/**
 * Trwały link wycofania e-mailem na adres z karty (po decyzji z jakąkolwiek zgodą). Link niesie
 * dostęp do zdjęcia, więc wychodzi tylko na adres o skrócie, na który poszedł link decyzji
 * (`recipientHash`); zmieniony adres na karcie → bez wysyłki, log ze stałym kodem. Nigdy nie
 * rzuca: brak adresu albo błąd wysyłki zostaje w logu (bez adresu i tokenu).
 */
export async function sendPhotoWithdrawalLinkEmail(input: {
  salonId: string;
  clientId: string;
  salonName: string;
  withdrawalToken: string;
  recipientHash: string | null;
}): Promise<boolean> {
  const { salonId, clientId, salonName, withdrawalToken, recipientHash } = input;
  try {
    const url = photoConsentUrl(withdrawalToken);
    if (!url) return false;
    const email = await cardEmailBoundToLink({
      salonId,
      clientId,
      recipientHash,
      mismatchCode: WITHDRAWAL_LINK_EMAIL_RECIPIENT_CHANGED_CODE,
      mismatchMessage: "[VisitPhotos] withdrawal link e-mail skipped",
    });
    if (!email) return false;
    const result = await sendEmail({
      to: email,
      salonId,
      clientId,
      subject: `${salonName}: link do wycofania zgody na zdjęcie`,
      html: renderEmailLayout(
        "Twoja zgoda na zdjęcie",
        `<p>Zapisaliśmy Twoją decyzję o zdjęciu z wizyty w ${escapeHtml(salonName)}. Zgodę możesz wycofać w każdej chwili tym linkiem. Wycofanie od razu usuwa zdjęcie z karty, z galerii i z serwisu MyHelper.</p>` +
          renderEmailButton(url, "Otwórz stronę wycofania zgody") +
          "<p>Zachowaj tę wiadomość. Link nie wygasa.</p>"
      ),
    });
    if (!result.success) {
      logger.warn("[VisitPhotos] withdrawal link e-mail not sent", { salonId, reason: result.error ?? "unknown" });
    }
    return result.success;
  } catch (error) {
    logger.error("[VisitPhotos] withdrawal link e-mail failed", { salonId, ...toErrorIdentity(error) });
    return false;
  }
}

/**
 * Potwierdzenie wycofania zgody na zdjęcie e-mailem na adres z karty (A6). Informacja, bez linku
 * i bez tokenu. Gdy salon oznaczył zdjęcie jako opublikowane, wiadomość mówi, że salon dostał
 * zadanie usunięcia posta. Wiadomość idzie tylko na adres o skrócie zapisanym przy zdjęciu i zgodzie
 * (`recipientHash`, ten sam adres, na który poszedł link): adres zmieniony na karcie po zdjęciu
 * mógłby należeć do kogoś innego, a wiadomość mówi o zdjęciu. Inny adres albo brak skrótu → bez
 * wysyłki, log ze stałym kodem. Nigdy nie rzuca: brak karty, adresu albo błąd wysyłki zostaje
 * w logu (bez adresu).
 */
export async function sendPhotoWithdrawnEmail(input: {
  salonId: string;
  clientId: string;
  salonName: string | null;
  wasPublished: boolean;
  recipientHash: string | null;
}): Promise<boolean> {
  const { salonId, clientId, salonName, wasPublished, recipientHash } = input;
  try {
    const email = await cardEmailBoundToLink({
      salonId,
      clientId,
      recipientHash,
      mismatchCode: WITHDRAWN_EMAIL_RECIPIENT_CHANGED_CODE,
      mismatchMessage: "[VisitPhotos] withdrawal confirmation e-mail skipped",
    });
    if (!email) return false;
    const name = salonName?.trim() || null;
    const where = name ? `w ${escapeHtml(name)}` : "w salonie";
    const published = wasPublished
      ? "<p>Salon oznaczył to zdjęcie jako opublikowane w mediach społecznościowych. Przekazaliśmy salonowi, żeby usunął post z Instagrama i Facebooka.</p>"
      : "";
    const result = await sendEmail({
      to: email,
      salonId,
      clientId,
      subject: name ? `${name}: zgoda na zdjęcie wycofana` : "Zgoda na zdjęcie wycofana",
      html: renderEmailLayout(
        "Zgoda wycofana",
        `<p>Wycofaliśmy Twoją zgodę na zdjęcie z wizyty ${where}. Zdjęcie usunęliśmy z karty, z galerii salonu i z serwisu MyHelper.</p>` +
          published +
          "<p>Nic więcej nie musisz robić.</p>"
      ),
    });
    if (!result.success) {
      logger.warn("[VisitPhotos] withdrawal confirmation e-mail not sent", { salonId, reason: result.error ?? "unknown" });
    }
    return result.success;
  } catch (error) {
    logger.error("[VisitPhotos] withdrawal confirmation e-mail failed", { salonId, ...toErrorIdentity(error) });
    return false;
  }
}
