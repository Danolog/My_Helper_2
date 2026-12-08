// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONSENT_CONTENT_VERSION_PATTERN, PHOTO_CONSENT_PURPOSES } from "@/lib/consents/constants";
import {
  PHOTO_CONSENT_COMMON,
  PHOTO_CONSENT_VERSION,
  PhotoConsentSalonNameError,
  photoConsentScopeText,
  photoConsentText,
  photoProcessingInfo,
  SLOT_OFFERS_BOOKING_VERSION,
  SLOT_OFFERS_STAFF_VERSION,
  STAFF_CONSENT_VERSION,
  UNSUBSCRIBE_INVALID_TEXT,
  UNSUBSCRIBE_PAGE_VERSION,
  slotOffersBookingText,
  staffConsentText,
  unsubscribedText,
} from "@/lib/consents/texts";

describe("treści zgód", () => {
  it("numery wersji pasują do CHECK client_consents_content_version_format", () => {
    for (const v of [
      SLOT_OFFERS_BOOKING_VERSION,
      SLOT_OFFERS_STAFF_VERSION,
      UNSUBSCRIBE_PAGE_VERSION,
      ...Object.values(STAFF_CONSENT_VERSION),
    ]) {
      expect(v).toMatch(CONSENT_CONTENT_VERSION_PATTERN);
    }
  });

  it("numery wersji jak w dokumencie treści zgód", () => {
    expect(SLOT_OFFERS_BOOKING_VERSION).toBe("okienka.zgoda.v1");
    expect(STAFF_CONSENT_VERSION).toEqual({ okienka: "okienka.personel.v1" });
  });

  it("nazwa salonu wstawiona w każde miejsce, bez znacznika", () => {
    for (const text of [
      slotOffersBookingText("Salon Ania"),
      staffConsentText("okienka", "Salon Ania"),
      unsubscribedText("Salon Ania"),
    ]) {
      expect(text).toContain("Salon Ania");
      expect(text).not.toContain("{NAZWA_SALONU}");
    }
  });

  it("pusta nazwa salonu → słowo zastępcze, bez znacznika", () => {
    expect(slotOffersBookingText("  ")).not.toContain("{NAZWA_SALONU}");
  });

  it("tekst złego linku bez danych", () => {
    expect(UNSUBSCRIBE_INVALID_TEXT).not.toMatch(/salon/i);
  });
});

/**
 * Przypięcie pełnej treści zgody na zdjęcie do numeru wersji (warunek przeglądu treści, #780):
 * dowód zgody zapisuje numer, nie tekst, więc tekst o danym numerze nie może się zmienić.
 * Zmiana treści = nowy numer w PHOTO_CONSENT_VERSION, nowy wpis tutaj i w dokumencie treści zgód.
 * Skrót liczony z treści ze znacznikiem nazwy salonu.
 */
const PINNED_PHOTO_CONSENT_TEXT_SHA256: Readonly<Record<string, string>> = {
  "zdjecie_karta.link.v1": "2f44d4edf1081960e3ec03c849fbf16582447163bdbf7908d4ff336e150775ee",
  "zdjecie_social.link.v1": "2f97723f301130f11da37ae0ac6f66f8bf568d6c23b6aa0c0c7a42bdbf830c04",
  "zdjecie_galeria.link.v1": "a3869611495f90aa639cf8a455f644eac6afb87a28d4e0a4c1a588a66365c112",
};

describe("treści zgód na zdjęcie wizyty (A4b, poprawki T1–T6)", () => {
  it("pełna treść każdego zakresu przypięta do numeru wersji", () => {
    for (const purpose of PHOTO_CONSENT_PURPOSES) {
      const version = PHOTO_CONSENT_VERSION[purpose];
      expect(version).toMatch(CONSENT_CONTENT_VERSION_PATTERN);
      const hash = createHash("sha256").update(photoConsentText(purpose, "{NAZWA_SALONU}")).digest("hex");
      expect({ version, hash }).toEqual({ version, hash: PINNED_PHOTO_CONSENT_TEXT_SHA256[version] });
    }
  });

  it("T1–T3: jak wycofać, skutek wycofania, media społecznościowe", () => {
    expect(PHOTO_CONSENT_COMMON).toContain("Zgodę wycofam linkiem, który dostanę po decyzji, albo mówiąc o tym w salonie.");
    expect(PHOTO_CONSENT_COMMON).toContain("Wycofanie nie zmienia tego, co zostało zrobione wcześniej na podstawie zgody.");
    expect(PHOTO_CONSENT_COMMON).toContain(
      "Po wycofaniu zgody salon usunie też zdjęcie ze swoich profili w mediach społecznościowych. Nie usunie kopii, które ktoś inny zapisał albo udostępnił dalej."
    );
    expect(PHOTO_CONSENT_COMMON).not.toContain("na moją prośbę");
  });

  it("T4: karta przez 30 dni od dodania; social i galeria wymagają karty", () => {
    expect(photoConsentScopeText("zdjecie_karta", "Salon Ania")).toContain("przez 30 dni od dodania, potem zostanie usunięte automatycznie");
    expect(photoConsentScopeText("zdjecie_karta", "Salon Ania")).not.toContain("najdłużej");
    for (const purpose of ["zdjecie_social", "zdjecie_galeria"] as const) {
      expect(photoConsentScopeText(purpose, "Salon Ania")).toContain("(wymaga zgody na zachowanie zdjęcia w karcie)");
    }
  });

  it("T5: galeria opisana jako dostępna dla każdego w internecie", () => {
    const text = photoConsentScopeText("zdjecie_galeria", "Salon Ania");
    expect(text).toContain("w swojej galerii prac w MyHelper, którą może obejrzeć każdy w internecie");
    expect(text).not.toContain("publicznej");
  });

  it("T6: pusta nazwa salonu daje błąd, nie zgodę z tekstem bez nazwy", () => {
    for (const purpose of PHOTO_CONSENT_PURPOSES) {
      expect(() => photoConsentText(purpose, "  ")).toThrow(PhotoConsentSalonNameError);
    }
    expect(() => photoProcessingInfo("")).toThrow(PhotoConsentSalonNameError);
    expect(photoConsentText("zdjecie_karta", " Salon Ania ")).toContain("żeby Salon Ania przechowywał");
  });

  it("W3: informacja o przetwarzaniu — administrator salon, MyHelper na zlecenie, okresy, prawa", () => {
    const info = photoProcessingInfo("Salon Ania").join(" ");
    expect(info).toContain("Administratorem Twoich danych, w tym zdjęcia, jest Salon Ania.");
    expect(info).toContain("na zlecenie salonu");
    expect(info).toContain("30 dni od dodania");
    expect(info).toContain("3 lata");
    expect(info).toContain("Prezesa Urzędu Ochrony Danych Osobowych");
  });
});
