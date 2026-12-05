/**
 * Link „Twoja wizyta” (`/w/<token>`): klientka bez konta widzi termin wizyty
 * i może ją odwołać. Moduł serwerowy: flaga, token, skrót, ważność, wydanie
 * i unieważnienie w transakcji salonu.
 *
 * Token: 128 losowych bitów z generatora kryptograficznego, base64url, 22 znaki.
 * W bazie (`appointment_access_tokens`) leży wyłącznie skrót SHA-256 (hex).
 * Tokenu, skrótu, IP ani telefonu nie logujemy.
 *
 * Ważność liczona przy odczycie (nie zapisywana przy zmianie wizyty):
 * token działa, gdy nie jest unieważniony, chwila odczytu jest przed
 * min(expires_at, koniec wizyty + 24 h), a wizyta ma status scheduled albo
 * confirmed. Dzięki temu wizyta przeniesiona liczy ważność od nowego końca,
 * a zmiana statusu ścieżką bez jawnego unieważnienia (np. webhook, cron)
 * i tak wyłącza link.
 *
 * Flaga `VISIT_LINK_ENABLED` (domyślnie wyłączona): przy wyłączonej nic tu
 * nie dotyka bazy — wydanie zwraca null, unieważnienie nic nie robi.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { appointmentAccessTokens, appointments, type VISIT_LINK_REVOKED_REASONS } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { isSmsLinkOrigin } from "@/lib/salon-phone-sms";

export type VisitLinkEvent =
  | "view"
  | "cancel"
  | "consent_confirm"
  | "invalid"
  | "rate_limited"
  | "issued_panel"
  | "issued_booking"
  | "revoked"
  | "purged";

/**
 * Wpis logu linku. Pola tylko z tej listy: id wizyty, salonu i wiersza tokenu
 * (przy ważnym tokenie), powód z zamkniętej listy, licznik.
 */
export function logVisitLinkEvent(
  event: VisitLinkEvent,
  fields: { appointmentId?: string; salonId?: string; tokenId?: string; reason?: string; count?: number } = {}
): void {
  logger.info("[VisitLink] event", { event, ...fields });
}

/** Czy linki „Twoja wizyta” są włączone (env `VISIT_LINK_ENABLED=true`). */
export function isVisitLinkEnabled(): boolean {
  return process.env.VISIT_LINK_ENABLED === "true";
}

/** Token w adresie: dokładnie 22 znaki base64url (16 bajtów). */
export const VISIT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** Najdłuższa ważność od wydania. */
export const VISIT_LINK_MAX_TTL_MS = 90 * 24 * 60 * 60_000;
/** Link działa jeszcze tyle po końcu wizyty. */
export const VISIT_LINK_AFTER_VISIT_MS = 24 * 60 * 60_000;
/**
 * Najwięcej aktywnych tokenów z panelu (`source = panel`) na wizytę; kolejne
 * wydanie z panelu unieważnia najstarszy token z panelu. Token z rezerwacji
 * online (`booking`, jeden na wizytę) nie wlicza się do limitu i nigdy nie
 * jest wypierany — dla gościa to jedyna droga samodzielnego odwołania.
 */
export const VISIT_LINK_MAX_ACTIVE = 5;
/** Statusy, przy których link działa. */
export const VISIT_LINK_ACTIVE_STATUSES = ["scheduled", "confirmed"] as const;

export type VisitLinkSource = "panel" | "booking";
export type VisitLinkRevokedReason = (typeof VISIT_LINK_REVOKED_REASONS)[number];

/** Nowy token (22 znaki base64url). */
export function generateVisitToken(): string {
  return randomBytes(16).toString("base64url");
}

/** Skrót tokenu zapisywany w bazie (SHA-256, hex). */
export function hashVisitToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Czy napis ma kształt tokenu (przed jakimkolwiek odczytem bazy). */
export function isVisitTokenFormat(value: unknown): value is string {
  return typeof value === "string" && VISIT_TOKEN_PATTERN.test(value);
}

/**
 * Pełny adres linku z naszej domeny (`NEXT_PUBLIC_APP_URL` + `/w/<token>`)
 * albo null, gdy adres aplikacji nie nadaje się do linku w SMS (ta sama
 * reguła co link do strony salonu).
 */
