/**
 * Strona i odwołanie z linku „Twoja wizyta” (`/w/<token>`, `POST /api/w/cancel`):
 * odczyt wizyty po tokenie, odwołanie z powiadomieniem salonu, limity i log.
 *
 * Kolejność: flaga → kształt tokenu → skrót → `resolveVisitToken` (pula
 * systemowa, tylko odczyt, zwraca salon) → odczyt wizyty i salonu przez
 * `forSalon(salonId)` z jawnym `eq(salonId)`. Token nieistniejący, wygasły,
 * unieważniony, wizyta w stanie końcowym i wyłączona flaga dają ten sam wynik
 * `invalid` — strona i trasa pokazują wtedy jeden tekst, bez nazwy salonu.
 *
 * Do odpowiedzi trafia wyłącznie whitelista pól: termin, czas trwania, salon
 * (nazwa, adres, telefon, link do strony), status i — tylko za bramką zadatków
 * — zadatek. Nigdy usługa, pracownik, dane klientki ani ceny.
 *
 * Log: zdarzenia z zamkniętej listy, id wizyty i salonu tylko przy ważnym
 * tokenie, przy `invalid` sam licznik. Nigdy token, skrót, IP, telefon, BLIK.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { blikTransferTitle } from "@/lib/blik-transfer-title";
import { confirmVisitConsentsInTx, hasPendingVisitConsent } from "@/lib/consents/registry";
import { isConsentRegistryOn, isDepositEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { sendPushNotification } from "@/lib/push";
import { createRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { salonLinkForSms } from "@/lib/salon-phone-sms";
import { isOnlineBookingOpen, salonFullAccessEndedAt } from "@/lib/salon-write-access";
import {
  appointmentAccessTokens,
  appointments,
  clients,
  employees,
  notifications,
  salons,
  services,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { resolveVisitToken } from "@/lib/server/system";
import {
  VISIT_LINK_ACTIVE_STATUSES,
  hashVisitToken,
  isVisitCancellableAt,
  isVisitLinkEnabled,
  isVisitLinkUsable,
  isVisitTokenFormat,
  logVisitLinkEvent,
  revokeVisitTokensInTx,
} from "@/lib/visit-link";

export { logVisitLinkEvent, type VisitLinkEvent } from "@/lib/visit-link";
import { notifyWaitingList } from "@/lib/waiting-list";

/** Jedyny tekst dla każdego nieaktywnego linku (bez nazwy salonu). */
export const VISIT_LINK_INVALID_MESSAGE = "Ten link już nie działa. Skontaktuj się z salonem.";
export const VISIT_LINK_INVALID_CODE = "VISIT_LINK_INVALID";
export const VISIT_LINK_RATE_LIMIT_MESSAGE = "Zbyt wiele prób. Spróbuj ponownie później.";

/** Podgląd `/w/<token>`: 30 na minutę na IP. */
export const visitViewRateLimit = createRateLimit({ interval: 60_000, limit: 30, prefix: "visit-view" });
/** Nieudane tokeny: 10 na godzinę na IP, potem 429 na `/w/` i `/api/w/cancel` do końca okna. */
export const visitInvalidRateLimit = createRateLimit({ interval: 3_600_000, limit: 10, prefix: "visit-invalid" });

/**
 * Czy IP wyczerpało limit nieudanych tokenów. Tylko odczyt licznika — liczy
 * `recordVisitLinkFailure`.
 */
export async function isVisitLinkIpBlocked(ip: string): Promise<{ blocked: boolean; retryAfterS: number }> {
  const peek = await visitInvalidRateLimit.peekAsync(ip);
  return { blocked: !peek.success, retryAfterS: Math.max(1, Math.ceil(peek.reset / 1000)) };
}

/** Liczy nieudany token dla IP; `blocked`, gdy to była próba ponad limit. */
export async function recordVisitLinkFailure(ip: string): Promise<{ blocked: boolean; retryAfterS: number }> {
  const result = await visitInvalidRateLimit.checkAsync(ip);
  logVisitLinkEvent("invalid", { count: 1 });
  return { blocked: !result.success, retryAfterS: Math.max(1, Math.ceil(result.reset / 1000)) };
}

export type VisitDepositView = {
  amount: number;
  paid: boolean;
  /** Dane przelewu BLIK: tylko przy niewpłaconym zadatku i aktualnym numerze salonu. */
  blik: { phone: string; recipient: string; title: string } | null;
};

