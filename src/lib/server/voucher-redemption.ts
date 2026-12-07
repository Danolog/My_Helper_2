/**
 * Realizacja bonu podarunkowego w salonie (PR bony, część 2): sprawdzenie kodu (saldo, ważność)
 * i wykorzystanie, czyli odjęcie kwoty od salda. Woła je trasa panelu `/api/vouchers/redeem`.
 *
 * Warunki z recenzji (Ethan, PR #736 „Warunki dla części 2” i PR #738 pkt 3):
 * - wyszukiwanie po kodzie tylko w transakcji `forSalon` salonu wykonującego, z jawnym filtrem po
 *   salonie: `code_hash` jest unikalny globalnie, więc zapytanie bez filtra potwierdzałoby istnienie
 *   bonu w innym salonie. Bon innego salonu wygląda tu jak nieznany kod;
 * - wiersz wykorzystania, zdarzenie `redeemed` i zmniejszenie salda idą w jednej transakcji.
 *   Zmniejszenie to warunkowe UPDATE … WHERE status = 'active' AND valid_until > now() AND
 *   balance_gr >= kwota RETURNING; brak wiersza = odmowa i wycofanie całej transakcji. Bon jest
 *   wcześniej zablokowany (FOR UPDATE), więc dwa równoczesne wykorzystania idą po kolei, a drugie
 *   widzi saldo po pierwszym;
 * - baza pilnuje tego samego niezależnie (wyzwalacz `vouchers_guard`, migracja 0034): saldo tylko
 *   w dół, tylko na bonie aktywnym i ważnym, tylko ze zdarzeniem `redeemed` tej transakcji
 *   i zawsze równe wartości początkowej minus suma wykorzystań (MHV11); stan `used` dokładnie
 *   przy saldzie 0 (MHV12).
 *
 * Kod bonu przychodzi od personelu w ciele żądania; do bazy idzie tylko jego skrót. Kod nie trafia
 * do logów, wyników ani komunikatów błędów. Limit prób sprawdza trasa (`voucher-code-attempts.ts`).
 */
