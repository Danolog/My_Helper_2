/**
 * Rejestr bonów i szczegóły bonu w panelu właścicielki (PR bony 2b). Tylko odczyt: żadna funkcja
 * tutaj nie zapisuje do `vouchers`, `voucher_events` ani `voucher_redemptions`, więc próg długu
 * „druga ścieżka zapisu wykorzystań” (Ethan, #744) nie jest przekroczony.
 *
 * - Każde zapytanie biegnie w `forSalon(salonId)` (rola aplikacji + RLS) z jawnym filtrem po
 *   salonie; `salonId` podaje trasa z sesji. Bon innego salonu wygląda jak nieistniejący.
 * - Bez skrótu kodu i bez dedykacji. Dane kupującej są w wyniku, bo rejestr i eksport ma tylko
 *   właścicielka (Ryan, #744, warunki do 2b pkt 3 i 4).
 * - Źródło sprzedaży: bon z salonu ma zdarzenie `issued` z aktorem personelu (ta sama reguła co
 *   `readVoucherResendOrigin` i limit zamówień online); osoba sprzedająca to konto z `actor_user_id`
 *   tego zdarzenia, nazwa z karty pracownika tego salonu (`employees`, pod RLS salonu). Konto
 *   właściciela bez karty pracownika i konto usunięte dają nazwę null (UI: id konta). Recenzja Ryana
 *   #770, W2 i W4.
 * - Detektor rozjazdu salda (Ethan, #744, warunek do 2b nr 3): obok salda z `vouchers` liczymy
 *   sumę z `voucher_redemptions`. Gdy wartość początkowa − suma ≠ saldo, bon ma
 *   `balanceMismatch: true`, a log dostaje ostrzeżenie z identyfikatorami (bez kodu). Do spłaty
 *   długu „samotny wiersz wykorzystania” to jedyny sygnał takiego wiersza.
 */
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { appointments, salons, services, voucherEvents, voucherRedemptions, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import {
  VOUCHER_EVENT_KINDS,
  type VoucherEventActorKind,
  type VoucherEventKind,
  type VoucherKind,
  type VoucherVatKind,
  type VoucherVatRate,
} from "@/lib/vouchers/constants";
import { voucherReference, type VoucherRegistryFilter, type VoucherRegistryState } from "@/lib/vouchers/registry";
import { isSalonEmailOnVoucher, type VoucherSaleChannel, type VoucherSeller } from "@/lib/vouchers/registry-export";

/** Najwięcej bonów w jednej odpowiedzi rejestru (panel i eksport); więcej = `truncated`. */
export const VOUCHER_REGISTRY_LIMIT = 2000;
/** Najwięcej zdarzeń i wykorzystań w szczegółach jednego bonu. */
export const VOUCHER_DETAILS_HISTORY_LIMIT = 500;
/** Ile identyfikatorów bonów z rozjazdem salda trafia do jednego wpisu w logu. */
const MISMATCH_LOG_IDS = 20;

export interface VoucherRegistryItem {
  id: string;
  /** Podpis bonu (np. „MH-1A2B3C”), ten sam co w tytule przelewu; nigdy kod. */
  reference: string;
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  state: VoucherRegistryState;
  vatKind: VoucherVatKind;
  vatRate: VoucherVatRate;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  /** Suma kwot z `voucher_redemptions`. */
  redeemedGr: number;
  redemptionCount: number;
  /** Wartość początkowa − suma wykorzystań ≠ saldo (rozjazd; ostrzeżenie w logu). */
  balanceMismatch: boolean;
  buyerName: string;
  buyerEmail: string;
  /**
   * Bon sprzedany w salonie bez adresu kupującego: w `buyerEmail` jest e-mail salonu, nie dana
   * osoby kupującej (eksport zostawia kolumnę pustą; Ryan #770, W4).
   */
  buyerEmailIsSalon: boolean;
  /** `online`: zamówienie osoby kupującej; `in_salon`: sprzedaż przez personel. */
  saleChannel: VoucherSaleChannel;
  /** Osoba sprzedająca (tylko `in_salon`, inaczej null). */
  seller: VoucherSeller | null;
  recipientName: string | null;
  orderedAt: Date;
  paymentMarkedAt: Date | null;
  validUntil: Date | null;
  lastRedeemedAt: Date | null;
}

export interface VoucherRegistryResult {
  items: VoucherRegistryItem[];
  /** Bonów jest więcej niż `VOUCHER_REGISTRY_LIMIT`; pokazano najnowsze. */
  truncated: boolean;
}

/** Stan rejestru liczony w bazie, ta sama reguła co `voucherRegistryState` (zegar bazy). */
const registryStateSql = sql<string>`case
  when ${vouchers.status} <> 'active' then ${vouchers.status}
  when coalesce(${vouchers.validUntil} > now(), false) = false then 'expired'
  when ${vouchers.balanceGr} < ${vouchers.initialValueGr} then 'partially_used'
  else 'active' end`;

/** Podzapytania po wykorzystaniach bonu (filtr po bonie i salonie, pod RLS salonu). */
const redemptionAggregate = (expr: SQL) =>
  sql`(select ${expr} from voucher_redemptions r where r.voucher_id = ${vouchers.id} and r.salon_id = ${vouchers.salonId})`;
const redeemedGrSql = sql<number>`${redemptionAggregate(sql`coalesce(sum(r.amount_gr), 0)::int`)}`.mapWith(Number);
const redemptionCountSql = sql<number>`${redemptionAggregate(sql`count(*)::int`)}`.mapWith(Number);
// Mapowanie kolumny czasu: sterownik zwraca napis, kolumna zamienia go na Date jak przy zwykłym odczycie.
const lastRedeemedAtSql = sql<Date | null>`${redemptionAggregate(sql`max(r.redeemed_at)`)}`.mapWith(voucherRedemptions.redeemedAt);

/**
 * Konto personelu, które wydało bon (zdarzenie `issued` z aktorem personelu); null = zamówienie
 * online. Filtr po bonie i salonie, pod RLS salonu.
 */
const sellerUserIdSql = sql<string | null>`(select e.actor_user_id from voucher_events e where e.voucher_id = ${vouchers.id} and e.salon_id = ${vouchers.salonId} and e.kind = 'issued' and e.actor_kind = 'staff' order by e.created_at limit 1)`;
/** Imię i nazwisko z karty pracownika tego salonu przypiętej do konta osoby sprzedającej. */
const sellerNameSql = sql<string | null>`(select nullif(trim(em.first_name || ' ' || em.last_name), '') from employees em where em.salon_id = ${vouchers.salonId} and em.user_id = ${sellerUserIdSql} order by em.is_active desc, em.created_at limit 1)`;
const sellerIsOwnerSql = sql<boolean>`coalesce(${salons.ownerId} = ${sellerUserIdSql}, false)`;

const registryColumns = {
  id: vouchers.id,
  title: vouchers.title,
  kind: vouchers.kind,
  serviceName: services.name,
  state: registryStateSql,
  vatKind: vouchers.vatKind,
  vatRate: vouchers.vatRate,
  netValueGr: vouchers.netValueGr,
  initialValueGr: vouchers.initialValueGr,
  balanceGr: vouchers.balanceGr,
  redeemedGr: redeemedGrSql,
  redemptionCount: redemptionCountSql,
  buyerName: vouchers.buyerName,
  buyerEmail: vouchers.buyerEmail,
  recipientName: vouchers.recipientName,
  orderedAt: vouchers.orderedAt,
  paymentMarkedAt: vouchers.paymentMarkedAt,
  validUntil: vouchers.validUntil,
  lastRedeemedAt: lastRedeemedAtSql,
  sellerUserId: sellerUserIdSql,
  sellerName: sellerNameSql,
  sellerIsOwner: sellerIsOwnerSql,
  salonEmail: salons.email,
};

type RegistryRow = {
  id: string;
  title: string;
  kind: string;
  serviceName: string | null;
  state: string;
  vatKind: string;
  vatRate: string;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  redeemedGr: number | string;
  redemptionCount: number | string;
  buyerName: string;
  buyerEmail: string;
  recipientName: string | null;
  orderedAt: Date;
  paymentMarkedAt: Date | null;
  validUntil: Date | null;
  lastRedeemedAt: Date | string | null;
  sellerUserId: string | null;
  sellerName: string | null;
  sellerIsOwner: boolean | null;
  salonEmail: string | null;
};

/** Wiersz bazy jako pozycja rejestru; rodzaj, stan i stawkę pilnują CHECK-i tabeli. */
export function toRegistryItem(row: RegistryRow): VoucherRegistryItem {
  const kind = row.kind as VoucherKind;
  const redeemedGr = Number(row.redeemedGr);
  const inSalon = row.sellerUserId !== null && row.sellerUserId.length > 0;
  return {
    id: row.id,
    reference: voucherReference(row.id),
    title: row.title,
    kind,
    serviceName: kind === "service" ? row.serviceName : null,
    state: row.state as VoucherRegistryState,
    vatKind: row.vatKind as VoucherVatKind,
    vatRate: row.vatRate as VoucherVatRate,
    netValueGr: row.netValueGr,
    initialValueGr: row.initialValueGr,
    balanceGr: row.balanceGr,
    redeemedGr,
    redemptionCount: Number(row.redemptionCount),
    balanceMismatch: row.initialValueGr - redeemedGr !== row.balanceGr,
    buyerName: row.buyerName,
    buyerEmail: row.buyerEmail,
    buyerEmailIsSalon: inSalon && isSalonEmailOnVoucher(row.buyerEmail, row.salonEmail),
    saleChannel: inSalon ? "in_salon" : "online",
    seller: inSalon ? { userId: row.sellerUserId!, name: row.sellerName, isOwner: row.sellerIsOwner === true } : null,
    recipientName: row.recipientName,
    orderedAt: row.orderedAt,
    paymentMarkedAt: row.paymentMarkedAt,
    validUntil: row.validUntil,
    // Na wypadek napisu ze sterownika (mapWith zwykle daje już Date).
    lastRedeemedAt: row.lastRedeemedAt === null ? null : new Date(row.lastRedeemedAt),
  };
}

/** Ostrzeżenie o rozjeździe salda: identyfikatory salonu i bonów, bez kodu i danych kupującej. */
function warnBalanceMismatch(salonId: string, items: readonly VoucherRegistryItem[]): void {
  const mismatched = items.filter((i) => i.balanceMismatch).map((i) => i.id);
  if (mismatched.length === 0) return;
  logger.warn("[Vouchers] Balance mismatch: initial value minus redemptions differs from balance", {
    salonId,
    count: mismatched.length,
    voucherIds: mismatched.slice(0, MISMATCH_LOG_IDS),
  });
}

function selectRegistry(tx: DbTx, salonId: string) {
  return tx
    .select(registryColumns)
    .from(vouchers)
    .leftJoin(services, and(eq(services.id, vouchers.serviceId), eq(services.salonId, salonId)))
    .leftJoin(salons, and(eq(salons.id, vouchers.salonId), eq(salons.id, salonId)));
}

/**
 * Kolejność rodzajów zdarzeń przy równym czasie (recenzja Ethana #770, uwaga 1): zdarzenia jednej
 * transakcji (np. `issued` i `payment_marked` przy sprzedaży w salonie) mają ten sam `created_at`,
 * a `id` to losowy UUID. Ranga = pozycja w `VOUCHER_EVENT_KINDS` (kolejność cyklu życia bonu).
 */
export function voucherEventKindRank(kind: VoucherEventKind): number {
  return VOUCHER_EVENT_KINDS.indexOf(kind);
}

/** Ta sama ranga w SQL (drugi klucz sortowania historii bonu); nieznany rodzaj na końcu. */
export const voucherEventKindRankSql = sql<number>`case ${voucherEvents.kind} ${sql.join(
  VOUCHER_EVENT_KINDS.map((kind) => sql`when ${kind} then ${sql.raw(String(voucherEventKindRank(kind)))}`),
  sql` `
)} else ${sql.raw(String(VOUCHER_EVENT_KINDS.length))} end`;

/**
 * Rejestr bonów salonu: najnowsze zamówienia pierwsze, opcjonalnie tylko jeden stan rejestru.
 * Najwyżej `VOUCHER_REGISTRY_LIMIT` bonów (`truncated`, gdy jest ich więcej); `all: true` (eksport
 * CSV/XLSX) pomija limit, żeby plik rozliczeniowy nigdy nie był po cichu ucięty.
 */
export async function listVoucherRegistry(
  salonId: string,
  filter: VoucherRegistryFilter,
  options: { all?: boolean } = {}
): Promise<VoucherRegistryResult> {
  const fetchLimit = options.all ? Number.MAX_SAFE_INTEGER : VOUCHER_REGISTRY_LIMIT + 1;
  const rows = await forSalon(salonId).raw((tx) =>
    selectRegistry(tx, salonId)
      .where(and(eq(vouchers.salonId, salonId), filter === "all" ? undefined : sql`(${registryStateSql}) = ${filter}`))
      .orderBy(desc(vouchers.orderedAt), desc(vouchers.id))
      .limit(fetchLimit)
  );
  const truncated = !options.all && rows.length > VOUCHER_REGISTRY_LIMIT;
  const items = (rows as RegistryRow[]).slice(0, options.all ? undefined : VOUCHER_REGISTRY_LIMIT).map(toRegistryItem);
  warnBalanceMismatch(salonId, items);
  return { items, truncated };
}

export interface VoucherEventView {
  kind: VoucherEventKind;
  previousValue: string | null;
  newValue: string | null;
  actorKind: VoucherEventActorKind;
  createdAt: Date;
}

export interface VoucherRedemptionView {
  id: string;
  amountGr: number;
  redeemedAt: Date;
  /** Wizyta, przy której bon wykorzystano (null: bez wizyty albo wizytę usunięto). */
  appointment: { id: string; startTime: Date; status: string } | null;
}

export interface VoucherDetails {
  voucher: VoucherRegistryItem;
  events: VoucherEventView[];
  redemptions: VoucherRedemptionView[];
}

/**
 * Szczegóły bonu salonu: pozycja rejestru, historia zdarzeń i wykorzystań (najstarsze pierwsze).
 * null = bon nieznany albo innego salonu (bez rozróżnienia). Zdarzenia bez id konta personelu:
 * panel pokazuje tylko, kto działał (personel, osoba kupująca, system); osobę sprzedającą bon
 * w salonie podaje `voucher.seller`. Przy równym czasie zdarzenia idą w kolejności rodzaju
 * (`voucherEventKindRank`), dopiero potem po id.
 */
export async function getVoucherDetails(salonId: string, voucherId: string): Promise<VoucherDetails | null> {
  const result = await forSalon(salonId).raw(async (tx) => {
    const [row] = await selectRegistry(tx, salonId)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
      .limit(1);
    if (!row) return null;

    const events = await tx
      .select({
        kind: voucherEvents.kind,
        previousValue: voucherEvents.previousValue,
        newValue: voucherEvents.newValue,
        actorKind: voucherEvents.actorKind,
        createdAt: voucherEvents.createdAt,
      })
      .from(voucherEvents)
      .where(and(eq(voucherEvents.voucherId, voucherId), eq(voucherEvents.salonId, salonId)))
      .orderBy(asc(voucherEvents.createdAt), asc(voucherEventKindRankSql), asc(voucherEvents.id))
      .limit(VOUCHER_DETAILS_HISTORY_LIMIT);

    const redemptions = await tx
      .select({
        id: voucherRedemptions.id,
        amountGr: voucherRedemptions.amountGr,
        redeemedAt: voucherRedemptions.redeemedAt,
        appointmentId: appointments.id,
        appointmentStart: appointments.startTime,
        appointmentStatus: appointments.status,
      })
      .from(voucherRedemptions)
      .leftJoin(
        appointments,
        and(eq(appointments.id, voucherRedemptions.appointmentId), eq(appointments.salonId, salonId))
      )
      .where(and(eq(voucherRedemptions.voucherId, voucherId), eq(voucherRedemptions.salonId, salonId)))
      .orderBy(asc(voucherRedemptions.redeemedAt), asc(voucherRedemptions.id))
      .limit(VOUCHER_DETAILS_HISTORY_LIMIT);

    return { row: row as RegistryRow, events, redemptions };
  });
  if (!result) return null;

  const voucher = toRegistryItem(result.row);
  warnBalanceMismatch(salonId, [voucher]);
  return {
    voucher,
    events: result.events.map((e) => ({
      kind: e.kind as VoucherEventKind,
      previousValue: e.previousValue,
      newValue: e.newValue,
      actorKind: e.actorKind as VoucherEventActorKind,
      createdAt: e.createdAt,
    })),
    redemptions: result.redemptions.map((r) => ({
      id: r.id,
      amountGr: r.amountGr,
      redeemedAt: r.redeemedAt,
      appointment:
        r.appointmentId && r.appointmentStart
          ? { id: r.appointmentId, startTime: r.appointmentStart, status: r.appointmentStatus ?? "scheduled" }
          : null,
    })),
  };
}
