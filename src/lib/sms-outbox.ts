/**
 * Lista „SMS do wysłania”: przypomnienia o jutrzejszych wizytach, które salon
 * wysyła ze swojego telefonu (tryb SMS "phone"). Serwer MyHelper nic tu nie
 * wysyła — tylko wybiera wizyty i zapisuje, że przypomnienie jest obsłużone.
 *
 * Znacznik: `appointments.reminder_sent_at` = „przypomnienie dzień przed
 * obsłużone” (wysłane z telefonu salonu albo — gdy kiedyś wróci — przez
 * dostawcę SMS). Bez migracji. Wizyta obsłużona ręcznie nie dostanie potem
 * drugiego przypomnienia z `findDueAppointmentReminders` (ten sam warunek
 * `reminder_sent_at IS NULL`).
 *
 * `ctx` (salon, rola, pracownik) musi pochodzić z sesji
 * (`requireSalonStaff()`), nigdy z żądania: `forSalon(salonId)` ustawia
 * kontekst na salon, który mu podamy.
 */
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { callerAppointmentWhere, restrictedEmployeeId } from "@/lib/appointment-access";
import type { SalonContext } from "@/lib/salon-context";
import { addDaysToDayKey, dayKeyInSalonZone, salonDayStart } from "@/lib/salon-clock";
import { appointments, clients } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/** Statusy wizyty, przy których przypomnienie ma sens. */
export const REMINDER_ACTIVE_STATUSES = ["scheduled", "confirmed"] as const;

/**
 * Górna granica listy na jeden dzień. Salon z kilkoma stanowiskami ma
 * kilkadziesiąt wizyt dziennie; granica chroni odpowiedź przed rozrostem.
 */
export const SMS_OUTBOX_LIMIT = 200;

/** Część kontekstu salonu potrzebna liście i zapisowi. */
export type SmsOutboxCaller = Pick<SalonContext, "salonId" | "role" | "employeeId">;

/** Wizyta na liście: tylko to, co trafia do treści SMS i wiersza karty. */
export interface SmsOutboxItem {
  id: string;
  startTime: Date;
  /** Imię klienta z kartoteki albo imię gościa; null = treść bez powitania. */
  clientName: string | null;
  /** Telefon klienta, a gdy pusty — telefon gościa (jak `smsRecipient`). */
  phone: string;
}

/**
 * „Jutro” na zegarze salonu (Europe/Warsaw), niezależnie od strefy procesu:
 * `[początek jutra, początek pojutrza)`. O 23:30 w Warszawie (21:30/22:30 UTC)
 * jutro to nadal dzień następny po warszawskim „dziś”; doba z 23 albo 25 h
 * (zmiana czasu) jest liczona od północy do północy, nie jako 24 h.
 */
export function smsOutboxDay(now: Date): { day: string; from: Date; to: Date } {
  const day = addDaysToDayKey(dayKeyInSalonZone(now), 1);
  return { day, from: salonDayStart(day), to: salonDayStart(addDaysToDayKey(day, 1)) };
}

/** Pusty albo same spacje = brak numeru. */
function phoneOrNull(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Wizyty jutro w salonie wołającego, aktywne, z numerem, bez obsłużonego
 * przypomnienia; po godzinie. Pracownik (rola ograniczona) dostaje tylko
 * własne wizyty, a konto bez rekordu pracownika — pustą listę bez zapytania
 * (fail-closed, ta sama zasada co odczyt wizyty).
 */
export async function findSmsOutbox(caller: SmsOutboxCaller, now: Date): Promise<SmsOutboxItem[]> {
  // null = każda wizyta salonu (właściciel, recepcja); "" = żadna. Ta sama
  // reguła co odczyt i zapis wizyty (`callerAppointmentWhere`).
  const restrictTo = restrictedEmployeeId(caller);
  if (restrictTo === "") return [];

  const { salonId } = caller;
  const { from, to } = smsOutboxDay(now);

  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .select({
        id: appointments.id,
        startTime: appointments.startTime,
        clientFirstName: clients.firstName,
        clientPhone: clients.phone,
        guestName: appointments.guestName,
        guestPhone: appointments.guestPhone,
      })
      .from(appointments)
      // Klient tylko z tego samego salonu (defense in depth obok RLS).
      .leftJoin(clients, and(eq(appointments.clientId, clients.id), eq(clients.salonId, appointments.salonId)))
      .where(
        and(
          eq(appointments.salonId, salonId),
          gte(appointments.startTime, from),
          lt(appointments.startTime, to),
          inArray(appointments.status, [...REMINDER_ACTIVE_STATUSES]),
          isNull(appointments.reminderSentAt),
          restrictTo === null ? undefined : eq(appointments.employeeId, restrictTo),
          sql`coalesce(nullif(trim(${clients.phone}), ''), nullif(trim(${appointments.guestPhone}), '')) is not null`
        )
      )
      .orderBy(asc(appointments.startTime))
      .limit(SMS_OUTBOX_LIMIT)
  );

  return rows.flatMap((row) => {
    const phone = phoneOrNull(row.clientPhone) ?? phoneOrNull(row.guestPhone);
    if (!phone) return [];
    return [
      {
        id: row.id,
        startTime: row.startTime,
        clientName: row.clientFirstName?.trim() || row.guestName?.trim() || null,
        phone,
      },
    ];
  });
}

/** Wynik oznaczenia przypomnienia jako obsłużonego. */
export type MarkReminderHandledResult =
  | { kind: "handled"; reminderSentAt: Date }
  | { kind: "notFound" }
  | { kind: "alreadyHandled" }
  | { kind: "notActive" };

/**
 * Warunkowo ustawia `reminder_sent_at = now` — tylko gdy jeszcze nie jest
 * ustawione i wizyta jest zaplanowana albo potwierdzona. Jeden UPDATE z tym
 * warunkiem, więc dwa równoległe kliknięcia (dwa urządzenia) nie nadpiszą
 * znacznika: drugie dostaje „już obsłużone”.
 *
 * Wizyta cudza (inny salon, u pracownika — wizyta innego pracownika, konto
 * bez rekordu pracownika) = `notFound`, ta sama odpowiedź co nieistniejąca.
 */
export async function markReminderHandled(
  caller: SmsOutboxCaller,
  appointmentId: string,
  now: Date
): Promise<MarkReminderHandledResult> {
  const { salonId } = caller;
  const callerRow = () => callerAppointmentWhere(caller, salonId, appointmentId);

  return forSalon(salonId).raw(async (tx) => {
    const [updated] = await tx
      .update(appointments)
      .set({ reminderSentAt: now })
      .where(
        and(
          callerRow(),
          isNull(appointments.reminderSentAt),
          inArray(appointments.status, [...REMINDER_ACTIVE_STATUSES])
        )
      )
      .returning({ reminderSentAt: appointments.reminderSentAt });
    if (updated?.reminderSentAt) return { kind: "handled", reminderSentAt: updated.reminderSentAt };

    // Nic nie zapisano: rozróżniamy brak wizyty od stanu, który nie pozwala.
    const [current] = await tx
      .select({ status: appointments.status, reminderSentAt: appointments.reminderSentAt })
      .from(appointments)
      .where(callerRow())
      .limit(1);
    if (!current) return { kind: "notFound" };
    return current.reminderSentAt ? { kind: "alreadyHandled" } : { kind: "notActive" };
  });
}
