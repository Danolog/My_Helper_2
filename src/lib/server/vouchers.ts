/**
 * Bony podarunkowe po stronie serwera (PR bony 1b-i, 1b-ii): warunki sprzedaży publicznej, wydanie
 * bonu (zamówienie), oznaczenie wpłaty, przedłużenie ważności, anulowanie, korekta rodzaju pod VAT
 * i lista zamówień do panelu. Wołają je trasy zamówienia publicznego i panelu (1b-ii) oraz część 2.
 *
 * Każda funkcja:
 * - działa w jednej transakcji `forSalon(salonId)` (rola aplikacji + RLS salonu) z jawnym filtrem
 *   po salonie; `salonId` podaje wołający z sesji albo ze zweryfikowanego rekordu, nigdy z żądania;
 * - zapisuje zdarzenie w `voucher_events` w tej samej transakcji co zmianę bonu (ślad audytowy,
 *   ocena prawna 3.2 „Bezpieczeństwo”). Baza pilnuje tego samego niezależnie (wyzwalacze
 *   `vouchers_guard` i `voucher_events_guard`, migracja 0031), więc błąd tutaj kończy się
 *   odmową bazy, a nie cichą zmianą;
 * - zwraca wynik `{ ok: true, … } | { ok: false, error }` dla przypadków biznesowych; błędy
 *   bazy i programisty rzuca dalej.
 *
 * Kod bonu: jawnie istnieje tylko w wyniku `issueVoucher`, `markVoucherPayment`, `sellVoucherInSalon`
 * i `reissueVoucherCode`.
 * Do PDF idzie kod z oznaczenia wpłaty (wtedy powstaje nowy kod, migracja 0032, MHV10) albo z ponownej
 * wysyłki (nowy kod ze zdarzeniem `code_reissued`, migracja 0033); kod z chwili zamówienia nikomu nie
 * jest pokazywany. Kod nie trafia do logów, Sentry, komunikatów błędów ani adresów URL;
 * w bazie jest tylko skrót SHA-256.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { isDemoSalon } from "@/lib/demo-salon";
import { resolveModules } from "@/lib/features";
import { readSalonNip } from "@/lib/salon-nip";
import { readSalonSellerLegalName } from "@/lib/salon-seller-legal-name";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { salons, services, voucherDefinitions, voucherEvents, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import {
  hostedOnlyWithFullAccessInTx,
  resolveNoticeFromRow,
  type SalonPrivacyNotice,
} from "@/lib/server/salon-privacy-notice";
import { isActiveSalonService } from "@/lib/server/voucher-definitions";
import { hashVoucherCode, newVoucherCode } from "@/lib/vouchers/code";
import type {
  VoucherEventKind,
  VoucherKind,
  VoucherStatus,
  VoucherVatKind,
  VoucherVatRate,
} from "@/lib/vouchers/constants";
import { voucherPriceFromGross } from "@/lib/vouchers/money";
import { VOUCHER_BUYER_EMAIL_MAX_LENGTH } from "@/lib/vouchers/order-schema";
import { isSalonEmailOnVoucher } from "@/lib/vouchers/registry-export";
import {
  readVoucherBlik,
  usableVoucherBlikPhone,
  VOUCHER_BLIK_CONSENT_VERSION,
  VOUCHER_ONLINE_SALE_OPEN,
  VOUCHER_ORDER_EXPIRY_HOURS,
} from "@/lib/vouchers/sale-texts";
import { missingVoucherSellerFields, type VoucherSellerField } from "@/lib/vouchers/seller-data";
import { voucherVatKind } from "@/lib/vouchers/vat-kind";

/** Kto wywołuje zmianę: konto personelu, kupująca z formularza publicznego albo system. */
export type VoucherActor = { kind: "staff"; userId: string } | { kind: "buyer" } | { kind: "system" };

/** Konto personelu (oznaczenie wpłaty, przedłużenie, korekta) — tylko personel salonu. */
export type StaffActor = Extract<VoucherActor, { kind: "staff" }>;

/** Ile razy wydanie bonu losuje nowy kod po kolizji skrótu (przy 80 bitach to praktycznie nigdy). */
export const VOUCHER_CODE_MAX_ATTEMPTS = 5;

/** Indeks unikalny skrótu kodu (migracja 0030). */
export const VOUCHER_CODE_HASH_CONSTRAINT = "vouchers_code_hash_uq";

/**
 * Kolizja skrótu kodu bonu: naruszenie (23505) indeksu `vouchers_code_hash_uq`, także opakowane
 * przez Drizzle w `cause`. postgres-js podaje nazwę w `constraint_name`, node-postgres w `constraint`.
 */
export function isVoucherCodeHashConflict(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 3; depth++) {
    const err = e as { code?: unknown; constraint_name?: unknown; constraint?: unknown };
    if (
      err.code === "23505" &&
      (err.constraint_name === VOUCHER_CODE_HASH_CONSTRAINT || err.constraint === VOUCHER_CODE_HASH_CONSTRAINT)
    ) {
      return true;
    }
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Wstawia wiersz z nowym kodem i ponawia z kolejnym kodem przy kolizji skrótu. `insert` dostaje
 * skrót kodu i musi biec w punkcie zapisu (savepoint), żeby nieudana próba nie unieważniła
 * transakcji. Inny błąd przechodzi dalej bez ponowienia. Komunikat po wyczerpaniu prób nie
 * zawiera żadnego kodu.
 */
export async function insertWithFreshVoucherCode<T>(
  insert: (codeHash: string) => Promise<T>,
  generate: () => { code: string; codeHash: string } = newVoucherCode,
  maxAttempts: number = VOUCHER_CODE_MAX_ATTEMPTS
): Promise<{ row: T; code: string }> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { code, codeHash } = generate();
    try {
      return { row: await insert(codeHash), code };
    } catch (error) {
      if (!isVoucherCodeHashConflict(error)) throw error;
    }
  }
  throw new Error(`Nie udało się wydać unikalnego kodu bonu po ${maxAttempts} próbach`);
}

/** Kolumny zdarzenia z aktora: konto tylko przy personelu (CHECK voucher_events_actor_user). */
export function eventActorColumns(actor: VoucherActor): { actorKind: VoucherActor["kind"]; actorUserId: string | null } {
  return actor.kind === "staff" ? { actorKind: "staff", actorUserId: actor.userId } : { actorKind: actor.kind, actorUserId: null };
}

async function insertEvent(
  tx: DbTx,
  salonId: string,
  voucherId: string,
  kind: VoucherEventKind,
  previousValue: string | null,
  newValue: string | null,
  actor: VoucherActor
): Promise<void> {
  await tx.insert(voucherEvents).values({ salonId, voucherId, kind, previousValue, newValue, ...eventActorColumns(actor) });
}

/**
 * Stawki VAT aktywnych usług salonu do reguły rodzaju bonu. Usługi nie mają dziś kolumny stawki,
 * więc każda aktywna usługa daje „stawkę nieznaną” (null), a bon na kwotę wychodzi różnego
 * przeznaczenia (Ryan, warunek 1b pkt 4). Gdy usługi dostaną stawkę, wystarczy ją tu odczytać.
 */
async function activeServiceVatRates(tx: DbTx, salonId: string): Promise<Array<VoucherVatRate | null>> {
  const rows = await tx
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.salonId, salonId), eq(services.isActive, true)));
  return rows.map(() => null);
}

// ─── Warunki sprzedaży publicznej ─────────────────────────────────────────────

/** Dlaczego salon nie sprzedaje teraz bonów online (zamknięta lista, bez szczegółów do logów). */
export type VoucherSaleRefusal =
  | "demo_salon"
  | "salon_not_found"
  | "online_sale_closed"
  | "module_disabled"
  | "seller_data_missing"
  | "payment_not_configured";

/**
 * Dane salonu do formularza, e-maila i PDF (ocena prawna 3.2: nazwa, adres, NIP, e-mail).
 * `legalName` (pełna nazwa firmy, decyzja CRCO 07.12) identyfikuje stronę umowy: dane sprzedawcy,
 * zdanie o stronie umowy, adresat formularza odstąpienia, odbiorca wpłaty BLIK. `name` zostaje
 * w nagłówkach i tematach (rozpoznawalność salonu).
 */
export interface VoucherSeller {
  name: string;
  legalName: string;
  address: string;
  nip: string;
  email: string;
  phone: string | null;
  /** Klauzula informacyjna salonu (art. 13 RODO); przy sprzedaży obowiązkowa (`voucherSaleState`). */
  privacyNoticeUrl: string | null;
}

