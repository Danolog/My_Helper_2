/**
 * Walidacja realizacji bonu w panelu (POST /api/vouchers/redeem, PR bony część 2).
 * - `check` — sprawdzenie kodu: saldo, ważność, stan;
 * - `redeem` — wykorzystanie: odjęcie kwoty (w groszach) od salda, opcjonalnie przy wizycie.
 * Kod przychodzi wyłącznie w ciele żądania (nigdy w adresie URL). Komunikaty są stałe: kod nie
 * trafia do odpowiedzi ani logów. Format kodu sprawdza trasa (`normalizeVoucherCode`), żeby
 * zła postać liczyła się do limitu prób.
 */
import { z } from "zod";

/** Najdłuższy przyjmowany tekst kodu (16 znaków kodu, myślniki i spacje z przepisywania). */
export const VOUCHER_CODE_INPUT_MAX_LENGTH = 40;
/** Najwyższa kwota jednego wykorzystania w groszach (CHECK voucher_redemptions_amount_range). */
export const VOUCHER_REDEMPTION_MAX_GR = 20_000_000;

const codeField = z
  .string({ message: "Podaj kod bonu" })
  .trim()
  .min(1, "Podaj kod bonu")
  .max(VOUCHER_CODE_INPUT_MAX_LENGTH, "To nie jest kod bonu");

export const voucherRedeemSchema = z.discriminatedUnion(
  "action",
  [
    z.object({ action: z.literal("check"), code: codeField }).strict(),
    z
      .object({
        action: z.literal("redeem"),
        code: codeField,
        amountGr: z
          .number({ message: "Podaj kwotę" })
          .int("Kwota musi być w pełnych groszach")
          .min(1, "Kwota musi być większa od zera")
          .max(VOUCHER_REDEMPTION_MAX_GR, "Kwota jest zbyt wysoka"),
        appointmentId: z.uuid({ message: "Wybierz wizytę z listy" }).nullable().optional(),
      })
      .strict(),
  ],
  { message: "Nieznane działanie" }
);

export type VoucherRedeemInput = z.infer<typeof voucherRedeemSchema>;

/** Publiczny podgląd salda na stronie rezerwacji („mam bon”): sam kod, tylko w ciele POST. */
export const voucherBalanceCheckSchema = z.object({ code: codeField }).strict();

/** Dlaczego bonu nie da się teraz wykorzystać (zamknięta lista, bez szczegółów do logów). */
export type VoucherRedeemRefusal =
  | "not_paid"
  | "used"
  | "expired"
  | "cancelled"
  | "insufficient_balance"
  | "service_whole_only";

/** Komunikaty odmowy dla panelu (te same w API i na ekranie realizacji). */
export const VOUCHER_REDEEM_REFUSAL_MESSAGES: Readonly<Record<VoucherRedeemRefusal, string>> = {
  not_paid: "Bon nie jest jeszcze opłacony. Wykorzystać można tylko bon po wpłacie.",
  used: "Bon został już wykorzystany.",
  expired: "Bon jest po terminie ważności. Ważność przedłuża się w Ustawieniach → Bony podarunkowe (tylko konto właściciela).",
  cancelled: "Bon został anulowany.",
  insufficient_balance: "Kwota jest wyższa niż saldo bonu.",
  service_whole_only: "Bon na usługę wykorzystuje się w całości.",
};
