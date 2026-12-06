import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { onboardingEventRow, onboardingEventSchema } from "@/lib/onboarding/events";
import { apiRateLimit, getClientIp } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { recordOnboardingEvent } from "@/lib/server/onboarding-signup";

/**
 * POST /api/onboarding/events — zdarzenie pomiaru kreatora zakładania salonu
 * (spec kreatora 1.1, 7.3).
 *
 * - Tylko właściciel salonu (`requireSalonStaff({ roles: [] })`): bez sesji
 *   401, konto bez salonu 404, inna rola 403.
 * - Salon wyłącznie z sesji. Schemat ścisły: `salonId` (i każdy inny klucz
 *   spoza listy) w treści → 400. Nazwa z zamkniętej listy, `props` z zamkniętą
 *   listą kluczy dla nazwy (`@/lib/onboarding/events`); `salon_created`
 *   i `first_online_booking` zapisuje tylko serwer → 400.
 * - Salon tylko do odczytu: 403 `SALON_READ_ONLY` (`requireWritableSalon`).
 * - Salon demonstracyjny: 204 bez zapisu.
 * - Odpowiedź 204 bez treści; limit `apiRateLimit` (429 z `Retry-After`).
 * - Bez danych osobowych w zapisie i w logu.
 */
export async function POST(request: Request) {
  const rateLimitResult = apiRateLimit.check(getClientIp(request));
  if (!rateLimitResult.success) {
    return NextResponse.json(
      { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } }
    );
  }

  try {
    const access = await requireSalonStaff({ roles: [] });
    if (access.error) return access.error;
    const { salonId } = access.ctx;
    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Validation failed", details: { _root: "Nieprawidłowy JSON" } },
        { status: 400 }
      );
    }
    const parsed = parseBody(onboardingEventSchema, raw);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });

    await recordOnboardingEvent(salonId, onboardingEventRow(parsed.data));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    logger.error("[Onboarding events] POST failed", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Failed to record event" }, { status: 500 });
  }
}