export type VoucherSaleState =
  | { ok: true; seller: VoucherSeller; blikPhone: string }
  | { ok: false; reason: VoucherSaleRefusal };

/**
 * Warunek sprzedaży online, który właściciel spełnia sam. Kolejność = kolejność na liście
 * „Co jest potrzebne do sprzedaży online” w Ustawienia → Bony podarunkowe.
 */
export const VOUCHER_SALE_REQUIREMENTS = ["blik", "privacy_notice", "active_offer", "seller_data"] as const;
export type VoucherSaleRequirement = (typeof VOUCHER_SALE_REQUIREMENTS)[number];

/** Wiersz salonu, z którego liczą się warunki sprzedaży. */
interface VoucherSaleSalonRow {
  name: string;
  address: string | null;
  email: string | null;
  phone: string | null;
  settingsJson: unknown;
}

export type VoucherSaleSalonChecks =
  | { ok: false; reason: "module_disabled" }
  | {
      ok: true;
      /** Braki z wiersza salonu (bez oferty, tę liczy `voucherSaleReadiness`), w kolejności listy. */
      missing: Array<Exclude<VoucherSaleRequirement, "active_offer">>;
      sellerFields: VoucherSellerField[];
      privacyNoticeUrl: string | null;
      blikPhone: string | null;
    };

/**
 * Warunki sprzedaży zależne od wiersza salonu. Jedno źródło dla sprzedaży (`voucherSaleState`:
 * „Kup bon” i przyjęcie zamówienia) i listy kontrolnej panelu (`voucherSaleReadiness`), żeby
 * panel nie pisał „włączona”, gdy serwer odmawia, ani odwrotnie. Adres klauzuli podaje wołający
 * (`voucherSaleNotice`: własny albo hostowany, hostowany tylko przy pełnym dostępie salonu).
 */
export function voucherSaleSalonChecks(
  salon: VoucherSaleSalonRow,
  privacyNotice: SalonPrivacyNotice | null
): VoucherSaleSalonChecks {
  if (!resolveModules(salon.settingsJson ?? null).giftVouchers) return { ok: false, reason: "module_disabled" };
  const blik = readVoucherBlik(salon.settingsJson);
  // Numer liczy się tylko z potwierdzeniem bieżącej treści: zmiana treści potwierdzenia
  // zatrzymuje sprzedaż do ponownego potwierdzenia, tak samo w panelu i przy zamówieniu.
  const blikPhone = blik.blikConsentVersion === VOUCHER_BLIK_CONSENT_VERSION ? usableVoucherBlikPhone(blik) : null;
  // Klauzula informacyjna salonu (RODO) też obowiązkowa: kupujący dostaje link przed zamówieniem
  // i w e-mailu (Ryan, warunek 1b pkt 5), a administratorem jego danych jest salon.
  // Wspólny wybór adresu: własny salonu, potem informacja hostowana przez MyHelpera.
  const privacyNoticeUrl = privacyNotice?.url ?? null;
  const sellerFields = missingVoucherSellerFields(salon);
  const missing: Array<Exclude<VoucherSaleRequirement, "active_offer">> = [];
  if (!blikPhone) missing.push("blik");
  if (!privacyNoticeUrl) missing.push("privacy_notice");
  if (sellerFields.length > 0) missing.push("seller_data");
  return { ok: true, missing, sellerFields, privacyNoticeUrl, blikPhone };
}

/**
 * Klauzula do sprzedaży online: własny adres salonu albo informacja hostowana, ta druga tylko
 * przy pełnym dostępie salonu. Salon tylko do odczytu z samą informacją hostowaną nie sprzedaje
 * (`seller_data_missing`), bo strona informacji daje wtedy 404, a kupująca dostałaby martwy link
 * (Ryan, recenzja #789). Ta sama reguła w liście kontrolnej panelu (`voucherSaleReadiness`).
 * Dostęp salonu czytany w transakcji wołającego, bez drugiego połączenia z puli (recenzja Leo #791);
 * błąd odczytu = brak pełnego dostępu, czyli brak klauzuli hostowanej i odmowa sprzedaży.
 */
async function voucherSaleNotice(
  tx: DbTx,
  salonId: string,
  salon: VoucherSaleSalonRow
): Promise<SalonPrivacyNotice | null> {
  return hostedOnlyWithFullAccessInTx(tx, salonId, resolveNoticeFromRow(salonId, salon));
}

async function readVoucherSaleSalon(tx: DbTx, salonId: string): Promise<VoucherSaleSalonRow | undefined> {
  const [salon] = await tx
    .select({
      name: salons.name,
      address: salons.address,
      email: salons.email,
      phone: salons.phone,
      settingsJson: salons.settingsJson,
    })
    .from(salons)
    .where(eq(salons.id, salonId))
    .limit(1);
  return salon;
}

/**
 * Czy salon sprzedaje teraz bony online, sprawdzane przy KAŻDYM żądaniu (Ryan, warunek 1b pkt 6):
 * salon demonstracyjny nigdy; nikt, gdy wyłącznik `VOUCHER_ONLINE_SALE_OPEN` jest zamknięty
 * (otwarty od PR bony B2); dalej `voucherSaleSalonChecks`: moduł „Bony podarunkowe” włączony,
 * komplet danych sprzedawcy (właściciel mógł usunąć NIP albo adres po włączeniu modułu), klauzula
 * RODO salonu (hostowana tylko przy pełnym dostępie salonu) i numer BLIK bonów z potwierdzeniem
 * bieżącej treści. W transakcji wołającego
 * (forSalon, filtr po id).
 */
export async function voucherSaleState(tx: DbTx, salonId: string): Promise<VoucherSaleState> {
  if (isDemoSalon(salonId)) return { ok: false, reason: "demo_salon" };
  if (!VOUCHER_ONLINE_SALE_OPEN) return { ok: false, reason: "online_sale_closed" };
  const salon = await readVoucherSaleSalon(tx, salonId);
  if (!salon) return { ok: false, reason: "salon_not_found" };
  const checks = voucherSaleSalonChecks(salon, await voucherSaleNotice(tx, salonId, salon));
  if (!checks.ok) return { ok: false, reason: checks.reason };
  if (checks.sellerFields.length > 0 || !checks.privacyNoticeUrl) return { ok: false, reason: "seller_data_missing" };
  if (!checks.blikPhone) return { ok: false, reason: "payment_not_configured" };
  return {
    ok: true,
    blikPhone: checks.blikPhone,
    seller: {
      name: salon.name.trim(),
      legalName: readSalonSellerLegalName(salon.settingsJson)!,
      address: salon.address!.trim(),
      nip: readSalonNip(salon.settingsJson)!,
      email: salon.email!.trim(),
      phone: salon.phone?.trim() || null,
      privacyNoticeUrl: checks.privacyNoticeUrl,
    },
  };
}

/**
 * Limity zamówień publicznych (ochrona przed zalaniem salonu fałszywymi zamówieniami, wzór:
 * rezerwacja z zadatkiem BLIK): w 24 h kroczących najwyżej 20 zamówień na salon i 3 na jeden
 * adres e-mail kupującej (bez względu na wielkość liter). Liczone są wszystkie bony zamówione
 * w oknie, bez względu na stan: gdyby liczyły się tylko oczekujące, właścicielka mogłaby anulować
 * zamówienie i złożyć następne, wysyłając z naszej domeny e-maile bez końca (recenzja Leo, PR #740).
 * Liczą się tylko zamówienia kupujących (zdarzenie `issued` z aktorem kupującym): bony sprzedane
 * w salonie (`sellVoucherInSalon`, aktor personelu) limitu nie zajmują. Liczone zegarem bazy
 * pod blokadą doradczą salonu, w transakcji zapisu. Personel wydający bon limitów nie ma.
 */
export const VOUCHER_ORDER_SALON_DAILY_LIMIT = 20;
export const VOUCHER_ORDER_BUYER_DAILY_LIMIT = 3;
/** Przestrzeń `pg_advisory_xact_lock(<przestrzeń>, hashtext(salonId))`; inna niż rezerwacji BLIK (730_201). */
const VOUCHER_ORDER_LOCK_NAMESPACE = 730_301;

