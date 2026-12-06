/**
 * Bony podarunkowe po stronie serwera (PR bony 1b-i): wydanie bonu, oznaczenie wpłaty,
 * przedłużenie ważności i korekta rodzaju pod VAT. Bez tras: woła je część 1b-ii (zamówienie
 * publiczne, panel) i część 2.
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
 * Kod bonu: jawnie istnieje tylko w wyniku `issueVoucher` (do PDF w 1b-ii). Nie trafia do
 * logów, Sentry, komunikatów błędów ani adresów URL; w bazie jest tylko skrót SHA-256.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { services, voucherDefinitions, voucherEvents, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { isActiveSalonService } from "@/lib/server/voucher-definitions";
import { newVoucherCode } from "@/lib/vouchers/code";
import type { VoucherEventKind, VoucherKind, VoucherVatKind, VoucherVatRate } from "@/lib/vouchers/constants";
import { voucherPrice } from "@/lib/vouchers/money";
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

export type IssueVoucherError = "definition_not_found" | "definition_inactive" | "service_not_available";

export type IssueVoucherResult =
  | {
      ok: true;
      voucherId: string;
      /** Kod do PDF w postaci do wydruku — jedyne miejsce, gdzie istnieje jawnie. */
      code: string;
      vatKind: VoucherVatKind;
      initialValueGr: number;
    }
  | { ok: false; error: IssueVoucherError };

/**
 * Wydaje bon z definicji salonu: stan `pending_payment`, pełne saldo, warunki (nazwa, kwoty,
 * stawka, rodzaj pod VAT, ważność w miesiącach) zapisane z chwili sprzedaży. Bon na usługę tylko
 * na aktywną usługę TEGO salonu (Ethan, warunek 1b pkt 1: services nie ma klucza (id, salon_id),
 * więc sprawdza aplikacja w tej samej transakcji co INSERT).
 */
export function issueVoucher(salonId: string, input: IssueVoucherInput): Promise<IssueVoucherResult> {
  return forSalon(salonId).raw(async (tx) => {
    const [def] = await tx
      .select({
        id: voucherDefinitions.id,
        kind: voucherDefinitions.kind,
        serviceId: voucherDefinitions.serviceId,
        name: voucherDefinitions.name,
        netAmountGr: voucherDefinitions.netAmountGr,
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

    const price = voucherPrice(def.netAmountGr, vatRate);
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
          .returning({ id: vouchers.id });
        return inserted!;
      })
    );

    await insertEvent(tx, salonId, row.id, "issued", null, "pending_payment", input.actor);
    return { ok: true, voucherId: row.id, code, vatKind, initialValueGr: price.grossGr };
  });
}

// ─── Zmiany bonu przez personel ───────────────────────────────────────────────

export type VoucherChangeError = "not_found" | "invalid_state";

interface LockedVoucher {
  status: string;
  validUntil: Date | null;
  vatKind: string;
}

/** Bon salonu zablokowany do końca transakcji (FOR UPDATE) albo null. */
async function lockVoucher(tx: DbTx, salonId: string, voucherId: string): Promise<LockedVoucher | null> {
  const [row] = await tx
    .select({ status: vouchers.status, validUntil: vouchers.validUntil, vatKind: vouchers.vatKind })
    .from(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.salonId, salonId)))
    .limit(1)
    .for("update");
  return row ?? null;
}

export type MarkVoucherPaymentResult =
  | { ok: true; paymentMarkedAt: Date; validUntil: Date }
  | { ok: false; error: VoucherChangeError };

/**
 * Oznaczenie wpłaty (BLIK na telefon salonu, gotówka w salonie): bon `pending_payment` →
 * `active`, czas oznaczenia = czas transakcji, ważność = oznaczenie + ważność z chwili sprzedaży
 * (co najmniej 12 miesięcy; liczona od wpłaty, korzystniej dla kupującej, ocena prawna 3.2).
 * Tylko raz: ponowne oznaczenie albo bon w innym stanie → `invalid_state`.
 */
export function markVoucherPayment(salonId: string, voucherId: string, actor: StaffActor): Promise<MarkVoucherPaymentResult> {
  return forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .update(vouchers)
      .set({
        status: "active",
        paymentMarkedAt: sql`now()`,
        paymentMarkedBy: actor.userId,
        validUntil: sql`now() + make_interval(months => ${vouchers.validityMonths})`,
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
    if (!row) {
      const existing = await lockVoucher(tx, salonId, voucherId);
      return { ok: false, error: existing ? "invalid_state" : "not_found" };
    }
    await insertEvent(tx, salonId, voucherId, "payment_marked", "pending_payment", row.validUntil!.toISOString(), actor);
    return { ok: true, paymentMarkedAt: row.paymentMarkedAt!, validUntil: row.validUntil! };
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
 * wraca do `active`. Zdarzenie z poprzednią i nową datą.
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
    const previous = current.validUntil!;
    await insertEvent(tx, salonId, voucherId, "validity_extended", previous.toISOString(), row.validUntil!.toISOString(), actor);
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
