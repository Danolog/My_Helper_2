// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CONSENT_CONTENT_VERSION_PATTERN } from "@/lib/consents/constants";
import {
  PHOTO_GALLERY_STAFF_VERSION,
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
      PHOTO_GALLERY_STAFF_VERSION,
      UNSUBSCRIBE_PAGE_VERSION,
      ...Object.values(STAFF_CONSENT_VERSION),
    ]) {
      expect(v).toMatch(CONSENT_CONTENT_VERSION_PATTERN);
    }
  });

  it("numery wersji jak w dokumencie treści zgód", () => {
    expect(SLOT_OFFERS_BOOKING_VERSION).toBe("okienka.zgoda.v1");
    expect(STAFF_CONSENT_VERSION).toEqual({ okienka: "okienka.personel.v1", publikacja_zdjecia: "zdjecie.galeria.v1" });
  });

  it("nazwa salonu wstawiona w każde miejsce, bez znacznika", () => {
    for (const text of [
      slotOffersBookingText("Salon Ania"),
      staffConsentText("okienka", "Salon Ania"),
      staffConsentText("publikacja_zdjecia", "Salon Ania"),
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