async function voucherOrderLimitReached(tx: DbTx, salonId: string, buyerEmail: string): Promise<boolean> {
  await tx.execute(sql.raw("set local lock_timeout = '5s'"));
  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(VOUCHER_ORDER_LOCK_NAMESPACE))}, hashtext(${salonId}))`
  );
  // Bez filtra stanu: anulowanie zamówienia nie zwalnia miejsca w limicie. Tylko zamówienia
  // kupujących (zdarzenie `issued` z aktorem kupującego): sprzedaż w salonie limitu nie zajmuje.
  const recent = and(
    eq(vouchers.salonId, salonId),
    gte(vouchers.orderedAt, sql`now() - interval '24 hours'`),
    sql`exists (select 1 from ${voucherEvents} where ${voucherEvents.salonId} = ${vouchers.salonId} and ${voucherEvents.voucherId} = ${vouchers.id} and ${voucherEvents.kind} = 'issued' and ${voucherEvents.actorKind} = 'buyer')`
  );
  const salonRows = await tx.select({ id: vouchers.id }).from(vouchers).where(recent).limit(VOUCHER_ORDER_SALON_DAILY_LIMIT);
  if (salonRows.length >= VOUCHER_ORDER_SALON_DAILY_LIMIT) return true;
  const buyerRows = await tx
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(recent, sql`lower(${vouchers.buyerEmail}) = lower(${buyerEmail})`))
    .limit(VOUCHER_ORDER_BUYER_DAILY_LIMIT);
  return buyerRows.length >= VOUCHER_ORDER_BUYER_DAILY_LIMIT;
}

/** Bon z oferty salonu w formularzu publicznym: tylko to, co widzi kupująca (bez netto i VAT). */
export interface VoucherOfferItem {
  id: string;
  name: string;
  kind: VoucherKind;
  serviceName: string | null;
  grossGr: number;
  vatKind: VoucherVatKind;
  validityMonths: number;
}

export type VoucherSaleOffer =
  | { ok: true; seller: VoucherSeller; definitions: VoucherOfferItem[] }
  | { ok: false; reason: VoucherSaleRefusal };

/**
 * Bony „W ofercie”, które kupujący może teraz zamówić: aktywne definicje, a bon na usługę tylko
 * z aktywną usługą salonu. To samo liczy formularz publiczny i lista kontrolna panelu.
 */
async function readActiveOfferDefinitions(tx: DbTx, salonId: string): Promise<VoucherOfferItem[]> {
  const rows = await tx
    .select({
      id: voucherDefinitions.id,
      name: voucherDefinitions.name,
      kind: voucherDefinitions.kind,
      serviceName: services.name,
      serviceActive: services.isActive,
      grossAmountGr: voucherDefinitions.grossAmountGr,
      vatRate: voucherDefinitions.vatRate,
      validityMonths: voucherDefinitions.validityMonths,
    })
    .from(voucherDefinitions)
    .leftJoin(services, and(eq(services.id, voucherDefinitions.serviceId), eq(services.salonId, salonId)))
    .where(and(eq(voucherDefinitions.salonId, salonId), eq(voucherDefinitions.isActive, true)))
    .orderBy(voucherDefinitions.name);
  const needsServiceRates = rows.some((r) => r.kind === "amount");
  const serviceRates = needsServiceRates ? await activeServiceVatRates(tx, salonId) : [];
  return rows
    .filter((r) => r.kind === "amount" || r.serviceActive === true)
    .map((r): VoucherOfferItem => {
      const kind = r.kind as VoucherKind;
      const vatRate = r.vatRate as VoucherVatRate;
      return {
        id: r.id,
        name: r.name,
        kind,
        serviceName: kind === "service" ? r.serviceName : null,
        grossGr: r.grossAmountGr,
        vatKind:
          kind === "service"
            ? voucherVatKind({ kind: "service" })
            : voucherVatKind({ kind: "amount", voucherVatRate: vatRate, activeServiceVatRates: serviceRates }),
        validityMonths: r.validityMonths,
      };
    });
}

/**
 * Oferta do formularza publicznego: warunki sprzedaży (`voucherSaleState`) i aktywne definicje
 * (bon na usługę tylko z aktywną usługą salonu). Bez numeru BLIK: ten wychodzi dopiero
 * w odpowiedzi na złożone zamówienie.
 */
export async function voucherSaleOffer(salonId: string): Promise<VoucherSaleOffer> {
  if (isDemoSalon(salonId)) return { ok: false, reason: "demo_salon" };
  return forSalon(salonId).raw(async (tx) => {
    const state = await voucherSaleState(tx, salonId);
    if (!state.ok) return { ok: false, reason: state.reason };
    const definitions = await readActiveOfferDefinitions(tx, salonId);
    return { ok: true, seller: state.seller, definitions };
  });
}

/** Odmowa sprzedaży niezależna od listy kontrolnej (właściciel nie uzupełni jej w ustawieniach bonów). */
export type VoucherSaleBlock = "demo_salon" | "online_sale_closed" | "module_disabled";

export type VoucherSaleReadiness =
  | { found: false }
  | { found: true; blockedBy: VoucherSaleBlock | null; missing: VoucherSaleRequirement[]; sellerFields: VoucherSellerField[] };

/**
 * Lista kontrolna sprzedaży online dla panelu właściciela: te same warunki co `voucherSaleOffer`
 * (`voucherSaleSalonChecks` i `readActiveOfferDefinitions`), ale z kompletem braków zamiast
 * pierwszej odmowy. Pusta `missing` i `blockedBy` równe null = „Kup bon” jest widoczny,
 * o ile salon ma pełny dostęp (tryb tylko do odczytu sprawdza trasa, jak trasa publiczna).
 */
export async function voucherSaleReadiness(salonId: string): Promise<VoucherSaleReadiness> {
  return forSalon(salonId).raw(async (tx): Promise<VoucherSaleReadiness> => {
    const salon = await readVoucherSaleSalon(tx, salonId);
    if (!salon) return { found: false };
    const blockedBy: VoucherSaleBlock | null = isDemoSalon(salonId)
      ? "demo_salon"
      : VOUCHER_ONLINE_SALE_OPEN
        ? null
        : "online_sale_closed";
    const checks = voucherSaleSalonChecks(salon, await voucherSaleNotice(tx, salonId, salon));
    if (!checks.ok) return { found: true, blockedBy: blockedBy ?? checks.reason, missing: [], sellerFields: [] };
    const offer = await readActiveOfferDefinitions(tx, salonId);
    const missing = new Set<VoucherSaleRequirement>(checks.missing);
    if (offer.length === 0) missing.add("active_offer");
    return {
      found: true,
      blockedBy,
      missing: VOUCHER_SALE_REQUIREMENTS.filter((r) => missing.has(r)),
      sellerFields: checks.sellerFields,
    };
  });
}

// ─── Wydanie bonu ─────────────────────────────────────────────────────────────

export interface IssueVoucherInput {
  definitionId: string;
  buyerName: string;
  buyerEmail: string;
  recipientName?: string | null;
  dedication?: string | null;
  /** Kupująca z formularza (1b-ii) albo personel wydający bon w salonie. */
  actor: VoucherActor;
}

export type IssueVoucherError =
  | "definition_not_found"
  | "definition_inactive"
  | "service_not_available"
  | VoucherSaleRefusal
  | "rate_limited";

export type IssueVoucherResult =
  | {
      ok: true;
      voucherId: string;
      /** Kod do PDF w postaci do wydruku — jedyne miejsce, gdzie istnieje jawnie. */
      code: string;
      vatKind: VoucherVatKind;
      initialValueGr: number;
      title: string;
      validityMonths: number;
      orderedAt: Date;
      /** Tylko przy zamówieniu kupującej: dane salonu i numer BLIK z tej samej transakcji. */
      sale: { seller: VoucherSeller; blikPhone: string } | null;
    }
  | { ok: false; error: IssueVoucherError };

/** Błąd wydania z definicji (wspólny dla zamówienia online i sprzedaży w salonie). */
type IssueFromDefinitionError = "definition_not_found" | "definition_inactive" | "service_not_available";

type IssuedVoucher = Omit<Extract<IssueVoucherResult, { ok: true }>, "sale">;

/**
 * Wydanie bonu z definicji salonu w transakcji wołającego: odczyt definicji, sprawdzenie usługi,
 * INSERT oczekującego bonu z nowym kodem (punkt zapisu na kolizję skrótu) i zdarzenie `issued`.
 * Warunki sprzedaży i limity sprawdza wołający przed tą funkcją.
 */
async function insertIssuedVoucher(
  tx: DbTx,
  salonId: string,
  input: Omit<IssueVoucherInput, "actor">,
  actor: VoucherActor,
  /** Id nowego bonu wyznaczone przez wołającego (klucz idempotencji sprzedaży w salonie); bez niego losowe. */
  voucherId?: string
): Promise<({ ok: true } & IssuedVoucher) | { ok: false; error: IssueFromDefinitionError }> {
  const [def] = await tx
    .select({
      id: voucherDefinitions.id,
      kind: voucherDefinitions.kind,
      serviceId: voucherDefinitions.serviceId,
      name: voucherDefinitions.name,
      grossAmountGr: voucherDefinitions.grossAmountGr,
      vatRate: voucherDefinitions.vatRate,
      validityMonths: voucherDefinitions.validityMonths,
      isActive: voucherDefinitions.isActive,
    })
    .from(voucherDefinitions)
    .where(and(eq(voucherDefinitions.id, input.definitionId), eq(voucherDefinitions.salonId, salonId)))
    .limit(1);
  if (!def) return { ok: false, error: "definition_not_found" };
  if (!def.isActive) return { ok: false, error: "definition_inactive" };

  const kind = def.kind as VoucherKind;
  const vatRate = def.vatRate as VoucherVatRate;
  if (kind === "service" && (!def.serviceId || !(await isActiveSalonService(tx, salonId, def.serviceId)))) {
    return { ok: false, error: "service_not_available" };
  }

  // Brutto = cena wpisana przez salon; netto do rejestru liczone z brutto (money.ts).
  const price = voucherPriceFromGross(def.grossAmountGr, vatRate);
  const vatKind =
    kind === "service"
      ? voucherVatKind({ kind: "service" })
      : voucherVatKind({ kind: "amount", voucherVatRate: vatRate, activeServiceVatRates: await activeServiceVatRates(tx, salonId) });

  const { row, code } = await insertWithFreshVoucherCode((codeHash) =>
    // Punkt zapisu: kolizja skrótu cofa tylko tę próbę, nie całą transakcję.
    tx.transaction(async (sp) => {
      const [inserted] = await sp
        .insert(vouchers)
        .values({
          ...(voucherId ? { id: voucherId } : {}),
          salonId,
          definitionId: def.id,
          kind,
          serviceId: kind === "service" ? def.serviceId : null,
          title: def.name,
          codeHash,
          vatKind,
          vatRate,
          netValueGr: price.netGr,
          initialValueGr: price.grossGr,
          balanceGr: price.grossGr,
          buyerName: input.buyerName,
          buyerEmail: input.buyerEmail,
          recipientName: input.recipientName ?? null,
          dedication: input.dedication ?? null,
          validityMonths: def.validityMonths,
        })
        .returning({ id: vouchers.id, orderedAt: vouchers.orderedAt });
      return inserted!;
    })
  );

  await insertEvent(tx, salonId, row.id, "issued", null, "pending_payment", actor);
  return {
    ok: true,
    voucherId: row.id,
    code,
    vatKind,
    initialValueGr: price.grossGr,
    title: def.name,
    validityMonths: def.validityMonths,
    orderedAt: row.orderedAt,
  };
}

/**
 * Wydaje bon z definicji salonu: stan `pending_payment`, pełne saldo, warunki (nazwa, kwoty,
 * stawka, rodzaj pod VAT, ważność w miesiącach) zapisane z chwili sprzedaży. Bon na usługę tylko
 * na aktywną usługę TEGO salonu (Ethan, warunek 1b pkt 1: services nie ma klucza (id, salon_id),
 * więc sprawdza aplikacja w tej samej transakcji co INSERT).
 *
 * Zamówienie kupującej (`actor.kind === "buyer"`): w tej samej transakcji warunki sprzedaży
 * (`voucherSaleState`: salon demo, moduł, dane sprzedawcy, numer BLIK; Ethan, warunek 1b-ii pkt 2)
 * i limity zamówień (`voucherOrderLimitReached`). Żadna trasa ich nie ominie.
 */
export function issueVoucher(salonId: string, input: IssueVoucherInput): Promise<IssueVoucherResult> {
  // Salon demo: odmowa przed transakcją i przed jakimkolwiek odczytem.
  if (input.actor.kind === "buyer" && isDemoSalon(salonId)) {
    return Promise.resolve({ ok: false, error: "demo_salon" });
  }
  return forSalon(salonId).raw(async (tx) => {
    let sale: { seller: VoucherSeller; blikPhone: string } | null = null;
    if (input.actor.kind === "buyer") {
      const state = await voucherSaleState(tx, salonId);
      if (!state.ok) return { ok: false, error: state.reason };
      sale = { seller: state.seller, blikPhone: state.blikPhone };
      if (await voucherOrderLimitReached(tx, salonId, input.buyerEmail)) return { ok: false, error: "rate_limited" };
    }

    const issued = await insertIssuedVoucher(tx, salonId, input, input.actor);
    if (!issued.ok) return issued;
    return { ...issued, sale };
  });
}

// ─── Zmiany bonu przez personel ───────────────────────────────────────────────

export type VoucherChangeError = "not_found" | "invalid_state";

interface LockedVoucher {
  status: string;
  validUntil: Date | null;
  /**
   * Ta sama data jako tekst ISO 8601 w UTC z mikrosekundami, sformatowany przez bazę: wartość
   * `previous_value` zdarzenia przedłużenia musi być równa `OLD.valid_until` co do mikrosekundy
   * (wyzwalacz, MHV09), a `Date` w JS ma tylko milisekundy.
   */
  validUntilText: string | null;
  vatKind: string;
}

/** Format daty z bazy do wartości zdarzenia (ISO 8601, UTC, mikrosekundy). */
const validUntilIsoSql = sql<string | null>`to_char(${vouchers.validUntil} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Bon salonu zablokowany do końca transakcji (FOR UPDATE) albo null. */
async function lockVoucher(tx: DbTx, salonId: string, voucherId: string): Promise<LockedVoucher | null> {
  const [row] = await tx
    .select({
      status: vouchers.status,
      validUntil: vouchers.validUntil,
      validUntilText: validUntilIsoSql,
      vatKind: vouchers.vatKind,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
    .limit(1)
    .for("update");
  return row ?? null;
}

export type MarkVoucherPaymentResult =
  | {
      ok: true;
      paymentMarkedAt: Date;
      validUntil: Date;
      /** Nowy kod bonu do PDF (jedyne miejsce, gdzie istnieje jawnie po wpłacie). */
      code: string;
    }
  | { ok: false; error: VoucherChangeError };

/**
 * Oznaczenie wpłaty (BLIK na telefon salonu, gotówka w salonie): bon `pending_payment` →
 * `active`, czas oznaczenia = czas transakcji, ważność = oznaczenie + ważność z chwili sprzedaży
 * (co najmniej 12 miesięcy; liczona od wpłaty, korzystniej dla kupującej, ocena prawna 3.2).
 * W tym samym UPDATE nowy kod bonu (skrót w bazie, kod w wyniku do PDF; MHV10 pozwala zmienić
 * skrót tylko tu). Kolizja skrótu cofa punkt zapisu i losuje kolejny kod.
 * Tylko raz: ponowne oznaczenie albo bon w innym stanie → `invalid_state`.
 */
export function markVoucherPayment(salonId: string, voucherId: string, actor: StaffActor): Promise<MarkVoucherPaymentResult> {
  return forSalon(salonId).raw((tx) => markPaidInTx(tx, salonId, voucherId, actor));
}

/** Oznaczenie wpłaty w transakcji wołającego (`markVoucherPayment`, `sellVoucherInSalon`). */
async function markPaidInTx(tx: DbTx, salonId: string, voucherId: string, actor: StaffActor): Promise<MarkVoucherPaymentResult> {
  const { row, code } = await insertWithFreshVoucherCode((codeHash) =>
    tx.transaction(async (sp) => {
      const [updated] = await sp
        .update(vouchers)
        .set({
          status: "active",
          paymentMarkedAt: sql`now()`,
          paymentMarkedBy: actor.userId,
          validUntil: sql`now() + make_interval(months => ${vouchers.validityMonths})`,
          codeHash,
        })
        .where(
          and(
            eq(vouchers.id, voucherId),
            eq(vouchers.salonId, salonId),
            eq(vouchers.status, "pending_payment"),
            isNull(vouchers.paymentMarkedAt)
          )
        )
        .returning({ paymentMarkedAt: vouchers.paymentMarkedAt, validUntil: vouchers.validUntil });
      return updated ?? null;
    })
  );
  if (!row) {
    const existing = await lockVoucher(tx, salonId, voucherId);
    return { ok: false, error: existing ? "invalid_state" : "not_found" };
  }
  await insertEvent(tx, salonId, voucherId, "payment_marked", "pending_payment", row.validUntil!.toISOString(), actor);
  return { ok: true, paymentMarkedAt: row.paymentMarkedAt!, validUntil: row.validUntil!, code };
}

// ─── Sprzedaż w salonie ───────────────────────────────────────────────────────

/** Imię i nazwisko kupującego w bonie sprzedanym w salonie bez danych kupującego. */
export const VOUCHER_IN_SALON_BUYER_NAME = "Sprzedaż w salonie";

export interface SellVoucherInSalonInput {
  definitionId: string;
  /** Opcjonalne: bez imienia i nazwiska bon dostaje `VOUCHER_IN_SALON_BUYER_NAME`. */
  buyerName?: string | null;
  /** Opcjonalny: bez adresu kupującego w bonie zapisuje się e-mail salonu (PDF do wydruku). */
  buyerEmail?: string | null;
  recipientName?: string | null;
  dedication?: string | null;
  /**
   * Klucz idempotencji z formularza panelu (UUID, jeden na jedną sprzedaż). Z nim id bonu jest
   * wyznaczone z (salon, konto, klucz): powtórzone żądanie zwraca bon sprzedany za pierwszym razem,
   * zamiast wydać drugi (`inSalonSaleVoucherId`).
   */
  requestKey?: string;
}

export type SellVoucherInSalonError =
  | "read_only"
  | "salon_not_found"
  | "module_disabled"
  | "seller_data_missing"
  /** Ten sam klucz idempotencji użyty wcześniej do sprzedaży innego bonu z oferty. */
  | "request_key_reused"
  | IssueFromDefinitionError;

export type SellVoucherInSalonResult =
  | {
      ok: true;
      /** Powtórzone żądanie: bon sprzedany wcześniej tym samym kluczem, bez kodu (kod jest tylko w pierwszym PDF). */
      replayed: true;
      voucherId: string;
      status: VoucherStatus;
      validUntil: Date | null;
      paymentMarkedAt: Date | null;
    }
  | {
      ok: true;
      replayed: false;
      voucherId: string;
      /** Kod do PDF (z oznaczenia wpłaty); jedyne miejsce, gdzie istnieje jawnie. */
      code: string;
      validUntil: Date;
      paymentMarkedAt: Date;
      title: string;
      initialValueGr: number;
      vatKind: VoucherVatKind;
      /** Adres zapisany w bonie: kupującego albo, gdy go nie podano, salonu. */
      buyerEmail: string;
      buyerEmailIsSalon: boolean;
    }
  | { ok: false; error: SellVoucherInSalonError };

/**
 * Sprzedaż bonu przy ladzie (zapłata gotówką albo kartą w salonie, poza aplikacją): bon od razu
 * opłacony i aktywny. Kwota, VAT, ważność i rodzaj jak w sprzedaży online (ta sama ścieżka wydania
 * z definicji), ważność liczona od chwili sprzedaży.
 *
 * Warunki: pełny dostęp salonu (nie tryb tylko do odczytu), moduł „Bony podarunkowe” włączony
 * i komplet danych sprzedawcy (`voucherSaleSalonChecks`). Numer BLIK, klauzula RODO salonu
 * i wyłącznik sprzedaży online NIE obowiązują: to nie sprzedaż na odległość. Salon demo sprzedaje
 * normalnie (prezentacja); e-maili z salonu demo i tak nie wysyła `sendEmail`.
 * Limitów zamówień online ta sprzedaż nie ma i do nich się nie liczy (zdarzenie `issued` z aktorem
 * personelu; tym też rejestr odróżnia sprzedaż w salonie od zamówienia kupującego).
 *
 * W jednej transakcji `forSalon`: INSERT oczekującego bonu ze zdarzeniem `issued`, potem oznaczenie
 * wpłaty z nowym kodem i zdarzeniem `payment_marked` (wyzwalacz przyjmuje bon tylko jako oczekujący).
 * Uprawnienie roli (`VOUCHER_PANEL_ROLES.sellInSalon`) sprawdza trasa przed wywołaniem.
 */
export async function sellVoucherInSalon(
  salonId: string,
  actor: StaffActor,
  input: SellVoucherInSalonInput
): Promise<SellVoucherInSalonResult> {
  if ((await readSalonWriteAccess(salonId)).mode !== "full") return { ok: false, error: "read_only" };
  const fixedId = input.requestKey ? inSalonSaleVoucherId(salonId, actor.userId, input.requestKey) : undefined;
  return forSalon(salonId).raw(async (tx): Promise<SellVoucherInSalonResult> => {
    if (fixedId) {
      // Dwa równoległe żądania z tym samym kluczem: drugie czeka na zatwierdzenie pierwszego
      // i widzi już jego bon (READ COMMITTED: każde zapytanie widzi zatwierdzone wiersze).
      await tx.execute(sql.raw("set local lock_timeout = '5s'"));
      await tx.execute(
        sql`select pg_advisory_xact_lock(${sql.raw(String(VOUCHER_SELL_REQUEST_LOCK_NAMESPACE))}, hashtext(${fixedId}))`
      );
      const [existing] = await tx
        .select({
          definitionId: vouchers.definitionId,
          status: vouchers.status,
          validUntil: vouchers.validUntil,
          paymentMarkedAt: vouchers.paymentMarkedAt,
        })
        .from(vouchers)
        .where(and(eq(vouchers.id, fixedId), eq(vouchers.salonId, salonId)))
        .limit(1);
      if (existing) {
        if (existing.definitionId !== input.definitionId) return { ok: false, error: "request_key_reused" };
        return {
          ok: true,
          replayed: true,
          voucherId: fixedId,
          status: existing.status as VoucherStatus,
          validUntil: existing.validUntil,
          paymentMarkedAt: existing.paymentMarkedAt,
        };
      }
    }

    const salon = await readVoucherSaleSalon(tx, salonId);
    if (!salon) return { ok: false, error: "salon_not_found" };
    // Pełny dostęp sprawdzony na początku funkcji; klauzula i tak nie obowiązuje przy ladzie.
    const checks = voucherSaleSalonChecks(salon, resolveNoticeFromRow(salonId, salon));
    if (!checks.ok) return { ok: false, error: checks.reason };
    if (checks.sellerFields.length > 0) return { ok: false, error: "seller_data_missing" };

    const buyerEmail = input.buyerEmail?.trim() || null;
    const storedEmail = buyerEmail ?? salon.email!.trim();
    // E-mail salonu poza granicami kolumny (CHECK 3..254): odmowa zamiast błędu bazy (recenzja Ethana, PR #770).
    if (storedEmail.length < 3 || storedEmail.length > VOUCHER_BUYER_EMAIL_MAX_LENGTH) {
      return { ok: false, error: "seller_data_missing" };
    }
    const issued = await insertIssuedVoucher(
      tx,
      salonId,
      {
        definitionId: input.definitionId,
        buyerName: input.buyerName?.trim() || VOUCHER_IN_SALON_BUYER_NAME,
        buyerEmail: storedEmail,
        recipientName: input.recipientName ?? null,
        dedication: input.dedication ?? null,
      },
      actor,
      fixedId
    );
    if (!issued.ok) return issued;

    const paid = await markPaidInTx(tx, salonId, issued.voucherId, actor);
    // Bon wstawiony przed chwilą w tej transakcji: odmowa oznaczenia to błąd programu, nie odmowa biznesowa.
    if (!paid.ok) throw new Error("Sprzedaż w salonie: nie udało się oznaczyć wpłaty nowego bonu");
    return {
      ok: true,
      replayed: false,
      voucherId: issued.voucherId,
      code: paid.code,
      validUntil: paid.validUntil,
      paymentMarkedAt: paid.paymentMarkedAt,
      title: issued.title,
      initialValueGr: issued.initialValueGr,
      vatKind: issued.vatKind,
      buyerEmail: storedEmail,
      buyerEmailIsSalon: buyerEmail === null,
    };
  });
}

/** Przestrzeń `pg_advisory_xact_lock(<przestrzeń>, hashtext(id bonu))` klucza idempotencji sprzedaży w salonie. */
const VOUCHER_SELL_REQUEST_LOCK_NAMESPACE = 730_302;

/**
 * Id bonu ze sprzedaży w salonie wyznaczone z klucza idempotencji: UUID (wersja 8, RFC 9562)
 * z SHA-256 salonu, konta personelu i klucza. To samo żądanie powtórzone (podwójne kliknięcie,
 * ponowienie po zerwanym połączeniu) trafia w ten sam klucz główny tabeli, więc drugi bon nie
 * powstanie bez względu na odstęp czasu. Inny salon albo inne konto z tym samym kluczem daje inne id.
 */
export function inSalonSaleVoucherId(salonId: string, userId: string, requestKey: string): string {
  const b = createHash("sha256").update(JSON.stringify(["myhelper/voucher-sell/v1", salonId, userId, requestKey]), "utf8").digest();
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = b.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Dzienny limit e-maili z PDF bonów sprzedanych w salonie, na salon (recenzje PR #770): w 24 h
 * kroczących najwyżej tyle zdarzeń `code_sent` dla bonów wydanych przez personel (wysyłka przy
 * sprzedaży i ponowne wysyłki). Po wyczerpaniu sprzedaż działa dalej, tylko bez e-maila.
 * Do tego zostaje limit na adres odbiorcy (`allowEmailToRecipient`).
 */
export const VOUCHER_IN_SALON_EMAIL_DAILY_LIMIT = 50;

export function inSalonSaleEmailLimitReached(salonId: string): Promise<boolean> {
  return forSalon(salonId).raw(async (tx) => {
    const rows = await tx
      .select({ id: voucherEvents.id })
      .from(voucherEvents)
      .where(
        and(
          eq(voucherEvents.salonId, salonId),
          eq(voucherEvents.kind, "code_sent"),
          gte(voucherEvents.createdAt, sql`now() - interval '24 hours'`),
          sql`exists (select 1 from voucher_events as issued_ev where issued_ev.salon_id = ${voucherEvents.salonId} and issued_ev.voucher_id = ${voucherEvents.voucherId} and issued_ev.kind = 'issued' and issued_ev.actor_kind = 'staff')`
        )
      )
      .limit(VOUCHER_IN_SALON_EMAIL_DAILY_LIMIT);
    return rows.length >= VOUCHER_IN_SALON_EMAIL_DAILY_LIMIT;
  });
}


/** Pochodzenie bonu przed ponowną wysyłką: kto go wydał i czy w bonie jest adres kupującego. */
export type VoucherResendOrigin =
  | { found: false }
  | { found: true; issuedByStaff: boolean; buyerEmailIsSalon: boolean };

/**
 * Odczyt przed ponowną wysyłką z panelu (recenzja Leo, PR #772). `issuedByStaff`: bon sprzedany
 * w salonie (zdarzenie `issued` z aktorem personelu), więc jego e-maile liczą się do dziennego
 * limitu salonu (`inSalonSaleEmailLimitReached`). `buyerEmailIsSalon`: bon sprzedany w salonie
 * bez adresu kupującego, w którym zapisano e-mail salonu (`sellVoucherInSalon`); ponowna wysyłka
 * poszłaby wtedy do salonu i unieważniła kod z wydrukowanego bonu. Rozpoznanie po obecnym adresie
 * salonu (bez względu na wielkość liter i spacje); po zmianie adresu salonu stary adres nie zostanie
 * rozpoznany. Bon innego salonu = `found: false`.
 */
export function readVoucherResendOrigin(salonId: string, voucherId: string): Promise<VoucherResendOrigin> {
  return forSalon(salonId).raw(async (tx): Promise<VoucherResendOrigin> => {
    const [row] = await tx
      .select({
        buyerEmail: vouchers.buyerEmail,
        issuedByStaff: sql<boolean>`exists (select 1 from ${voucherEvents} where ${voucherEvents.salonId} = ${vouchers.salonId} and ${voucherEvents.voucherId} = ${vouchers.id} and ${voucherEvents.kind} = 'issued' and ${voucherEvents.actorKind} = 'staff')`,
      })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
      .limit(1);
    if (!row) return { found: false };
    const issuedByStaff = row.issuedByStaff === true;
    if (!issuedByStaff) return { found: true, issuedByStaff, buyerEmailIsSalon: false };
    const [salon] = await tx.select({ email: salons.email }).from(salons).where(eq(salons.id, salonId)).limit(1);
    return { found: true, issuedByStaff, buyerEmailIsSalon: isSalonEmailOnVoucher(row.buyerEmail, salon?.email) };
  });
}

/** Stany, w których ważność wolno przedłużyć (przeterminowany wraca wtedy do `active`). */
const EXTENDABLE_STATUSES = ["active", "expired"] as const;

export type ExtendVoucherValidityError = VoucherChangeError | "invalid_date" | "not_later" | "not_in_future";

export type ExtendVoucherValidityResult =
  | { ok: true; previousValidUntil: Date; validUntil: Date; status: "active" | "expired" }
  | { ok: false; error: ExtendVoucherValidityError };

/**
 * Powód odmowy przedłużenia dla bonu, który istnieje (czysta funkcja; kolejność jak w opisie):
 * stan spoza `active`/`expired` → `invalid_state`; nowa data nie później niż obecna → `not_later`;
 * nowa data nie w przyszłości → `not_in_future` (przedłużenie w przeszłość nic nie daje).
 * null = przedłużenie dozwolone.
 */
export function extendValidityRefusal(
  current: { status: string; validUntil: Date | null },
  newValidUntil: Date,
  now: Date
): ExtendVoucherValidityError | null {
  if (!(EXTENDABLE_STATUSES as readonly string[]).includes(current.status) || current.validUntil === null) return "invalid_state";
  if (newValidUntil.getTime() <= current.validUntil.getTime()) return "not_later";
  if (newValidUntil.getTime() <= now.getTime()) return "not_in_future";
  return null;
}

/**
 * Przedłużenie ważności bonu (tylko na później; skrócenia baza nie przyjmie). Bon przeterminowany
 * wraca do `active`. Zdarzenie z poprzednią i nową datą zapisane przed zmianą (baza go wymaga, MHV09).
 */
export function extendVoucherValidity(
  salonId: string,
  voucherId: string,
  newValidUntil: Date,
  actor: StaffActor
): Promise<ExtendVoucherValidityResult> {
  if (!(newValidUntil instanceof Date) || Number.isNaN(newValidUntil.getTime())) {
    return Promise.resolve({ ok: false, error: "invalid_date" });
  }
  return forSalon(salonId).raw(async (tx) => {
    const current = await lockVoucher(tx, salonId, voucherId);
    if (!current) return { ok: false, error: "not_found" };
    // Czas transakcji z bazy (ten sam, którym wyzwalacz sprawdza przejście expired → active).
    const [clock] = (await tx.execute(
      sql`select (extract(epoch from now()) * 1000)::float8 as "nowMs"`
    )) as unknown as Array<{ nowMs: number | string }>;
    if (!clock) throw new Error("Przedłużenie ważności: brak czasu transakcji z bazy");
    const refusal = extendValidityRefusal(current, newValidUntil, new Date(Number(clock.nowMs)));
    if (refusal) return { ok: false, error: refusal };

    // Zdarzenie PRZED zmianą: wyzwalacz przepuszcza nową datę tylko ze zdarzeniem tej transakcji
    // (MHV09). Poprzednia data w postaci z bazy (mikrosekundy), nowa = dokładnie zapisywana.
    const previous = current.validUntil!;
    await insertEvent(
      tx,
      salonId,
      voucherId,
      "validity_extended",
      current.validUntilText,
      newValidUntil.toISOString(),
      actor
    );
    const [row] = await tx
      .update(vouchers)
      .set({
        validUntil: newValidUntil,
        status: sql`CASE WHEN ${vouchers.status} = 'expired' THEN 'active' ELSE ${vouchers.status} END`,
      })
      .where(
        and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId), inArray(vouchers.status, [...EXTENDABLE_STATUSES]))
      )
      .returning({ validUntil: vouchers.validUntil, status: vouchers.status });
    // Wiersz jest zablokowany od lockVoucher, więc brak wiersza tu oznacza błąd programu.
    if (!row) throw new Error("Przedłużenie ważności: zablokowany bon zniknął z transakcji");
    return { ok: true, previousValidUntil: previous, validUntil: row.validUntil!, status: row.status as "active" | "expired" };
  });
}

export type CorrectVoucherVatKindResult =
  | { ok: true; previousVatKind: VoucherVatKind; vatKind: VoucherVatKind }
  | { ok: false; error: VoucherChangeError | "unchanged" };

/**
 * Korekta rodzaju bonu pod VAT przez salon (rodzaj podajemy pomocniczo, ocena prawna 3.2).
 * Zdarzenie `vat_kind_corrected` idzie PRZED zmianą: wyzwalacz `vouchers_guard` przepuszcza
 * zmianę `vat_kind` tylko wtedy, gdy zdarzenie tej transakcji już jest.
 */
export function correctVoucherVatKind(
  salonId: string,
  voucherId: string,
  vatKind: VoucherVatKind,
  actor: StaffActor
): Promise<CorrectVoucherVatKindResult> {
  return forSalon(salonId).raw(async (tx) => {
    const current = await lockVoucher(tx, salonId, voucherId);
    if (!current) return { ok: false, error: "not_found" };
    const previousVatKind = current.vatKind as VoucherVatKind;
    if (previousVatKind === vatKind) return { ok: false, error: "unchanged" };

    await insertEvent(tx, salonId, voucherId, "vat_kind_corrected", previousVatKind, vatKind, actor);
    await tx
      .update(vouchers)
      .set({ vatKind })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)));
    return { ok: true, previousVatKind, vatKind };
  });
}