export function visitLinkUrl(token: string): string | null {
  if (!isVisitTokenFormat(token)) return null;
  const origin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  if (!isSmsLinkOrigin(origin)) return null;
  return `${origin}/w/${token}`;
}

/** Koniec ważności: min(expires_at, koniec wizyty + 24 h). */
export function visitLinkEffectiveExpiry(expiresAt: Date, appointmentEnd: Date): Date {
  const afterVisit = appointmentEnd.getTime() + VISIT_LINK_AFTER_VISIT_MS;
  return new Date(Math.min(expiresAt.getTime(), afterVisit));
}

export interface VisitLinkState {
  expiresAt: Date;
  revokedAt: Date | null;
  appointmentStatus: string | null;
  appointmentEnd: Date;
}

/** Czy link działa w chwili `now` (ważność liczona przy odczycie). */
export function isVisitLinkUsable(state: VisitLinkState, now: Date = new Date()): boolean {
  if (state.revokedAt) return false;
  if (!(VISIT_LINK_ACTIVE_STATUSES as readonly string[]).includes(state.appointmentStatus ?? "")) return false;
  return now.getTime() < visitLinkEffectiveExpiry(state.expiresAt, state.appointmentEnd).getTime();
}

/** Wizyta jeszcze się nie zaczęła — tylko wtedy klientka może ją odwołać. */
export function isVisitCancellableAt(startTime: Date, now: Date = new Date()): boolean {
  return now.getTime() < startTime.getTime();
}

export type IssuedVisitToken = { token: string; tokenId: string; url: string | null };

/**
 * Wydaje token wizyty w transakcji salonu (`forSalon(salonId).raw`, kontekst
 * RLS) i zwraca token (jedyne miejsce, gdzie istnieje jawnie). Null, gdy flaga
 * jest wyłączona albo wizyta nie ma statusu, przy którym link działa.
 *
 * Blokuje wiersz wizyty (`FOR UPDATE`), więc równoległe wydania tej samej
 * wizyty idą po kolei i limit `VISIT_LINK_MAX_ACTIVE` się nie rozjeżdża.
 * Limit dotyczy wyłącznie tokenów z panelu: przy wydaniu `panel` nadwyżkę
 * (najstarsze aktywne tokeny `panel`) unieważnia z powodem `superseded`;
 * token `booking` nie jest liczony ani wypierany.
 *
 * Aktywne liczone po `expires_at > now` (nie po ważności efektywnej): po
 * końcu wizyty status i tak nie pozwala wydać tokenu, więc różnica nie ma
 * skutków.
 */
