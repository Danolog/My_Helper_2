/**
 * Widoczność wpisów galerii powiązanych ze zdjęciem wizyty w publicznej galerii salonu
 * (autopilot A5). Wpis z `visit_photo_id` jest publiczny tylko wtedy, gdy jego zdjęcie ma aktywną
 * zgodę na galerię: wiersz rejestru ze skrótem bajtów równym skrótowi zdjęcia, decyzja
 * `udzielona`, potwierdzona i niewycofana, zdjęcie nie `wygasly`. Wycofanie zgody usuwa zdjęcie,
 * kopię i wpis; ten warunek chroni też chwilę między wycofaniem a sprzątnięciem.
 *
 * Osobny lekki moduł: czyta go trasa publiczna (bez sesji) w swojej transakcji `forSalon`.
 */
import { and, eq, inArray, isNotNull, isNull, ne, or, type SQL } from "drizzle-orm";
import { clientConsents, galleryPhotos, visitPhotos } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";

/** Id zdjęć wizyt salonu z aktywną zgodą na galerię (w transakcji wołającego). */
export async function galleryConsentedVisitPhotoIds(tx: DbTx, salonId: string): Promise<string[]> {
  const rows = await tx
    .select({ photoId: visitPhotos.id })
    .from(clientConsents)
    .innerJoin(
      visitPhotos,
      and(
        eq(visitPhotos.id, clientConsents.visitPhotoId),
        eq(visitPhotos.contentHash, clientConsents.photoHash),
        eq(visitPhotos.salonId, salonId)
      )
    )
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        eq(clientConsents.purpose, "zdjecie_galeria"),
        eq(clientConsents.decision, "udzielona"),
        isNotNull(clientConsents.confirmedAt),
        isNull(clientConsents.withdrawnAt),
        ne(visitPhotos.status, "wygasly")
      )
    );
  return [...new Set(rows.map((row) => row.photoId))];
}

/**
 * Warunek WHERE publicznej galerii: wpis bez powiązania ze zdjęciem wizyty albo wpis zdjęcia
 * z aktywną zgodą na galerię (`consentedPhotoIds` z `galleryConsentedVisitPhotoIds`).
 */
export function publicGalleryVisibility(consentedPhotoIds: string[]): SQL {
  const unlinked = isNull(galleryPhotos.visitPhotoId);
  if (consentedPhotoIds.length === 0) return unlinked;
  return or(unlinked, inArray(galleryPhotos.visitPhotoId, consentedPhotoIds)) as SQL;
}