/** Whitelista pól pokazywanych pod linkiem. */
export type VisitView = {
  startTime: Date;
  endTime: Date;
  durationMinutes: number;
  status: "scheduled" | "in_progress" | "after";
  canCancel: boolean;
  salon: { name: string; address: string | null; phone: string | null; link: string | null };
  /** Null przy wyłączonych zadatkach albo wizycie bez zadatku. */
  deposit: VisitDepositView | null;
};

type ResolvedToken = {
  tokenId: string;
  appointmentId: string;
  salonId: string;
  source: string;
};

export type VisitLinkLookup = { kind: "invalid" } | { kind: "ok"; view: VisitView; target: ResolvedToken };

/** Niepusty napis albo null — `settingsJson` może mieć dowolny kształt. */
function nonEmptyString(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() !== "" ? raw : null;
}

function hasBlikConsent(raw: unknown): boolean {
  return typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Date.parse(raw));
}

/** Wiersz tokenu dla tokenu z adresu albo treści; null dla każdego nieaktywnego przypadku przed odczytem wizyty. */
async function resolveToken(token: unknown): Promise<(ResolvedToken & { expiresAt: Date; revokedAt: Date | null }) | null> {
  if (!isVisitLinkEnabled() || !isVisitTokenFormat(token)) return null;
  const target = await resolveVisitToken(hashVisitToken(token));
  if (!target || target.revokedAt) return null;
  return target;
}

async function depositView(
  salonId: string,
  row: {
    depositAmount: string | null;
    depositPaid: boolean | null;
    appointmentId: string;
    createdAt: Date;
    salonName: string;
    blikPhone: unknown;
    blikConsentAt: unknown;
  }
): Promise<VisitDepositView | null> {
  if (!isDepositEnabled()) return null;
  const amount = row.depositAmount ? parseFloat(row.depositAmount) : 0;
  if (!(amount > 0)) return null;
  const paid = row.depositPaid === true;
  if (paid) return { amount, paid, blik: null };

  const phone = nonEmptyString(row.blikPhone);
  if (!phone || !hasBlikConsent(row.blikConsentAt)) return { amount, paid, blik: null };
  // Tryb tylko do odczytu: dane BLIK tylko przy wizytach umówionych przed
  // końcem pełnego dostępu (spójnie z wyjątkiem A1).
  if (!(await isOnlineBookingOpen(salonId))) {
    const endedAt = await salonFullAccessEndedAt(salonId);
    if (!endedAt || row.createdAt.getTime() >= endedAt.getTime()) return { amount, paid, blik: null };
  }
  return { amount, paid, blik: { phone, recipient: row.salonName, title: blikTransferTitle(row.appointmentId) } };
}

/**
 * Wizyta pod linkiem albo `invalid`. GET niczego nie zmienia (bot podglądu
 * linku nie zużywa tokenu).
 */
export async function lookupVisitLink(token: unknown, now: Date = new Date()): Promise<VisitLinkLookup> {
  const target = await resolveToken(token);
  if (!target) return { kind: "invalid" };
  const { salonId, appointmentId } = target;

  // salons: tabela nadrzędna — filtr jawny po id = salon z wiersza tokenu (#193).
  const [row] = await forSalon(salonId).raw((tx) =>
    tx
      .select({
        appointmentId: appointments.id,
        status: appointments.status,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        depositAmount: appointments.depositAmount,
        depositPaid: appointments.depositPaid,
        createdAt: appointments.createdAt,
        salonName: salons.name,
        salonAddress: salons.address,
        salonPhone: salons.phone,
        salonSlug: salons.slug,
        blikPhone: sql<unknown>`${salons.settingsJson} -> 'deposits' -> 'blikPhone'`,
        blikConsentAt: sql<unknown>`${salons.settingsJson} -> 'deposits' -> 'blikConsentAt'`,
      })
      .from(appointments)
      .innerJoin(salons, eq(salons.id, appointments.salonId))
      .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
      .limit(1)
  );
  if (
    !row ||
    !isVisitLinkUsable(
      { expiresAt: target.expiresAt, revokedAt: target.revokedAt, appointmentStatus: row.status, appointmentEnd: row.endTime },
      now
    )
  ) {
    return { kind: "invalid" };
  }

  const started = now.getTime() >= row.startTime.getTime();
  const ended = now.getTime() >= row.endTime.getTime();
  const view: VisitView = {
    startTime: row.startTime,
    endTime: row.endTime,
    durationMinutes: Math.max(0, Math.round((row.endTime.getTime() - row.startTime.getTime()) / 60_000)),
    status: ended ? "after" : started ? "in_progress" : "scheduled",
    canCancel: isVisitCancellableAt(row.startTime, now),
    salon: {
      name: row.salonName,
      address: row.salonAddress,
      phone: row.salonPhone,
      link: salonLinkForSms(row.salonSlug),
    },
    deposit: await depositView(salonId, row),
  };
  return {
    kind: "ok",
    view,
    target: { tokenId: target.tokenId, appointmentId, salonId, source: target.source },
  };
}