export async function issueVisitTokenInTx(
  tx: DbTx,
  input: { salonId: string; appointmentId: string; source: VisitLinkSource; now?: Date }
): Promise<IssuedVisitToken | null> {
  if (!isVisitLinkEnabled()) return null;
  const { salonId, appointmentId, source } = input;
  const now = input.now ?? new Date();

  const [appointment] = await tx
    .select({ status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
    .for("update");
  if (!appointment || !(VISIT_LINK_ACTIVE_STATUSES as readonly string[]).includes(appointment.status ?? "")) {
    return null;
  }

  const token = generateVisitToken();
  const [row] = await tx
    .insert(appointmentAccessTokens)
    .values({
      salonId,
      appointmentId,
      tokenHash: hashVisitToken(token),
      source,
      createdAt: now,
      expiresAt: new Date(now.getTime() + VISIT_LINK_MAX_TTL_MS),
    })
    .returning({ id: appointmentAccessTokens.id });
  if (!row) return null;
  if (source !== "panel") return { token, tokenId: row.id, url: visitLinkUrl(token) };

  const active = await tx
    .select({ id: appointmentAccessTokens.id })
    .from(appointmentAccessTokens)
    .where(
      and(
        eq(appointmentAccessTokens.appointmentId, appointmentId),
        eq(appointmentAccessTokens.salonId, salonId),
        eq(appointmentAccessTokens.source, "panel"),
        isNull(appointmentAccessTokens.revokedAt),
        gt(appointmentAccessTokens.expiresAt, now)
      )
    )
    .orderBy(asc(appointmentAccessTokens.createdAt), asc(appointmentAccessTokens.id));
  const surplus = active.filter((t) => t.id !== row.id).slice(0, Math.max(0, active.length - VISIT_LINK_MAX_ACTIVE));
  if (surplus.length > 0) {
    await tx
      .update(appointmentAccessTokens)
      .set({ revokedAt: now, revokedReason: "superseded" })
      .where(
        and(
          eq(appointmentAccessTokens.salonId, salonId),
          inArray(
            appointmentAccessTokens.id,
            surplus.map((t) => t.id)
          ),
          eq(appointmentAccessTokens.source, "panel"),
          isNull(appointmentAccessTokens.revokedAt)
        )
      );
  }

  return { token, tokenId: row.id, url: visitLinkUrl(token) };
}

/**
 * Wynik wydania linku przy rezerwacji online (sposób B): `null` przy
 * wyłączonej fladze (odpowiedź bez pola `visitLink`), `{ url: null }` przy
 * błędzie wydania (rezerwacja zostaje, ekran pokazuje kontakt z salonem).
 */
export type BookingVisitLink = { url: string | null; tokenId: string | null } | null;

/**
 * Sposób B: jeden token `source = booking` w transakcji tworzenia rezerwacji
 * online. Wydanie w punkcie zapisu (`tx.transaction` = SAVEPOINT): błąd
 * wydania wycofuje tylko punkt zapisu, a rezerwacja w transakcji zewnętrznej
 * zostaje. Przy wyłączonej fladze zero zapytań i wynik `null`.
 */
export async function issueBookingVisitLinkInTx(
  tx: DbTx,
  input: { salonId: string; appointmentId: string }
): Promise<BookingVisitLink> {
  if (!isVisitLinkEnabled()) return null;
  try {
    const issued = await tx.transaction((sp) =>
      issueVisitTokenInTx(sp, { ...input, source: "booking" })
    );
    return { url: issued?.url ?? null, tokenId: issued?.tokenId ?? null };
  } catch (error) {
    logger.warn("[VisitLink] Booking link not issued", {
      appointmentId: input.appointmentId,
      salonId: input.salonId,
      ...toErrorIdentity(error),
    });
    return { url: null, tokenId: null };
  }
}

/**
 * Unieważnia wszystkie aktywne tokeny wizyty w transakcji salonu, w tej samej
 * transakcji co zmiana statusu. Przy wyłączonej fladze nic nie robi (zero
 * zapytań) — wtedy link i tak nie działa, a status wizyty wyłącza go przy
 * odczycie. Zwraca liczbę unieważnionych.
 */
export async function revokeVisitTokensInTx(
  tx: DbTx,
  salonId: string,
  appointmentId: string,
  reason: VisitLinkRevokedReason,
  now: Date = new Date()
): Promise<number> {
  if (!isVisitLinkEnabled()) return 0;
  return revokeAll(tx, salonId, appointmentId, reason, now);
}

/**
 * Ręczne unieważnienie przez salon („Unieważnij linki do tej wizyty”): działa
 * zawsze, także przy wyłączonej fladze i w trybie tylko do odczytu — to
 * narzędzie na wyciek linku, nie funkcja produktu.
 */
export async function revokeVisitTokensManuallyInTx(
  tx: DbTx,
  salonId: string,
  appointmentId: string,
  now: Date = new Date()
): Promise<number> {
  return revokeAll(tx, salonId, appointmentId, "manual", now);
}

async function revokeAll(
  tx: DbTx,
  salonId: string,
  appointmentId: string,
  reason: VisitLinkRevokedReason,
  now: Date
): Promise<number> {
  const rows = await tx
    .update(appointmentAccessTokens)
    .set({ revokedAt: now, revokedReason: reason })
    .where(
      and(
        eq(appointmentAccessTokens.appointmentId, appointmentId),
        eq(appointmentAccessTokens.salonId, salonId),
        isNull(appointmentAccessTokens.revokedAt)
      )
    )
    .returning({ id: appointmentAccessTokens.id });
  return rows.length;
}
