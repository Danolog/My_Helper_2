/**
 * Walidacja definicji bonu (oferta salonu) dla API panelu:
 * POST /api/vouchers/definitions i PUT /api/vouchers/definitions/[id] — pełna definicja;
 * PATCH /api/vouchers/definitions/[id] — tylko włączenie/wyłączenie.
 *
 * Cena brutto w groszach (wpisywana przez salon, 07.12; liczba całkowita, panel przelicza
 * złote), stawka z listy (netto i VAT liczy money.ts z brutto),
 * ważność od 12 miesięcy. Bon na usługę wymaga usługi, bon na kwotę jej nie ma.
 */
import { z } from "zod";
import {
  VOUCHER_KINDS,
  VOUCHER_MAX_GROSS_GR,
  VOUCHER_MAX_VALIDITY_MONTHS,
  VOUCHER_MIN_GROSS_GR,
  VOUCHER_MIN_VALIDITY_MONTHS,
  VOUCHER_NAME_MAX_LENGTH,
  VOUCHER_VAT_RATES,
} from "./constants";

export const voucherDefinitionSchema = z
  .object({
    kind: z.enum(VOUCHER_KINDS, { message: "Wybierz rodzaj bonu" }),
    serviceId: z.uuid({ message: "Niepoprawna usługa" }).nullable().optional(),
    name: z
      .string({ message: "Nazwa jest wymagana" })
      .trim()
      .min(1, "Nazwa jest wymagana")
      .max(VOUCHER_NAME_MAX_LENGTH, `Nazwa może mieć najwyżej ${VOUCHER_NAME_MAX_LENGTH} znaków`),
    grossAmountGr: z
      .number({ message: "Podaj cenę brutto" })
      .int("Kwota w pełnych groszach")
      .min(VOUCHER_MIN_GROSS_GR, "Kwota musi być większa od zera")
      .max(VOUCHER_MAX_GROSS_GR, "Cena może wynosić najwyżej 100 000 zł brutto"),
    vatRate: z.enum(VOUCHER_VAT_RATES, { message: "Wybierz stawkę VAT: 23, 8, 5, 0 albo zw." }),
    validityMonths: z
      .number({ message: "Podaj ważność w miesiącach" })
      .int("Ważność w pełnych miesiącach")
      .min(VOUCHER_MIN_VALIDITY_MONTHS, `Bon musi być ważny co najmniej ${VOUCHER_MIN_VALIDITY_MONTHS} miesięcy`)
      .max(VOUCHER_MAX_VALIDITY_MONTHS, `Ważność najwyżej ${VOUCHER_MAX_VALIDITY_MONTHS} miesięcy`),
    isActive: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "service" && !value.serviceId) {
      ctx.addIssue({ code: "custom", path: ["serviceId"], message: "Wybierz usługę bonu" });
    }
    if (value.kind === "amount" && value.serviceId) {
      ctx.addIssue({ code: "custom", path: ["serviceId"], message: "Bon na kwotę nie ma usługi" });
    }
  });

export type VoucherDefinitionInput = z.infer<typeof voucherDefinitionSchema>;

export const voucherDefinitionActiveSchema = z.object({
  isActive: z.boolean({ message: "Podaj, czy bon ma być dostępny" }),
});