import { and, eq, sql } from "drizzle-orm";
import { appointments, services, voucherEvents, voucherRedemptions, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { eventActorColumns, type StaffActor } from "@/lib/server/vouchers";
import { hashVoucherCode } from "@/lib/vouchers/code";
import type { VoucherKind, VoucherStatus, VoucherVatKind } from "@/lib/vouchers/constants";
import type { VoucherRedeemRefusal } from "@/lib/vouchers/redeem-schema";

/** Stan bonu widziany przy realizacji: bon aktywny po dacie ważności jest już przeterminowany. */
export type VoucherRedeemStatus = VoucherStatus;

/** Bon znaleziony po kodzie: tylko to, czego potrzebuje recepcja przy wizycie (bez danych kupującej). */
export interface VoucherLookup {
  id: string;
  title: string;
  kind: VoucherKind;
  /** Rodzaj pod VAT: od niego zależy podpowiedź o kasie fiskalnej przy realizacji (PR bony 2b). */
  vatKind: VoucherVatKind;
  serviceName: string | null;
  /** Stan z uwzględnieniem daty: aktywny po dacie ważności = `expired`. */
  status: VoucherRedeemStatus;
  initialValueGr: number;
  balanceGr: number;
  validUntil: Date | null;
  recipientName: string | null;
}

export type { VoucherRedeemRefusal };

/**
 * Powód odmowy wykorzystania (czysta funkcja). `amountGr` null = samo sprawdzenie kodu (bez kwoty).
 * Bon na usługę wykorzystuje się w całości (jedna usługa), więc kwota musi być równa saldu.
 * null = wykorzystanie dozwolone.
 */
export function voucherRedeemRefusal(
  voucher: { status: VoucherRedeemStatus; kind: VoucherKind; balanceGr: number },
  amountGr: number | null
): VoucherRedeemRefusal | null {
  if (voucher.status === "pending_payment") return "not_paid";
  if (voucher.status === "used") return "used";
  if (voucher.status === "expired") return "expired";
  if (voucher.status === "cancelled") return "cancelled";
  if (amountGr === null) return null;
  if (voucher.kind === "service" && amountGr !== voucher.balanceGr) return "service_whole_only";
  if (amountGr > voucher.balanceGr) return "insufficient_balance";
  return null;
}

/** Stan z bazy z uwzględnieniem daty ważności liczonej zegarem bazy. */
export function effectiveStatus(status: string, validNow: boolean | null): VoucherRedeemStatus {
  if (status === "active" && validNow !== true) return "expired";
  return status as VoucherRedeemStatus;
}

/** Wspólne kolumny bonu do sprawdzenia i wykorzystania (z nazwą usługi przy bonie na usługę). */
const lookupColumns = {
  id: vouchers.id,
  title: vouchers.title,
  kind: vouchers.kind,
  vatKind: vouchers.vatKind,
  serviceName: services.name,
  status: vouchers.status,
  initialValueGr: vouchers.initialValueGr,
  balanceGr: vouchers.balanceGr,
  validUntil: vouchers.validUntil,
  recipientName: vouchers.recipientName,
  // Zegar bazy, ten sam, którym wyzwalacz sprawdza ważność przy zmianie salda.
  validNow: sql<boolean | null>`${vouchers.validUntil} > now()`,
};

type LookupRow = {
  id: string;
  title: string;
  kind: string;
  vatKind: string;
  serviceName: string | null;
  status: string;
  initialValueGr: number;
  balanceGr: number;
  validUntil: Date | null;
  recipientName: string | null;
  validNow: boolean | null;
};

function toLookup(row: LookupRow): VoucherLookup {
  const kind = row.kind as VoucherKind;
  return {
    id: row.id,
    title: row.title,
    kind,
    vatKind: row.vatKind as VoucherVatKind,
    serviceName: kind === "service" ? row.serviceName : null,
    status: effectiveStatus(row.status, row.validNow),
    initialValueGr: row.initialValueGr,
    balanceGr: row.balanceGr,
    validUntil: row.validUntil,
    recipientName: row.recipientName,
  };
}

/** Bon salonu po skrócie kodu (filtr po salonie jawny obok RLS); opcjonalnie zablokowany. */
async function selectByCodeHash(tx: DbTx, salonId: string, codeHash: string, lock: boolean): Promise<LookupRow | null> {
  const query = tx
    .select(lookupColumns)
    .from(vouchers)
    .leftJoin(services, and(eq(services.id, vouchers.serviceId), eq(services.salonId, salonId)))
    .where(and(eq(vouchers.codeHash, codeHash), eq(vouchers.salonId, salonId)))
    .limit(1);
  const [row] = lock ? await query.for("update", { of: vouchers }) : await query;
  return (row as LookupRow | undefined) ?? null;
}

/**
 * Sprawdzenie kodu w salonie wykonującym: bon z saldem, ważnością i stanem albo null (kod nieznany
 * albo bon innego salonu — bez rozróżnienia). `code` musi być już poprawnym kodem
 * (`normalizeVoucherCode`); inaczej `hashVoucherCode` rzuca.
 */
export async function findVoucherByCode(salonId: string, code: string): Promise<VoucherLookup | null> {
  const codeHash = hashVoucherCode(code);
  const row = await forSalon(salonId).raw((tx) => selectByCodeHash(tx, salonId, codeHash, false));
  return row ? toLookup(row) : null;
}

export interface RedeemVoucherInput {
  /** Kod w postaci poprawnej (`normalizeVoucherCode` != null). */
  code: string;
  amountGr: number;
  /** Wizyta salonu, przy której bon wykorzystano (opcjonalnie). */
  appointmentId: string | null;
}

export type RedeemVoucherError = "not_found" | "appointment_not_found" | VoucherRedeemRefusal;

export type RedeemVoucherResult =
  | {
      ok: true;
      voucher: VoucherLookup;
      redemptionId: string;
      amountGr: number;
    }
  | { ok: false; error: RedeemVoucherError; voucher?: VoucherLookup };

/**
 * Warunkowe zmniejszenie salda nie zwróciło wiersza: bon zmienił się mimo blokady. Rzucone
 * wewnątrz transakcji wycofuje wiersz wykorzystania i zdarzenie; `redeemVoucher` zamienia je
 * na odmowę.
 */
class RedeemRefusedError extends Error {
  constructor() {
    super("Wykorzystanie bonu: warunkowe zmniejszenie salda bez wiersza");
    this.name = "RedeemRefusedError";
  }
}

/**
 * Wykorzystanie bonu w salonie wykonującym. W jednej transakcji `forSalon(salonId)`:
 * 1. bon po skrócie kodu z filtrem po salonie, zablokowany (FOR UPDATE);
 * 2. odmowa biznesowa (`voucherRedeemRefusal`) bez zapisu;
 * 3. wizyta (opcjonalnie) tylko tego salonu (baza i tak odrzuci cudzą złożonym kluczem, 23503);
 * 4. wiersz `voucher_redemptions` i zdarzenie `redeemed` (saldo przed i po) PRZED zmianą salda
 *    (wyzwalacz sprawdza oba, MHV11);
 * 5. warunkowe UPDATE salda … RETURNING; przy saldzie 0 stan `used` w tym samym UPDATE (MHV12).
 *    Brak wiersza = wycofanie wszystkiego i odmowa `insufficient_balance`.
 */
export async function redeemVoucher(salonId: string, input: RedeemVoucherInput, actor: StaffActor): Promise<RedeemVoucherResult> {
  const codeHash = hashVoucherCode(input.code);
  const amountGr = input.amountGr;
  try {
    return await forSalon(salonId).raw(async (tx): Promise<RedeemVoucherResult> => {
      const row = await selectByCodeHash(tx, salonId, codeHash, true);
      if (!row) return { ok: false, error: "not_found" };
      const current = toLookup(row);
      const refusal = voucherRedeemRefusal(current, amountGr);
      if (refusal) return { ok: false, error: refusal, voucher: current };

      if (input.appointmentId) {
        const [appointment] = await tx
          .select({ id: appointments.id })
          .from(appointments)
          .where(and(eq(appointments.id, input.appointmentId), eq(appointments.salonId, salonId)))
          .limit(1);
        if (!appointment) return { ok: false, error: "appointment_not_found", voucher: current };
      }

      const [redemption] = await tx
        .insert(voucherRedemptions)
        .values({
          salonId,
          voucherId: current.id,
          appointmentId: input.appointmentId,
          amountGr,
          redeemedBy: actor.userId,
        })
        .returning({ id: voucherRedemptions.id });
      if (!redemption) throw new Error("Wykorzystanie bonu: brak wiersza po INSERT");

      const newBalanceGr = current.balanceGr - amountGr;
      await tx.insert(voucherEvents).values({
        salonId,
        voucherId: current.id,
        kind: "redeemed",
        previousValue: String(current.balanceGr),
        newValue: String(newBalanceGr),
        ...eventActorColumns(actor),
      });

      const [updated] = await tx
        .update(vouchers)
        .set({
          balanceGr: sql`${vouchers.balanceGr} - ${amountGr}::integer`,
          status: sql`CASE WHEN ${vouchers.balanceGr} - ${amountGr}::integer = 0 THEN 'used' ELSE ${vouchers.status} END`,
        })
        .where(
          and(
            eq(vouchers.id, current.id),
            eq(vouchers.salonId, salonId),
            eq(vouchers.status, "active"),
            sql`${vouchers.validUntil} > now()`,
            sql`${vouchers.balanceGr} >= ${amountGr}::integer`
          )
        )
        .returning({ balanceGr: vouchers.balanceGr, status: vouchers.status });
      if (!updated) throw new RedeemRefusedError();

      return {
        ok: true,
        redemptionId: redemption.id,
        amountGr,
        voucher: { ...current, balanceGr: updated.balanceGr, status: updated.status as VoucherRedeemStatus },
      };
    });
  } catch (error) {
    if (error instanceof RedeemRefusedError) return { ok: false, error: "insufficient_balance" };
    throw error;
  }
}
