/**
 * Powiadomienie salonu o wycofaniu zgody na zdjęcie wizyty (autopilot A6).
 *
 * - wpis w panelu: wiersz `notifications` typu `system` z kartą klientki, zapisany przez
 *   `withdrawPhotoConsent` w tej samej transakcji co wycofanie (bez wpisu nie ma wycofania,
 *   więc salon zawsze się dowie). Zdjęcia już nie ma, dlatego wpis sam niesie zadanie „usuń post”,
 *   gdy salon oznaczył zdjęcie jako opublikowane — MyHelper nie łączy się z Instagramem ani
 *   Facebookiem, post usuwa salon ręcznie;
 * - push do właściciela salonu po zatwierdzeniu transakcji (najlepsza próba, jak przy odwołaniu
 *   wizyty linkiem). E-mail do salonu nie istnieje w aplikacji, więc go tu nie ma.
 *
 * Treść bez danych klientki (imię i nazwisko pokazuje panel z karty) i bez usługi.
 * Log: tylko id salonu.
 */
import { eq } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { sendPushNotification } from "@/lib/push";
import { toErrorIdentity } from "@/lib/safe-error";
import { formatSalonDate } from "@/lib/salon-clock";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/** Kto wycofał zgodę (jak `PhotoWithdrawalSource` w `./consents.ts`). */
export type PhotoWithdrawalNoticeSource = "link_zdjecia" | "personel";

export type PhotoWithdrawalNoticeInput = {
  source: PhotoWithdrawalNoticeSource;
  /** Kiedy zrobiono zdjęcie; null = wiersza zdjęcia już nie było (powtórne wycofanie). */
  takenAt: Date | null;
  /** Kiedy salon oznaczył zdjęcie jako opublikowane; null = nie oznaczył. */
  sharedAt: Date | null;
};

/** Adres listy powiadomień w panelu (cel kliknięcia w push). */
export const PHOTO_WITHDRAWAL_NOTICE_URL = "/dashboard/notifications";

const DATE_FORMAT = { day: "numeric", month: "long", year: "numeric" } as const;

/** Treść wpisu w panelu salonu (czysta funkcja). */
export function photoWithdrawalNoticeText(input: PhotoWithdrawalNoticeInput): string {
  const photo = input.takenAt
    ? `Zgoda na zdjęcie z wizyty z ${formatSalonDate(input.takenAt, DATE_FORMAT)}`
    : "Zgoda na zdjęcie z wizyty";
  const how = input.source === "link_zdjecia" ? "została wycofana linkiem z e-maila" : "została wycofana w panelu salonu";
  const removed = "Zdjęcie usunęliśmy z karty i z galerii salonu.";
  const task = input.sharedAt
    ? ` Do zrobienia: zdjęcie było oznaczone jako opublikowane ${formatSalonDate(input.sharedAt, DATE_FORMAT)}. Usuń post z Instagrama i Facebooka — MyHelper nie zrobi tego za salon.`
    : "";
  return `${photo} ${how}. ${removed}${task}`;
}

/**
 * Push do właściciela salonu po wycofaniu zgody linkiem. Nigdy nie rzuca: wpis w panelu już jest,
 * a push to tylko przypomnienie (moduł push może być wyłączony albo salon bez subskrypcji).
 */
export async function pushPhotoWithdrawalToOwner(input: {
  salonId: string;
  photoId: string;
  wasPublished: boolean;
}): Promise<void> {
  const { salonId, photoId, wasPublished } = input;
  try {
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx.select({ ownerId: salons.ownerId }).from(salons).where(eq(salons.id, salonId)).limit(1)
    );
    if (!salon?.ownerId) return;
    await sendPushNotification(salon.ownerId, {
      title: "Wycofana zgoda na zdjęcie",
      body: wasPublished
        ? "Zdjęcie zostało usunięte. Usuń też post z Instagrama i Facebooka."
        : "Zdjęcie zostało usunięte z karty i galerii salonu.",
      tag: `visit-photo-withdrawn-${photoId}`,
      data: { url: PHOTO_WITHDRAWAL_NOTICE_URL },
      salonId,
    });
  } catch (error) {
    logger.warn("[VisitPhotos] withdrawal push failed", { salonId, ...toErrorIdentity(error) });
  }
}
