import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { isValidUuid, parseBody } from "@/lib/api-validation";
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
import { voucherDefinitionActiveSchema, voucherDefinitionSchema } from "@/lib/vouchers/definition-schema";

/**
 * PUT /api/vouchers/definitions/[id] — edycja definicji bonu (pełna definicja).
 * PATCH /api/vouchers/definitions/[id] — włączenie albo wyłączenie (`{ isActive }`).
 *
 * Definicji się nie usuwa (rola aplikacji nie ma DELETE): wyłączenie zostawia ją w historii,
 * a sprzedane bony mają własną kopię nazwy, kwot i stawki. Tylko właściciel, salon z sesji,
 * moduł włączony. Definicja innego salonu = 404 (RLS i jawny filtr po salonie).
 */

type Params = { params: Promise<{ id: string }> };

const INVALID_ID_BODY = { success: false, error: "Niepoprawny identyfikator bonu" } as const;
const NOT_FOUND_BODY = { success: false, error: "Nie znaleziono bonu" } as const;

export async function PUT(request: Request, { params }: Params) {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const { id } = await params;
    if (!isValidUuid(id)) return NextResponse.json(INVALID_ID_BODY, { status: 400 });

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherDefinitionSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;
    const serviceId = input.kind === "service" ? input.serviceId! : null;

    const result = await forSalon(salonId).raw(async (tx) => {
      if (serviceId && !(await isActiveSalonService(tx, salonId, serviceId))) return "service" as const;
      const [row] = await tx
        .update(voucherDefinitions)
        .set({
          kind: input.kind,
          serviceId,
          name: input.name,
          grossAmountGr: input.grossAmountGr,
          vatRate: input.vatRate,
          validityMonths: input.validityMonths,
          ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        })
        .where(and(eq(voucherDefinitions.id, id), eq(voucherDefinitions.salonId, salonId)))
        .returning({ id: voucherDefinitions.id });
      if (!row) return null;
      const [full] = await selectDefinitions(tx, salonId, eq(voucherDefinitions.id, row.id));
      return full!;
    });
    if (result === "service") return NextResponse.json(SERVICE_NOT_AVAILABLE_BODY, { status: 400 });
    if (result === null) return NextResponse.json(NOT_FOUND_BODY, { status: 404 });

    return NextResponse.json({ success: true, data: toDefinitionDto(result) });
  } catch (error) {
    logger.error("[Voucher Definitions API] PUT Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać bonu" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const guard = await requireVoucherOwner();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const { id } = await params;
    if (!isValidUuid(id)) return NextResponse.json(INVALID_ID_BODY, { status: 400 });

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherDefinitionActiveSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });

    const result = await forSalon(salonId).raw(async (tx) => {
      const [row] = await tx
        .update(voucherDefinitions)
        .set({ isActive: parsed.data.isActive })
        .where(and(eq(voucherDefinitions.id, id), eq(voucherDefinitions.salonId, salonId)))
        .returning({ id: voucherDefinitions.id });
      if (!row) return null;
      const [full] = await selectDefinitions(tx, salonId, eq(voucherDefinitions.id, row.id));
      return full!;
    });
    if (result === null) return NextResponse.json(NOT_FOUND_BODY, { status: 404 });

    return NextResponse.json({ success: true, data: toDefinitionDto(result) });
  } catch (error) {
    logger.error("[Voucher Definitions API] PATCH Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zmienić bonu" },
      { status: 500 }
    );
  }
}