// ─── Anulowanie ───────────────────────────────────────────────────────────────

/** Stany, z których bon wolno anulować (odstąpienie, nieopłacone zamówienie). */
export const CANCELLABLE_STATUSES = ["pending_payment", "active"] as const;
export type CancellableStatus = (typeof CANCELLABLE_STATUSES)[number];

export type CancelVoucherResult =
  | { ok: true; previousStatus: CancellableStatus }
  | { ok: false; error: VoucherChangeError };

/**
 * Anulowanie bonu: zamówienie bez wpłaty (salon albo wygaśnięcie po 72 h przez system) albo bon
 * opłacony po odstąpieniu kupującej (pieniądze zwraca salon poza MyHelper). Zdarzenie
 * `cancelled` ze starym stanem idzie PRZED zmianą: wyzwalacz przepuszcza anulowanie tylko ze
 * zdarzeniem tej transakcji (MHV08). Stan `used`, `expired`, `cancelled` → `invalid_state`.
 *
 * `expectedStatus`: stan, który wołający widział (przycisk w panelu, wygasanie zamówień), sprawdzany
 * po zablokowaniu wiersza. Inny stan → `invalid_state`, bez zmiany: anulowanie zamówienia
 * oczekującego nie anuluje po cichu bonu opłaconego w międzyczasie (recenzja Ethana, PR #740, warunek 1).
 */
