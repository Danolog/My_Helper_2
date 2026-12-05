import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { CLIENT_CONSENT_PURPOSES } from "@/lib/consents/constants";
import { consentPanelError, consentsBody, openConsentPanel } from "@/lib/consents/panel";
import { withdrawConsentsInTx } from "@/lib/consents/registry";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { forSalon } from "@/lib/server/repository";

/**
 * POST /api/clients/[id]/consent-registry/withdraw — personel wycofuje zgodę
 * klienta na dany cel (wszystkie kanały), np. gdy klient prosi o to w salonie.
 * Konto wycofującego z sesji, czas z bazy. Wycofanej zgody nie zmienia.
 *
 * Bez bramki trybu tylko do odczytu: wycofanie zgody to prawo klienta i ma
 * działać zawsze (wyjątek w __tests__/lint/salon-write-access-guard.test.ts).
 */

const withdrawSchema = z
  .object({
    purpose: z.enum(CLIENT_CONSENT_PURPOSES, { message: "Nieznany cel zgody" }),
  })
  .strict();

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const opened = await openConsentPanel(id);
    if (opened instanceof NextResponse) return opened;
    const { ctx, card } = opened;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return consentPanelError(400, "Nieprawidłowe body żądania");
    }
    const parsed = parseBody(withdrawSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const { purpose } = parsed.data;

    const withdrawn = await forSalon(ctx.salonId).raw((tx) =>
      withdrawConsentsInTx(tx, ctx.salonId, {
        clientId: card.id,
        purpose,
        source: "personel",
        withdrawnBy: ctx.userId,
      })
    );
    logger.info("[Consent Registry] staff withdraw", { salonId: ctx.salonId, purpose, withdrawn });

    return NextResponse.json({ success: true, withdrawn, data: await consentsBody(ctx.salonId, card.id) });
  } catch (error) {
    logger.error("[Consent Registry] withdraw error", { ...toErrorIdentity(error) });
    return consentPanelError(500, "Błąd podczas wycofania zgody");
  }
}