/** Źródło odwołania w powiadomieniu salonu (decyzja 3 specyfikacji). */
export function visitCancelSourceText(source: string): string {
  return source === "booking" ? "odwołano przez link z rezerwacji online" : "odwołano przez link z SMS-a";
}

export type VisitCancelResult =
  | { kind: "invalid" }
  | { kind: "started" }
  | { kind: "cancelled"; depositPaid: boolean; appointmentId: string; salonId: string; tokenId: string };

/**
 * Odwołanie wizyty z linku. W jednej transakcji salonu: blokada wizyty,
 * potem blokada wiersza tokenu (aktywny) — kolejność jak we wszystkich
 * ścieżkach zmiany statusu (najpierw wizyta, potem tokeny), ponowiony warunek stanu i ważności,
 * zmiana statusu, unieważnienie wszystkich tokenów wizyty i wiersz
 * powiadomienia salonu (`notifications`, typ `system`) ze źródłem. Dwa
 * równoległe odwołania: drugie czeka na blokadę wizyty, potem widzi
 * wizytę odwołaną albo token unieważniony → `invalid`.
 *
 * Po zatwierdzeniu (best-effort, błąd nie cofa odwołania): push do
 * właściciela i powiadomienie listy oczekujących przy otwartych rezerwacjach.
 */
export async function cancelVisitByToken(token: unknown, now: Date = new Date()): Promise<VisitCancelResult> {
  const target = await resolveToken(token);
  if (!target) return { kind: "invalid" };
  const { salonId, appointmentId, tokenId, source } = target;
  const sourceText = visitCancelSourceText(source);

  const outcome = await forSalon(salonId).raw(async (tx) => {
    const [current] = await tx
      .select({
        status: appointments.status,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        depositAmount: appointments.depositAmount,
        depositPaid: appointments.depositPaid,
        clientId: appointments.clientId,
        serviceId: appointments.serviceId,
        employeeId: appointments.employeeId,
        guestName: appointments.guestName,
      })
      .from(appointments)
      .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
      .for("update");
    if (!current) return { kind: "invalid" as const };

    // Blokada tokenu dopiero po blokadzie wizyty — ta sama kolejność co
    // wydanie, odwołanie przez salon, zakończenie i „Nie przyszedł”
    // (najpierw wizyta, potem tokeny), więc bez zakleszczenia (40P01).
    const [tokenRow] = await tx
      .select({ id: appointmentAccessTokens.id, expiresAt: appointmentAccessTokens.expiresAt })
      .from(appointmentAccessTokens)
      .where(
        and(
          eq(appointmentAccessTokens.id, tokenId),
          eq(appointmentAccessTokens.salonId, salonId),
          isNull(appointmentAccessTokens.revokedAt)
        )
      )
      .for("update");
    if (!tokenRow) return { kind: "invalid" as const };

    if (
      !isVisitLinkUsable(
        { expiresAt: tokenRow.expiresAt, revokedAt: null, appointmentStatus: current.status, appointmentEnd: current.endTime },
        now
      )
    ) {
      return { kind: "invalid" as const };
    }
    if (!isVisitCancellableAt(current.startTime, now)) return { kind: "started" as const };

    const [cancelled] = await tx
      .update(appointments)
      .set({ status: "cancelled", updatedAt: now })
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.salonId, salonId),
          inArray(appointments.status, [...VISIT_LINK_ACTIVE_STATUSES])
        )
      )
      .returning({ id: appointments.id });
    if (!cancelled) return { kind: "invalid" as const };

    await revokeVisitTokensInTx(tx, salonId, appointmentId, "cancelled", now);

    // Dane do powiadomienia salonu i listy oczekujących: imię klientki (dane
    // salonu, w panelu salonu), bez usługi w treści powiadomienia.
    const [details] = await tx
      .select({
        clientFirstName: clients.firstName,
        clientLastName: clients.lastName,
        serviceName: services.name,
        employeeFirstName: employees.firstName,
        employeeLastName: employees.lastName,
        salonName: salons.name,
        ownerId: salons.ownerId,
      })
      .from(salons)
      .leftJoin(clients, and(eq(clients.id, current.clientId ?? sql`null`), eq(clients.salonId, salonId)))
      .leftJoin(services, and(eq(services.id, current.serviceId ?? sql`null`), eq(services.salonId, salonId)))
      .leftJoin(employees, and(eq(employees.id, current.employeeId), eq(employees.salonId, salonId)))
      .where(eq(salons.id, salonId))
      .limit(1);

    const who =
      [details?.clientFirstName, details?.clientLastName].filter(Boolean).join(" ").trim() ||
      current.guestName?.trim() ||
      "Klientka";
    const when = `${formatSalonDate(current.startTime, { weekday: "long", day: "numeric", month: "long" })}, godz. ${formatSalonTime(current.startTime)}`;
    await tx.insert(notifications).values({
      salonId,
      clientId: current.clientId,
      type: "system",
      message: `Wizyta odwołana: ${who}, ${when} — ${sourceText}. Oddzwoń, jeśli trzeba.`,
      status: "sent",
      sentAt: now,
    });

    return { kind: "cancelled" as const, current, details: details ?? null, when };
  });

  if (outcome.kind !== "cancelled") return { kind: outcome.kind };

  const { current, details, when } = outcome;
  logVisitLinkEvent("cancel", { appointmentId, salonId, tokenId });

  if (details?.ownerId) {
    try {
      await sendPushNotification(details.ownerId, {
        title: "Wizyta odwołana",
        body: `${when} — ${sourceText}.`,
        tag: `visit-link-cancel-${appointmentId}`,
        data: { url: `/dashboard/appointments/${appointmentId}` },
        salonId,
      });
    } catch (error) {
      logger.warn("[VisitLink] Owner push failed", { appointmentId, ...toErrorIdentity(error) });
    }
  }

  try {
    if (await isOnlineBookingOpen(salonId)) {
      const result = await notifyWaitingList({
        salonId,
        serviceId: current.serviceId,
        employeeId: current.employeeId,
        startTime: current.startTime,
        endTime: current.endTime,
        serviceName: details?.serviceName || "Wizyta",
        employeeName:
          [details?.employeeFirstName, details?.employeeLastName].filter(Boolean).join(" ") || "Pracownik",
        salonName: details?.salonName || "Salon",
      });
      const { notified, smsCount, pushCount, errors } = result;
      logger.info("[VisitLink] Waiting list notification result", { notified, smsCount, pushCount, errors });
    }
  } catch (error) {
    logger.error("[VisitLink] Failed to notify waiting list", { ...toErrorIdentity(error) });
  }

  const hasDeposit = !!current.depositAmount && parseFloat(current.depositAmount) > 0;
  return {
    kind: "cancelled",
    depositPaid: hasDeposit && current.depositPaid === true,
    appointmentId,
    salonId,
    tokenId,
  };
}