export function cancelVoucher(
  salonId: string,
  voucherId: string,
  actor: StaffActor | { kind: "system" },
  expectedStatus: CancellableStatus
): Promise<CancelVoucherResult> {
  return forSalon(salonId).raw(async (tx) => {
    const current = await lockVoucher(tx, salonId, voucherId);
    if (!current) return { ok: false, error: "not_found" };
    const previousStatus = current.status;
    // expectedStatus należy do CANCELLABLE_STATUSES (typ), więc ten warunek obejmuje też stany końcowe.
    if (previousStatus !== expectedStatus) return { ok: false, error: "invalid_state" };

    await insertEvent(tx, salonId, voucherId, "cancelled", previousStatus, "cancelled", actor);
    await tx
      .update(vouchers)
      .set({ status: "cancelled" })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)));
    return { ok: true, previousStatus: previousStatus as CancellableStatus };
  });
}

// ─── Ponowna wysyłka PDF: nowy kod i ślad wysyłki ────────────────────────────

export type ReissueVoucherCodeResult = { ok: true; code: string } | { ok: false; error: VoucherChangeError };

/**
 * Nowy kod bonu aktywnego do ponownej wysyłki PDF (e-mail z bonem nie wyszedł albo poszedł na zły
 * adres; recenzja Leo, PR #740, warunek dla części B). Kod jawnie istnieje tylko w chwili losowania,
 * a w bazie jest skrót, więc ponowna wysyłka zawsze oznacza nowy kod; stary przestaje działać.
 * Zdarzenie `code_reissued` (bez wartości) idzie PRZED zmianą: wyzwalacz przepuszcza nowy skrót na
 * bonie aktywnym tylko ze zdarzeniem tej transakcji (MHV10, migracja 0033). Inny stan niż `active`
 * → `invalid_state`.
 */
