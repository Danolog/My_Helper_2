/**
 * Walidacja zamówienia bonu z formularza publicznego (POST /api/salons/[id]/vouchers).
 * Granice jak CHECK-i tabeli `vouchers` (imię kupującej 1..120, e-mail 3..254, imię obdarowanej
 * 1..60, dedykacja 1..300). Puste pola opcjonalne = brak (null w bazie).
 * Komunikaty są stałe: wartości pól nie trafiają do odpowiedzi ani logów.
 */
import { z } from "zod";

export const VOUCHER_BUYER_NAME_MAX_LENGTH = 120;
export const VOUCHER_BUYER_EMAIL_MAX_LENGTH = 254;
export const VOUCHER_RECIPIENT_NAME_MAX_LENGTH = 60;
export const VOUCHER_DEDICATION_MAX_LENGTH = 300;

/** Pusty albo z samych spacji tekst = brak wartości. */
const optionalText = (max: number, message: string) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string({ message }).trim().max(max, message).optional()
  );

export const voucherOrderSchema = z
  .object({
    definitionId: z.uuid({ message: "Wybierz bon" }),
    buyerName: z
      .string({ message: "Podaj imię i nazwisko" })
      .trim()
      .min(2, "Imię i nazwisko musi mieć min. 2 znaki")
      .max(VOUCHER_BUYER_NAME_MAX_LENGTH, `Imię i nazwisko może mieć najwyżej ${VOUCHER_BUYER_NAME_MAX_LENGTH} znaków`),
    buyerEmail: z
      .string({ message: "Podaj adres e-mail" })
      .trim()
      .max(VOUCHER_BUYER_EMAIL_MAX_LENGTH, "Adres e-mail jest zbyt długi")
      .pipe(z.email({ message: "Podaj prawidłowy adres e-mail" })),
    recipientName: optionalText(
      VOUCHER_RECIPIENT_NAME_MAX_LENGTH,
      `Imię obdarowanej osoby może mieć najwyżej ${VOUCHER_RECIPIENT_NAME_MAX_LENGTH} znaków`
    ),
    dedication: optionalText(
      VOUCHER_DEDICATION_MAX_LENGTH,
      `Dedykacja może mieć najwyżej ${VOUCHER_DEDICATION_MAX_LENGTH} znaków`
    ),
    /** Kupująca potwierdza, że przeczytała informacje przed zamówieniem (dane salonu, odstąpienie). */
    acceptTerms: z.literal(true, { message: "Potwierdź, że znasz informacje o zamówieniu" }),
  })
  .strict();

export type VoucherOrderInput = z.infer<typeof voucherOrderSchema>;

/**
 * Sprzedaż bonu w salonie przez personel (przy ladzie). Dane kupującego opcjonalne: bez nich bon
 * dostaje „Sprzedaż w salonie” i e-mail salonu. Wysyłka e-mailem wymaga adresu kupującego.
 */
export const voucherSellInSalonSchema = z
  .object({
    definitionId: z.uuid({ message: "Wybierz bon" }),
    buyerName: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z
        .string({ message: "Podaj imię i nazwisko" })
        .trim()
        .min(2, "Imię i nazwisko musi mieć min. 2 znaki")
        .max(VOUCHER_BUYER_NAME_MAX_LENGTH, `Imię i nazwisko może mieć najwyżej ${VOUCHER_BUYER_NAME_MAX_LENGTH} znaków`)
        .optional()
    ),
    buyerEmail: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z
        .string({ message: "Podaj prawidłowy adres e-mail" })
        .trim()
        .max(VOUCHER_BUYER_EMAIL_MAX_LENGTH, "Adres e-mail jest zbyt długi")
        .pipe(z.email({ message: "Podaj prawidłowy adres e-mail" }))
        .optional()
    ),
    recipientName: optionalText(
      VOUCHER_RECIPIENT_NAME_MAX_LENGTH,
      `Imię obdarowanej osoby może mieć najwyżej ${VOUCHER_RECIPIENT_NAME_MAX_LENGTH} znaków`
    ),
    dedication: optionalText(
      VOUCHER_DEDICATION_MAX_LENGTH,
      `Dedykacja może mieć najwyżej ${VOUCHER_DEDICATION_MAX_LENGTH} znaków`
    ),
    sendEmail: z.boolean({ message: "Nieprawidłowa wartość" }).default(false),
  })
  .strict()
  .refine((v) => !v.sendEmail || v.buyerEmail !== undefined, {
    message: "Podaj adres e-mail, na który wysłać bon",
    path: ["buyerEmail"],
  });

export type VoucherSellInSalonInput = z.infer<typeof voucherSellInSalonSchema>;

/** Działania panelu na bonie (POST /api/vouchers/[id]). */
export const voucherActionSchema = z.discriminatedUnion(
  "action",
  [
    z.object({ action: z.literal("mark_paid") }).strict(),
    // Stan, który salon widział na liście: anulowanie oczekującego zamówienia nie anuluje bonu
    // opłaconego w międzyczasie (recenzja Ethana, PR #740, warunek 1).
    z
      .object({
        action: z.literal("cancel"),
        expectedStatus: z.enum(["pending_payment", "active"], { message: "Odśwież listę bonów i spróbuj ponownie" }),
      })
      .strict(),
    // Ponowna wysyłka PDF: nowy kod (stary przestaje działać) i e-mail do kupującej.
    z.object({ action: z.literal("resend") }).strict(),
    z
      .object({
        action: z.literal("extend"),
        validUntil: z.iso.datetime({ offset: true, message: "Podaj nową datę ważności" }),
      })
      .strict(),
  ],
  { message: "Nieznane działanie" }
);

export type VoucherActionInput = z.infer<typeof voucherActionSchema>;
