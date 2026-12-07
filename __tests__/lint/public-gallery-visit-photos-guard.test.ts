/**
 * Strażnik galerii publicznej (migracja 0036): wpis galerii powiązany ze zdjęciem
 * wizyty (`gallery_photos.visit_photo_id`) nie trafia do odczytów bez sesji, dopóki zgoda na
 * galerię go nie odsłoni. Każde zapytanie `.from(galleryPhotos)` w trasach publicznych
 * musi mieć warunek `isNull(galleryPhotos.visitPhotoId)`.
 *
 * Nowa trasa publiczna czytająca galerię: dopisz ją do PUBLIC_GALLERY_ROUTES. Trasy panelu
 * (`/api/gallery`, albumy) są za sesją salonu i pokazują salonowi jego wpisy.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

const PUBLIC_GALLERY_ROUTES = [
  "src/app/api/salons/[id]/gallery/route.ts",
  "src/app/api/salons/[id]/route.ts",
  "src/app/api/salons/[id]/employees/[employeeId]/route.ts",
] as const;

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("galeria publiczna bez wpisów ze zdjęć wizyt (0036)", () => {
  it.each(PUBLIC_GALLERY_ROUTES)("%s: każde .from(galleryPhotos) z isNull(galleryPhotos.visitPhotoId)", (file) => {
    const text = readFileSync(join(ROOT, file), "utf8");
    const reads = count(text, ".from(galleryPhotos)");
    expect(reads, file).toBeGreaterThan(0);
    expect(count(text, "isNull(galleryPhotos.visitPhotoId)"), file).toBeGreaterThanOrEqual(reads);
  });

  it("galeria salonu: warunek w liście zdjęć i w obu listach filtrów (pracownicy, usługi)", () => {
    const text = readFileSync(join(ROOT, PUBLIC_GALLERY_ROUTES[0]), "utf8");
    expect(count(text, ".from(galleryPhotos)")).toBe(3);
    expect(count(text, "isNull(galleryPhotos.visitPhotoId)")).toBe(3);
  });
});