export function reissueVoucherCode(salonId: string, voucherId: string, actor: StaffActor): Promise<ReissueVoucherCodeResult> {
  return forSalon(salonId).raw(async (tx) => {
    const current = await lockVoucher(tx, salonId, voucherId);
    if (!current) return { ok: false, error: "not_found" };
    if (current.status !== "active") return { ok: false, error: "invalid_state" };

    await insertEvent(tx, salonId, voucherId, "code_reissued", null, null, actor);
    const { row, code } = await insertWithFreshVoucherCode((codeHash) =>
      tx.transaction(async (sp) => {
        const [updated] = await sp
          .update(vouchers)
          .set({ codeHash })
          .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId), eq(vouchers.status, "active")))
          .returning({ id: vouchers.id });
        return updated ?? null;
      })
    );
    // Wiersz jest zablokowany od lockVoucher, więc brak wiersza tu oznacza błąd programu.
    if (!row) throw new Error("Nowy kod bonu: zablokowany bon zniknął z transakcji");
    return { ok: true, code };
  });
}

export type RecordVoucherCodeSentResult =
  | { recorded: true }
  | { recorded: false; reason: VoucherChangeError | "code_superseded" };

/**
 * Ślad przyjęcia e-maila z PDF przez dostawcę (`code_sent`, bez wartości), w osobnej transakcji po
 * wysyłce. Panel porównuje go z czasem ostatniego kodu (`listVouchers`, pole `pdfSent`).
 *
 * Zdarzenie powstaje tylko wtedy, gdy wysłany kod jest nadal kodem bonu i bon jest nadal aktywny
 * (warunek Ethana, PR #742): po zablokowaniu wiersza skrót wysłanego kodu porównujemy ze skrótem
 * w bazie. Dwie nakładające się wysyłki (starsza kończy się później) albo anulowanie między
 * wydaniem kodu a wysyłką nie dają więc „wysłany” w panelu, gdy kupująca ma nieważny kod.
 * Porównanie skrótu, a nie czasu zdarzeń: `created_at` to początek transakcji, a transakcje
 * kodu czekają na siebie na blokadzie wiersza, więc kolejność czasów nie musi być kolejnością
 * zapisów. Kod nie trafia do bazy, logu ani wyniku.
 */
