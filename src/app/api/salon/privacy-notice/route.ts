import { NextResponse } from "next/server";
import { isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import {
  hostedSalonNoticeState,
  ownSalonNoticeUrl,
  readSalonNoticeRow,
  type HostedSalonNoticeState,
} from "@/lib/server/salon-privacy-notice";

/**
 * GET /api/salon/privacy-notice — informacja salonu o przetwarzaniu danych (klauzula RODO
 * salonu) do panelu (Ustawienia → Dane salonu):
 * - `privacyNoticeUrl`: własny adres salonu (`settingsJson.privacyNoticeUrl`) do edycji;
 *   zapis przez PUT /api/salons/[id]. Adres, który nie przechodzi reguły https (albo prowadzi
 *   do naszej strony `/salons/<id>/klauzula`), wraca jako null — tak samo widzi go rezerwacja.
 *   Nigdy adres hostowany: formularz zapisałby go jako własny i wycofanie przestałoby go zdejmować.
 * - `hosted`: stan informacji przygotowanej przez MyHelper (`hostedSalonNoticeState`: akceptacja
 *   tylko przez `readHostedNoticeAcceptance`, `publishable` z `buildSalonNotice`, braki, podgląd)
 *   oraz `lock`: `demo` (salon demonstracyjny) albo `read_only` (bez pełnego dostępu) — wtedy
 *   panel nie pokazuje przycisków akceptacji ani wycofania, a strona informacji odpowiada 404.
 *
 * Tylko właściciel salonu z sesji — recepcja i pracownik 403; salonu nie bierzemy z żądania
 * (requireSalonStaff: 401 bez sesji, 404 konto bez salonu). Wiersz salonu przez forSalon
 * (`readSalonNoticeRow`), 404 gdy go nie ma.
 */

/** Tylko właściciel — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

export type HostedSalonNoticeLock = "demo" | "read_only" | null;
export type HostedSalonNoticePanel = HostedSalonNoticeState & { lock: HostedSalonNoticeLock };

export async function GET() {
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const row = await readSalonNoticeRow(salonId);
    if (!row) {
      return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
    }

    let lock: HostedSalonNoticeLock = null;
    if (isDemoSalon(salonId)) lock = "demo";
    else if ((await readSalonWriteAccess(salonId)).mode !== "full") lock = "read_only";

    const hosted: HostedSalonNoticePanel = { ...hostedSalonNoticeState(salonId, row), lock };
    return NextResponse.json({
      success: true,
      data: { privacyNoticeUrl: ownSalonNoticeUrl(row.settingsJson), hosted },
    });
  } catch (error) {
    logger.error("[Salon Privacy Notice API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać adresu informacji o danych" },
      { status: 500 }
    );
  }
}
