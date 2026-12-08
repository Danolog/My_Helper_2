import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { getSalonContext } from "@/lib/salon-context";
import { salons } from "@/lib/schema";
// Salon wyznacza sesja (getSalonContext), a odczyt idzie bramą salonu: kontekst RLS
// tenant_self ustawiony na ten salon i jawne eq(salons.id) w zapytaniu.
import { forSalon } from "@/lib/server/repository";

/**
 * GET /api/salons/mine
 *
 * Returns the salon of the currently authenticated user: the salon they
 * OWN, or (Faza 3 — role) the salon they WORK IN as an active linked
 * employee/receptionist (getSalonContext). UI (useSalonId) relies on this
 * for every dashboard page, so staff must resolve their salon here too.
 *
 * Response shape:
 *   { success: true, salon: { id, name, ... } }    -- salon found
 *   { success: true, salon: null }                  -- no salon for this user
 *   { success: false, error: "..." }                -- auth or server error
 */
export async function GET() {
  const authResult = await requireAuth();
  if (isAuthError(authResult)) return authResult;

  try {
    const ctx = await getSalonContext();
    const [salon] = ctx
      ? await forSalon(ctx.salonId).raw((tx) =>
          tx
            .select({
              id: salons.id,
              name: salons.name,
              phone: salons.phone,
              email: salons.email,
              address: salons.address,
              // Miasto i dzielnica (Ustawienia → Dane salonu); publiczne jak adres.
              city: salons.city,
              district: salons.district,
              industryType: salons.industryType,
              // Krótki adres `/s/<slug>` — publiczny (ten sam co w linku salonu).
              slug: salons.slug,
              // Data założenia: kafelek „Przeprowadzka” na „Dziś” (14 dni od założenia).
              createdAt: salons.createdAt,
              // NIP salonu (`settingsJson.nip`, dane sprzedawcy bonów): do edycji w Dane salonu.
              nip: sql<string | null>`${salons.settingsJson}->>'nip'`,
              // Pełna nazwa firmy (`settingsJson.sellerLegalName`): do edycji w Dane salonu.
              sellerLegalName: sql<string | null>`${salons.settingsJson}->>'sellerLegalName'`,
            })
            .from(salons)
            .where(eq(salons.id, ctx.salonId))
            .limit(1)
        )
      : [];

    // NIP i pełną nazwę firmy edytuje tylko właścicielka (Ustawienia → Dane salonu); personel
    // dostaje kształt bez nich.
    const { nip, sellerLegalName, ...publicFields } = salon ?? { nip: null, sellerLegalName: null };
    return NextResponse.json({
      success: true,
      salon: salon ? (ctx?.role === "owner" ? { ...publicFields, nip, sellerLegalName } : publicFields) : null,
    });
  } catch (error) {
    logger.error("[Salons Mine API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać salonu" },
      { status: 500 },
    );
  }
}