import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { isValidUuid, parseBody } from "@/lib/api-validation";
import { isForeignAppointment } from "@/lib/appointment-access";
import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { appointments } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { isVisitLinkEnabled, issueVisitTokenInTx, revokeVisitTokensManuallyInTx } from "@/lib/visit-link";
import { logVisitLinkEvent } from "@/lib/visit-link-view";

/**
 * Linki „Twoja wizyta” wizyty — sposób A (panel salonu przy SMS-ie) i ręczne
 * unieważnienie.
 *
 * POST — wydaje jeden token na jedną kartę SMS. Woła go wyłącznie przycisk
 * „Dodaj link do wizyty” w karcie SMS z telefonu salonu (wyraźna akcja
 * personelu; samo otwarcie karty niczego nie wydaje), gdy serwer zgłasza
 * włączoną flagę. Odpowiedź `{ visitLink }`: pełny adres
 * `/w/<token>` albo null (flaga wyłączona, wizyta w stanie końcowym, adres
 * aplikacji nie nadaje się do SMS-a) — wtedy SMS idzie z linkiem do strony
 * salonu. Token istnieje jawnie tylko w tej odpowiedzi.
 *   401 bez sesji; 403 personel innego salonu (`salonId` w treści ≠ salon
 *   sesji); salon w trybie tylko do odczytu → 200 z `visitLink: null`, bez
 *   tokenu (jedyny SMS w tym trybie to odwołanie z linkiem do salonu); 404 wizyta spoza salonu
 *   sesji albo cudza dla pracownika z ograniczonym dostępem; 429 ponad 60
 *   wydań na minutę na salon.
 *
 * DELETE — „Unieważnij linki do tej wizyty” (przycisk w szczegółach wizyty,
 * niezależnie od trybu SMS): unieważnia wszystkie aktywne tokeny wizyty. Działa zawsze: także w trybie tylko do odczytu (wpis
 * w EXCEPTIONS strażnika) i przy wyłączonej fladze.
 *
 * Salon WYŁĄCZNIE z sesji (requireSalonStaff), zapisy przez forSalon(salonId)
 * z jawnym eq(salonId).
 */
const issueRateLimit = createRateLimit({ interval: 60_000, limit: 60, prefix: "visit-issue" });

const issueBodySchema = z
  .object({ salonId: z.string().uuid().optional() })
  .optional()
  .nullable();

const NOT_FOUND = { success: false, error: "Nie znaleziono wizyty" } as const;

type Params = { params: Promise<{ id: string }> };

async function readOptionalJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await request.text();
  if (!text.trim()) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy ID" }, { status: 400 });
    }
    const raw = await readOptionalJson(request);
    const parsed = raw.ok ? parseBody(issueBodySchema, raw.value) : null;
    if (!parsed || !parsed.ok) {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowe dane żądania", code: "VALIDATION_FAILED" },
        { status: 400 }
      );
    }

    const guard = await requireSalonStaff({ requestedSalonId: parsed.data?.salonId ?? null });
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    // Wyłączona flaga: zero tokenów, SMS jak dziś.
    if (!isVisitLinkEnabled()) {
      return NextResponse.json({ success: true, data: { visitLink: null } });
    }

    // Tryb tylko do odczytu: bez tokenu (jedyny SMS w tym trybie to odwołanie
    // z linkiem do salonu). 200 z `visitLink: null`, nie 403 — karta SMS
    // pokazuje wtedy, że link jest niedostępny, i zostaje przy linku salonu.
    const readOnly = await requireWritableSalon(salonId, "staff");
    if (readOnly) return NextResponse.json({ success: true, data: { visitLink: null } });

    const limit = await issueRateLimit.checkAsync(salonId);
    if (!limit.success) {
      logVisitLinkEvent("rate_limited", { salonId });
      return NextResponse.json(
        { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie za chwilę." },
        { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))) } }
      );
    }

    const outcome = await forSalon(salonId).raw(async (tx) => {
      const [appointment] = await tx
        .select({ employeeId: appointments.employeeId })
        .from(appointments)
        .where(and(eq(appointments.id, id), eq(appointments.salonId, salonId)))
        .limit(1);
      if (!appointment || isForeignAppointment(guard.ctx, appointment.employeeId)) {
        return { kind: "not_found" as const };
      }
      const issued = await issueVisitTokenInTx(tx, { salonId, appointmentId: id, source: "panel" });
      return { kind: "ok" as const, issued };
    });

    if (outcome.kind === "not_found") return NextResponse.json(NOT_FOUND, { status: 404 });
    if (outcome.issued) {
      logVisitLinkEvent("issued_panel", { appointmentId: id, salonId, tokenId: outcome.issued.tokenId });
    }
    return NextResponse.json({ success: true, data: { visitLink: outcome.issued?.url ?? null } });
  } catch (error) {
    logger.error("[VisitLink] Issue failed", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się przygotować linku" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy ID" }, { status: 400 });
    }
    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const outcome = await forSalon(salonId).raw(async (tx) => {
      const [appointment] = await tx
        .select({ employeeId: appointments.employeeId })
        .from(appointments)
        .where(and(eq(appointments.id, id), eq(appointments.salonId, salonId)))
        .limit(1);
      if (!appointment || isForeignAppointment(guard.ctx, appointment.employeeId)) {
        return { kind: "not_found" as const };
      }
      const revoked = await revokeVisitTokensManuallyInTx(tx, salonId, id);
      return { kind: "ok" as const, revoked };
    });

    if (outcome.kind === "not_found") return NextResponse.json(NOT_FOUND, { status: 404 });
    logVisitLinkEvent("revoked", { appointmentId: id, salonId, reason: "manual", count: outcome.revoked });
    return NextResponse.json({ success: true, data: { revoked: outcome.revoked } });
  } catch (error) {
    logger.error("[VisitLink] Revoke failed", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się unieważnić linków" }, { status: 500 });
  }
}