export function recordVoucherCodeSent(
  salonId: string,
  voucherId: string,
  actor: StaffActor | { kind: "system" },
  sentCode: string
): Promise<RecordVoucherCodeSentResult> {
  return forSalon(salonId).raw(async (tx) => {
    const [current] = await tx
      .select({ status: vouchers.status, codeHash: vouchers.codeHash })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
      .limit(1)
      .for("update");
    if (!current) return { recorded: false, reason: "not_found" };
    if (current.status !== "active") return { recorded: false, reason: "invalid_state" };
    if (current.codeHash !== hashVoucherCode(sentCode)) return { recorded: false, reason: "code_superseded" };
    await insertEvent(tx, salonId, voucherId, "code_sent", null, null, actor);
    return { recorded: true };
  });
}

// ─── Wygasanie nieopłaconych zamówień (cron) ─────────────────────────────────

/** Dane do e-maila o wygaśnięciu: bez tekstu z formularza (imion, dedykacji), tylko bon i salon. */
export interface ExpiredVoucherOrderNotice {
  title: string;
  initialValueGr: number;
  vatKind: VoucherVatKind;
  orderedAt: Date;
  buyerEmail: string;
  /** `legalName`: pełna nazwa firmy z `readSalonSellerLegalName`; null, gdy właścicielka wyczyściła pole po zamówieniu. */
  seller: { name: string; legalName: string | null; email: string | null; phone: string | null };
}

export type ExpireVoucherOrderResult =
  | { ok: true; notice: ExpiredVoucherOrderNotice }
  | { ok: false; error: VoucherChangeError };

/**
 * Wygaśnięcie zamówienia bez potwierdzonej wpłaty po `VOUCHER_ORDER_EXPIRY_HOURS` (72 h; ocena
 * prawna 3.2, informacja przed zamówieniem). Woła je cron `/api/cron/voucher-orders-expiry` dla
 * bonów z listy wyjścia systemowego `findExpiredVoucherOrders`.
 *
 * Warunek Ethana (PR #740 pkt 1, PR #742 pkt 2): stan `pending_payment` i wiek zamówienia są
 * sprawdzane w tej samej transakcji, po zablokowaniu wiersza (FOR UPDATE), zegarem bazy. Bon
 * opłacony albo anulowany od chwili odczytu listy → `invalid_state` bez zmiany. Zdarzenie
 * `cancelled` z aktorem `system` idzie przed zmianą stanu (MHV08).
 *
 * Wynik niesie dane do e-maila do kupującej z tej samej transakcji, w której zamówienie wygasło.
 */
