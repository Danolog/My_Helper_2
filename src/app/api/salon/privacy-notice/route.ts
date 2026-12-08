import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { readSalonOwnPrivacyNoticeUrl } from "@/lib/server/salon-privacy-notice";

/**
 * GET /api/salon/privacy-notice — adres informacji salonu o przetwarzaniu
 * danych (klauzula RODO salonu, `settingsJson.privacyNoticeUrl`) do edycji
 * w panelu (Ustawienia → Dane salonu). Zapis idzie przez PUT /api/salons/[id].
 *
 * Tylko właściciel salonu z sesji — recepcja i pracownik 403; salonu nie
 * bierzemy z żądania (requireSalonStaff: 401 bez sesji, 404 konto bez
 * salonu). Odczyt przez forSalon (readSalonOwnPrivacyNoticeUrl); adres, który nie
 * przechodzi reguły https, wraca jako null — tak samo widzi go strona rezerwacji.
 * Tylko własny adres salonu, nigdy hostowany (`/salons/<id>/klauzula`): formularz
 * zapisałby go jako własny i wycofanie akceptacji przestałoby go zdejmować.
 */

/** Tylko właściciel — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

export async function GET() {
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;

    const privacyNoticeUrl = await readSalonOwnPrivacyNoticeUrl(guard.ctx.salonId);
    return NextResponse.json({ success: true, data: { privacyNoticeUrl } });
  } catch (error) {
    logger.error("[Salon Privacy Notice API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać adresu informacji o danych" },
      { status: 500 }
    );
  }
}
