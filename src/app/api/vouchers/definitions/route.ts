import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { voucherDefinitions } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  SERVICE_NOT_AVAILABLE_BODY,
  isActiveSalonService,
  requireVoucherOwner,
  selectDefinitions,
  toDefinitionDto,
} from "@/lib/server/voucher-definitions";
import { voucherDefinitionSchema } from "@/lib/vouchers/definition-schema";

/**
 * GET /api/vouchers/definitions — oferta bonów salonu (aktywne i wyłączone, najnowsze
 * pierwsze) z ceną brutto wpisaną przez salon oraz wyliczonym netto i VAT.
 * POST /api/vouchers/definitions — nowa definicja bonu (201).
 *
 * Tylko właściciel, salon z sesji, moduł „Bony podarunkowe” włączony
 * (`requireVoucherOwner`). Zapis przez forSalon (RLS salonu). Bez sprzedaży (część 1b).
 */
export async function GET() {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const rows = await forSalon(salonId).raw((tx) =>
      selectDefinitions(tx, salonId).orderBy(desc(voucherDefinitions.createdAt))
    );
    return NextResponse.json({ success: true, data: rows.map(toDefinitionDto) });
  } catch (error) {
    logger.error("[Voucher Definitions API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać bonów" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId, userId } = guard.ctx;

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherDefinitionSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;
    const serviceId = input.kind === "service" ? input.serviceId! : null;

    const created = await forSalon(salonId).raw(async (tx) => {
      if (serviceId && !(await isActiveSalonService(tx, salonId, serviceId))) return null;
      const [row] = await tx
        .insert(voucherDefinitions)
        .values({
          salonId,
          kind: input.kind,
          serviceId,
          name: input.name,
          grossAmountGr: input.grossAmountGr,
          vatRate: input.vatRate,
          validityMonths: input.validityMonths,
          isActive: input.isActive ?? true,
          createdBy: userId,
        })
        .returning({ id: voucherDefinitions.id });
      const [full] = await selectDefinitions(tx, salonId, eq(voucherDefinitions.id, row!.id));
      return full!;
    });
    if (created === null) return NextResponse.json(SERVICE_NOT_AVAILABLE_BODY, { status: 400 });

    return NextResponse.json({ success: true, data: toDefinitionDto(created) }, { status: 201 });
  } catch (error) {
    logger.error("[Voucher Definitions API] POST Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać bonu" },
      { status: 500 }
    );
  }
}