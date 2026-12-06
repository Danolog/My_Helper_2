import { eq, sql } from "drizzle-orm";
import { parseSalonPrivacyNoticeUrl, SALON_PRIVACY_NOTICE_KEY } from "@/lib/consents/salon-notice";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * Adres informacji salonu o przetwarzaniu danych (`settingsJson.privacyNoticeUrl`,
 * `src/lib/consents/salon-notice.ts`) albo `null` (brak salonu, brak adresu,
 * adres nie-https). Tylko serwer.
 *
 * Czyta wyłącznie poddrzewo `settingsJson -> SALON_PRIVACY_NOTICE_KEY` przez
 * warstwę forSalon (salons: tabela nadrzędna — filtr jawny po id = salonId).
 * Klucz idzie jako parametr zapytania. Bez pamięci podręcznej. Błąd bazy
 * wychodzi wyjątkiem.
 */
export async function readSalonPrivacyNoticeUrl(salonId: string): Promise<string | null> {
  const [salon] = await forSalon(salonId).raw((tx) =>
    tx
      .select({ url: sql<unknown>`${salons.settingsJson} ->> ${SALON_PRIVACY_NOTICE_KEY}::text` })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1)
  );
  return salon ? parseSalonPrivacyNoticeUrl(salon.url) : null;
}