/**
 * Czy link wizyty może potwierdzić zgodę na wiadomości o wolnych terminach.
 * Wyłącznie link wysłany przez salon (`panel`: SMS z telefonu salonu na numer
 * klienta). Link `booking` pokazuje ekran po rezerwacji online osobie, która
 * rezerwowała — przy cudzym numerze to nie jest właściciel numeru, więc taki
 * link niczego nie potwierdza.
 */
export function visitTokenConfirmsConsent(source: string): boolean {
  return source === "panel";
}

/** Czy strona „Twoja wizyta” ma pokazać przycisk potwierdzenia zgody (sam odczyt). */
export async function visitConsentPending(target: { salonId: string; appointmentId: string; source: string }): Promise<boolean> {
  if (!isConsentRegistryOn() || !visitTokenConfirmsConsent(target.source)) return false;
  return hasPendingVisitConsent(target.salonId, target.appointmentId);
}

export type VisitConsentResult = { kind: "invalid" } | { kind: "none" } | { kind: "confirmed"; count: number };

/**
 * Potwierdzenie zgody przyciskiem na stronie „Twoja wizyta” (`POST /api/w/consent`).
 * Nieaktywny link albo wyłączony rejestr = `invalid`; link z rezerwacji online
 * albo brak zgody czekającej na potwierdzenie = `none`.
 */
export async function confirmVisitConsentByToken(token: unknown, now: Date = new Date()): Promise<VisitConsentResult> {
  if (!isConsentRegistryOn()) return { kind: "invalid" };
  const lookup = await lookupVisitLink(token, now);
  if (lookup.kind === "invalid") return { kind: "invalid" };
  const { salonId, appointmentId, source, tokenId } = lookup.target;
  if (!visitTokenConfirmsConsent(source)) return { kind: "none" };
  const count = await forSalon(salonId).raw((tx) => confirmVisitConsentsInTx(tx, salonId, appointmentId, now));
  if (count > 0) logVisitLinkEvent("consent_confirm", { appointmentId, salonId, tokenId, count });
  return count > 0 ? { kind: "confirmed", count } : { kind: "none" };
}
