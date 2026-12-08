/**
 * Strażnik galerii publicznej (migracja 0036, autopilot A5): wpis galerii powiązany ze zdjęciem
 * wizyty (`gallery_photos.visit_photo_id`) nie trafia do odczytów bez sesji, dopóki aktywna zgoda
 * na galerię go nie odsłoni.
 *
 * - profil salonu i profil pracownika: każde zapytanie `.from(galleryPhotos)` ma warunek
 *   `isNull(galleryPhotos.visitPhotoId)` (wpisy ze zdjęć wizyt nie są tam pokazywane wcale);
 * - galeria salonu: każde zapytanie `.from(galleryPhotos)` ma warunek `visible` z
 *   `publicGalleryVisibility` (`lib/visit-photos/gallery-visibility.ts`), który przepuszcza
 *   wpis ze zdjęcia wizyty tylko przy aktywnej zgodzie na galerię.
 *
 * Nowa trasa publiczna czytająca galerię: dopisz ją do PUBLIC_GALLERY_ROUTES. Trasy panelu
 * (`/api/gallery`, albumy) są za sesją salonu i pokazują salonowi jego wpisy.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

const GALLERY_ROUTE = "src/app/api/salons/[id]/gallery/route.ts";
const VISIBILITY_MODULE = "src/lib/visit-photos/gallery-visibility.ts";

const PUBLIC_GALLERY_ROUTES = [
  "src/app/api/salons/[id]/route.ts",
  "src/app/api/salons/[id]/employees/[employeeId]/route.ts",
] as const;

const count = (text: string, needle: string) => text.split(needle).length - 1;
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("galeria publiczna bez wpisów ze zdjęć wizyt bez zgody (0036, A5)", () => {
  it.each(PUBLIC_GALLERY_ROUTES)("%s: każde .from(galleryPhotos) z isNull(galleryPhotos.visitPhotoId)", (file) => {
    const text = read(file);
    const reads = count(text, ".from(galleryPhotos)");
    expect(reads, file).toBeGreaterThan(0);
    expect(count(text, "isNull(galleryPhotos.visitPhotoId)"), file).toBeGreaterThanOrEqual(reads);
  });

  it("galeria salonu: warunek widoczności w liście zdjęć i w obu listach filtrów (pracownicy, usługi)", () => {
    const text = read(GALLERY_ROUTE);
    expect(count(text, ".from(galleryPhotos)")).toBe(3);
    expect(count(text, "publicGalleryVisibility(await galleryConsentedVisitPhotoIds(tx, salonId))")).toBe(1);
    expect(count(text, "...conditions, visible)")).toBe(1);
    expect(count(text, "eq(galleryPhotos.salonId, salonId), visible,")).toBe(2);
  });

  it("warunek widoczności: wpis bez powiązania albo zdjęcie z aktywną zgodą na galerię (ten sam skrót)", () => {
    const text = read(VISIBILITY_MODULE);
    for (const needle of [
      "isNull(galleryPhotos.visitPhotoId)",
      "eq(visitPhotos.contentHash, clientConsents.photoHash)",
      'eq(clientConsents.purpose, "zdjecie_galeria")',
      'eq(clientConsents.decision, "udzielona")',
      "isNotNull(clientConsents.confirmedAt)",
      "isNull(clientConsents.withdrawnAt)",
      "eq(clientConsents.salonId, salonId)",
      "eq(visitPhotos.salonId, salonId)",
      'ne(visitPhotos.status, "wygasly")',
    ]) {
      expect(text, needle).toContain(needle);
    }
  });
});
