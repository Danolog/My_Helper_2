/**
 * Zmiana adresu e-mail na karcie klientki a zdjęcia wizyt czekające na decyzję (SEC-A4b-1).
 *
 * Link decyzji jest powiązany z adresem karty (`./recipient-binding.ts`), więc zmiana adresu
 * unieważnia go bez żadnego zapisu. Zmiana adresu może jednak być próbą przejęcia decyzji
 * (personel wpisuje własny adres i wysyła link do siebie). Dlatego, gdy karta ma zdjęcie bez
 * decyzji (z linkiem albo jeszcze bez), POPRZEDNI adres dostaje krótką informację o zmianie:
 * bez zdjęcia, bez tokenu i bez nowego adresu.
 *
 * Dwa kroki trasy `PUT /api/clients/[id]`:
 * 1. `previousEmailToNotifyInTx` w transakcji zapisu, PRZED UPDATE: blokuje wiersz karty
 *    (`FOR UPDATE`), porównuje adresy po normalizacji zgód i zwraca poprzedni adres, gdy trzeba
 *    powiadomić;
 * 2. `notifyPreviousEmailOfPhotoCardChange` po zatwierdzeniu: wysyłka bez gwarancji, nigdy nie
 *    rzuca (zapis karty już się udał). Log: id salonu i skrót HMAC adresu, nigdy adres.
 *
 * Wiadomość (decyzja Ryana, recenzja #792): wyłącznie informacyjna, bez treści zachęcających do
 * usług; bezosobowa i warunkowa (trafia też do osób, którym link nigdy nie poszedł, i do klientów
 * obu płci). Przechodzi przez wspólny limit wiadomości na odbiorcę (`allowEmailToRecipient`):
 * wielokrotne przełączanie adresu nie zaleje skrzynki; ponad limit — bez wysyłki, wpis w logu.
 * Nieudana wysyłka trafia, jak każda inna, do historii powiadomień ze statusem błędu
 * (`sendEmail` → `notifications`). Od 0040 to nie jest jedyne zabezpieczenie: zmiana adresu po
 * zdjęciu blokuje wydanie linku (`issuePhotoConsentLink`, `CARD_EMAIL_CHANGED`).
 *
 * Działa niezależnie od flagi `VISIT_PHOTOS_ENABLED`: zdjęcie czekające na decyzję może zostać
 * po wyłączeniu flagi, a link ożyje po jej włączeniu.
 */
import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import { normalizeConsentContact } from "@/lib/consents/contact";
import { renderEmailLayout, sendEmail } from "@/lib/email";
import { allowEmailToRecipient } from "@/lib/email-recipient-limit";
import { escapeHtml } from "@/lib/escape-html";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { clientConsents, clients, salons, visitPhotos } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { photoRecipientHash } from "./recipient-binding";

/** Czy karta ma zdjęcie bez niewycofanej decyzji (czeka na link albo na decyzję z linku). */
async function hasPhotoAwaitingDecision(tx: DbTx, salonId: string, clientId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: visitPhotos.id })
    .from(visitPhotos)
    .where(
      and(
        eq(visitPhotos.salonId, salonId),
        eq(visitPhotos.clientId, clientId),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(clientConsents)
            .where(
              and(
                eq(clientConsents.salonId, salonId),
                eq(clientConsents.visitPhotoId, visitPhotos.id),
                isNull(clientConsents.withdrawnAt)
              )
            )
        )
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Krok 1 (w transakcji zapisu karty, przed UPDATE). Zwraca poprzedni adres (znormalizowany)
 * do powiadomienia albo null: adres bez zmiany po normalizacji, karta nie miała poprawnego
 * adresu, brak karty albo brak zdjęcia czekającego na decyzję.
 */
export async function previousEmailToNotifyInTx(
  tx: DbTx,
  salonId: string,
  clientId: string,
  nextRawEmail: string | null
): Promise<string | null> {
  const [card] = await tx
    .select({ email: clients.email })
    .from(clients)
    .where(and(eq(clients.salonId, salonId), eq(clients.id, clientId)))
    .limit(1)
    .for("update");
  const previous = normalizeConsentContact("email", card?.email);
  if (!previous || previous === normalizeConsentContact("email", nextRawEmail)) return null;
  return (await hasPhotoAwaitingDecision(tx, salonId, clientId)) ? previous : null;
}

/** Krok 2 (po zatwierdzeniu zapisu karty). Nigdy nie rzuca; false = nie wysłano. */
export async function notifyPreviousEmailOfPhotoCardChange(input: {
  salonId: string;
  clientId: string;
  previousEmail: string;
}): Promise<boolean> {
  const { salonId, clientId, previousEmail } = input;
  const recipientHash = photoRecipientHash(previousEmail);
  try {
    // Licznik współdzielony (Upstash); przy jego awarii licznik w pamięci instancji (fail-soft, limit razy liczba
    // instancji). Wyjątek przy liczeniu = bez wysyłki.
    const allowed = await allowEmailToRecipient(previousEmail).catch(() => false);
    if (!allowed) {
      logger.warn("[VisitPhotos] card email change notice skipped: recipient limit", { salonId, recipientHash });
      return false;
    }
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1)
    );
    const salonName = salon?.name.trim() || "Salon";
    const result = await sendEmail({
      to: previousEmail,
      salonId,
      clientId,
      subject: `${salonName}: zmiana adresu e-mail na Twojej karcie`,
      html: renderEmailLayout(
        "Zmiana adresu e-mail",
        `<p>W ${escapeHtml(salonName)} zmieniono adres e-mail zapisany na Twojej karcie klienta. Jeśli otrzymano wcześniej link do decyzji o zdjęciu z wizyty, przestał on działać.</p>` +
          "<p>Jeśli ta zmiana nie była z Tobą uzgodniona, skontaktuj się z salonem. Bez Twojej zgody zdjęcie nie jest publikowane, widzi je tylko personel salonu, a po 30 dniach zostaje usunięte automatycznie.</p>"
      ),
    });
    logger.info("[VisitPhotos] card email changed with photo awaiting decision", {
      salonId,
      recipientHash,
      notified: result.success,
    });
    return result.success;
  } catch (error) {
    logger.error("[VisitPhotos] card email change notice failed", { salonId, recipientHash, ...toErrorIdentity(error) });
    return false;
  }
}
