/**
 * Publiczny podgląd salda bonu na stronie rezerwacji salonu („mam bon”). Tylko odczyt: nic nie
 * odejmuje i niczego nie zapisuje (realizacja zostaje w panelu salonu), więc nie dotyka progu
 * długu „druga ścieżka zapisu do voucher_redemptions” (Ethan, #744).
 *
 * Warunki z recenzji (Ethan i Ryan, #744 „Warunki do zlecenia 2b”; Ryan #745):
 * - wyszukiwanie po skrócie kodu w transakcji `forSalon` salonu rezerwacji, z jawnym filtrem po
 *   salonie. Bon innego salonu wygląda tak samo jak nieznany kod (`not_found`);
 * - wynik bez danych osobowych: zapytanie w ogóle nie czyta imienia obdarowanej, danych
 *   kupującej ani dedykacji; bez id bonu i kodu;
 * - działa tylko przy włączonym module „Bony podarunkowe” salonu, sprawdzanym w tej samej
 *   transakcji co wyszukiwanie.
 * Kwoty w groszach brutto (`initial_value_gr` i `balance_gr` są brutto, decyzja z 07.12): cena
 * dla klientki salonu to zawsze cena brutto.
 * Limit prób liczy trasa przed wywołaniem (`voucher-code-attempts.ts`).
 */
import { and, eq, sql } from "drizzle-orm";
import { resolveModules } from "@/lib/features";
import { salons, services, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { effectiveStatus } from "@/lib/server/voucher-redemption";
import { hashVoucherCode } from "@/lib/vouchers/code";
import type { VoucherKind, VoucherStatus } from "@/lib/vouchers/constants";

/** Bon widziany przez klientkę na stronie rezerwacji: bez danych osób i bez identyfikatorów. */
export interface VoucherBalancePreview {
  title: string;
  kind: VoucherKind;
  /** Nazwa usługi przy bonie na usługę, inaczej null. */
  serviceName: string | null;
  /** Stan z uwzględnieniem daty: aktywny po dacie ważności = `expired`. */
  status: VoucherStatus;
  /** Saldo w groszach brutto. */
  balanceGr: number;
  validUntil: Date | null;
}

export type VoucherBalanceUnavailable = "salon_not_found" | "module_disabled";

export type VoucherBalancePreviewResult =
  | { ok: true; voucher: VoucherBalancePreview }
  | { ok: false; reason: VoucherBalanceUnavailable | "not_found" };

/** Czy salon istnieje i ma włączony moduł bonów (w transakcji wołającego, filtr po id). */
async function moduleState(tx: DbTx, salonId: string): Promise<VoucherBalanceUnavailable | null> {
  const [salon] = await tx
    .select({ settingsJson: salons.settingsJson })
    .from(salons)
    .where(eq(salons.id, salonId))
    .limit(1);
  if (!salon) return "salon_not_found";
  if (!resolveModules(salon.settingsJson ?? null).giftVouchers) return "module_disabled";
  return null;
}

/**
 * Czy strona rezerwacji ma pokazać pole „Mam bon”: null = tak, inaczej powód braku pola.
 * `salonId` musi być poprawnym UUID (kontekst RLS rzutuje go na ::uuid).
 */
export async function voucherBalanceCheckUnavailable(salonId: string): Promise<VoucherBalanceUnavailable | null> {
  return forSalon(salonId).raw((tx) => moduleState(tx, salonId));
}

/**
 * Podgląd bonu po kodzie w salonie rezerwacji. `code` musi być już poprawnym kodem
 * (`normalizeVoucherCode` != null); inaczej `hashVoucherCode` rzuca.
 */
export async function previewVoucherBalance(salonId: string, code: string): Promise<VoucherBalancePreviewResult> {
  const codeHash = hashVoucherCode(code);
  return forSalon(salonId).raw(async (tx): Promise<VoucherBalancePreviewResult> => {
    const unavailable = await moduleState(tx, salonId);
    if (unavailable) return { ok: false, reason: unavailable };

    const [row] = await tx
      .select({
        title: vouchers.title,
        kind: vouchers.kind,
        serviceName: services.name,
        status: vouchers.status,
        balanceGr: vouchers.balanceGr,
        validUntil: vouchers.validUntil,
        // Zegar bazy, ten sam co przy realizacji w panelu.
        validNow: sql<boolean | null>`${vouchers.validUntil} > now()`,
      })
      .from(vouchers)
      .leftJoin(services, and(eq(services.id, vouchers.serviceId), eq(services.salonId, salonId)))
      .where(and(eq(vouchers.codeHash, codeHash), eq(vouchers.salonId, salonId)))
      .limit(1);
    if (!row) return { ok: false, reason: "not_found" };

    const kind = row.kind as VoucherKind;
    return {
      ok: true,
      voucher: {
        title: row.title,
        kind,
        serviceName: kind === "service" ? row.serviceName : null,
        status: effectiveStatus(row.status, row.validNow),
        balanceGr: row.balanceGr,
        validUntil: row.validUntil,
      },
    };
  });
}