export function expireVoucherOrder(salonId: string, voucherId: string): Promise<ExpireVoucherOrderResult> {
  return forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select({
        status: vouchers.status,
        due: sql<boolean>`${vouchers.orderedAt} < now() - make_interval(hours => ${VOUCHER_ORDER_EXPIRY_HOURS}::int)`,
        title: vouchers.title,
        initialValueGr: vouchers.initialValueGr,
        vatKind: vouchers.vatKind,
        orderedAt: vouchers.orderedAt,
        buyerEmail: vouchers.buyerEmail,
      })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
      .limit(1)
      .for("update");
    if (!row) return { ok: false, error: "not_found" };
    if (row.status !== "pending_payment" || row.due !== true) return { ok: false, error: "invalid_state" };

    await insertEvent(tx, salonId, voucherId, "cancelled", "pending_payment", "cancelled", { kind: "system" });
    await tx
      .update(vouchers)
      .set({ status: "cancelled" })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)));

    const [salon] = await tx
      .select({ name: salons.name, email: salons.email, phone: salons.phone, settingsJson: salons.settingsJson })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1);
    return {
      ok: true,
      notice: {
        title: row.title,
        initialValueGr: row.initialValueGr,
        vatKind: row.vatKind as VoucherVatKind,
        orderedAt: row.orderedAt,
        buyerEmail: row.buyerEmail,
        seller: {
          name: salon?.name.trim() ?? "",
          legalName: salon ? readSalonSellerLegalName(salon.settingsJson) : null,
          email: salon?.email?.trim() || null,
          phone: salon?.phone?.trim() || null,
        },
      },
    };
  });
}

/** Dane salonu na PDF bonu (ocena prawna 3.2: nazwa, pełna nazwa firmy, adres, NIP, e-mail; telefon, jeśli jest). */
export interface VoucherPdfSeller {
  name: string;
  legalName: string;
  address: string;
  nip: string;
  email: string;
  phone: string | null;
}

/** Bon aktywny z danymi do PDF i e-maila (dane kupującej tylko do wysyłki i treści bonu). */
export interface VoucherDeliveryData {
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  initialValueGr: number;
  vatKind: VoucherVatKind;
  validUntil: Date;
  buyerEmail: string;
  recipientName: string | null;
  dedication: string | null;
  seller: VoucherPdfSeller;
}

export type ReadVoucherDeliveryResult =
  | { ok: true; data: VoucherDeliveryData }
  | { ok: false; error: VoucherChangeError | "seller_data_missing" };

/**
 * Dane do PDF bonu aktywnego: bon, usługa (przy bonie na usługę) i dane salonu z chwili wysyłki.
 * Bez kompletu danych sprzedawcy (właścicielka usunęła NIP albo adres po sprzedaży) →
 * `seller_data_missing`: PDF bez danych sprzedawcy nie wychodzi, panel pokaże „nie wysłano”.
 */
export function readVoucherForDelivery(salonId: string, voucherId: string): Promise<ReadVoucherDeliveryResult> {
  return forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select({
        title: vouchers.title,
        kind: vouchers.kind,
        serviceName: services.name,
        initialValueGr: vouchers.initialValueGr,
        vatKind: vouchers.vatKind,
        status: vouchers.status,
        validUntil: vouchers.validUntil,
        buyerEmail: vouchers.buyerEmail,
        recipientName: vouchers.recipientName,
        dedication: vouchers.dedication,
      })
      .from(vouchers)
      .leftJoin(services, and(eq(services.id, vouchers.serviceId), eq(services.salonId, salonId)))
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
      .limit(1);
    if (!row) return { ok: false, error: "not_found" };
    if (row.status !== "active" || !row.validUntil) return { ok: false, error: "invalid_state" };

    const [salon] = await tx
      .select({ name: salons.name, address: salons.address, email: salons.email, phone: salons.phone, settingsJson: salons.settingsJson })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1);
    if (!salon) return { ok: false, error: "not_found" };
    if (missingVoucherSellerFields(salon).length > 0) return { ok: false, error: "seller_data_missing" };

    const kind = row.kind as VoucherKind;
    return {
      ok: true,
      data: {
        title: row.title,
        kind,
        serviceName: kind === "service" ? row.serviceName : null,
        initialValueGr: row.initialValueGr,
        vatKind: row.vatKind as VoucherVatKind,
        validUntil: row.validUntil,
        buyerEmail: row.buyerEmail,
        recipientName: row.recipientName,
        dedication: row.dedication,
        seller: {
          name: salon.name.trim(),
          legalName: readSalonSellerLegalName(salon.settingsJson)!,
          address: salon.address!.trim(),
          nip: readSalonNip(salon.settingsJson)!,
          email: salon.email!.trim(),
          phone: salon.phone?.trim() || null,
        },
      },
    };
  });
}

// ─── Lista zamówień do panelu ─────────────────────────────────────────────────

/** Ile bonów najwyżej zwraca lista panelu (najnowsze zamówienia pierwsze). */
export const VOUCHER_LIST_LIMIT = 200;

export interface VoucherListItem {
  id: string;
  title: string;
  kind: VoucherKind;
  status: VoucherStatus;
  vatKind: VoucherVatKind;
  vatRate: VoucherVatRate;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  buyerName: string;
  buyerEmail: string;
  recipientName: string | null;
  orderedAt: Date;
  paymentMarkedAt: Date | null;
  validUntil: Date | null;
  /**
   * Czy e-mail z PDF dla obecnego kodu przyjął dostawca: `true`/`false` dla bonu z kodem do PDF
   * (po oznaczeniu wpłaty), `null` przed wpłatą. `false` = panel pokazuje „Bon nie został wysłany”
   * i przycisk ponownej wysyłki.
   */
  pdfSent: boolean | null;
}

/** Ostatnie zdarzenie danego rodzaju tego bonu (podzapytanie listy). */
const lastEventAt = (kinds: readonly string[]) =>
  sql`(select max(e.created_at) from voucher_events e where e.voucher_id = ${vouchers.id} and e.salon_id = ${vouchers.salonId} and e.kind in (${sql.join(
    kinds.map((k) => sql`${k}`),
    sql`, `
  )}))`;

/**
 * Wysłany = ostatni `code_sent` nie wcześniej niż ostatni nowy kod (`payment_marked`, `code_reissued`);
 * `code_sent` powstaje w osobnej, późniejszej transakcji niż kod, więc równość czasu nie wystąpi.
 */
const pdfSentSql = sql<boolean | null>`case when ${lastEventAt(["payment_marked", "code_reissued"])} is null then null
  else coalesce(${lastEventAt(["code_sent"])} >= ${lastEventAt(["payment_marked", "code_reissued"])}, false) end`;

/**
 * Bony salonu do panelu: oczekujące na wpłatę i pozostałe, najnowsze zamówienia pierwsze, bez
 * skrótu kodu i bez dedykacji. W transakcji forSalon z jawnym filtrem po salonie.
 */
export async function listVouchers(salonId: string): Promise<VoucherListItem[]> {
  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .select({
        id: vouchers.id,
        title: vouchers.title,
        kind: vouchers.kind,
        status: vouchers.status,
        vatKind: vouchers.vatKind,
        vatRate: vouchers.vatRate,
        netValueGr: vouchers.netValueGr,
        initialValueGr: vouchers.initialValueGr,
        balanceGr: vouchers.balanceGr,
        buyerName: vouchers.buyerName,
        buyerEmail: vouchers.buyerEmail,
        recipientName: vouchers.recipientName,
        orderedAt: vouchers.orderedAt,
        paymentMarkedAt: vouchers.paymentMarkedAt,
        validUntil: vouchers.validUntil,
        pdfSent: pdfSentSql,
      })
      .from(vouchers)
      .where(eq(vouchers.salonId, salonId))
      .orderBy(desc(vouchers.orderedAt))
      .limit(VOUCHER_LIST_LIMIT)
  );
  // Rodzaj, stan, rodzaj pod VAT i stawkę pilnują CHECK-i tabeli.
  return rows.map((r) => ({
    ...r,
    kind: r.kind as VoucherKind,
    status: r.status as VoucherStatus,
    vatKind: r.vatKind as VoucherVatKind,
    vatRate: r.vatRate as VoucherVatRate,
  }));
}
