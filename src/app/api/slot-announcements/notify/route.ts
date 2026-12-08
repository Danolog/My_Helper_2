import { NextResponse } from "next/server";
import { z } from "zod";
import { isValidUuid } from "@/lib/api-validation";
import { demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { isSlotNotificationsOn } from "@/lib/features";
import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";
import { isValidDayKey } from "@/lib/salon-clock";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { loadFreeSlots } from "@/lib/server/free-slots";
import { ANNOUNCEMENT_DAYS, upcomingDayKeys } from "@/lib/slot-announcements/free-slots";
import { hasSlotRequestPassed, isValidSlotTime, type SlotRequest } from "@/lib/slot-announcements/slot-link";
import { notifySlotOffer, SlotOfferLinkError } from "@/lib/slot-notifications/send";
import { isWaitingListSmsQuietTime } from "@/lib/waiting-list";

/** Odpowiedź przy wyłączonej fladze — jak trasa, której nie ma. */
const NOT_FOUND_BODY = { success: false, error: "Not found" } as const;

export const DEMO_SALON_NOTIFY_MESSAGE = "Salon demonstracyjny nie wysyła wiadomości do klientów.";
export const QUIET_HOURS_MESSAGE = "Wiadomości o wolnych terminach wychodzą tylko między 8:00 a 21:00.";
export const SLOT_PASSED_MESSAGE = "Ten termin już minął.";
export const SLOT_TAKEN_MESSAGE = "Ten termin nie jest już wolny. Wybierz inny.";
export const NOTIFY_RATE_LIMIT_MESSAGE = "Za dużo wysyłek w krótkim czasie. Spróbuj ponownie później.";

/**
 * Limit wysyłek na salon: 10 na godzinę. Liczbę
 * wiadomości do jednej klientki ogranicza baza (1 na dobę, 2 w tygodniu);
 * ten limit chroni bazę przed powtórnymi kliknięciami (do 200 transakcji
 * i odczyt wolnych terminów na każde). Klucz z salonu z sesji, nie z IP:
 * limit dotyczy salonu, niezależnie od liczby urządzeń personelu. Przy
 * kanale SMS (każda wiadomość kosztuje salon) limit jest warunkiem scalenia.
 */
export const notifyRateLimit = createRateLimit({ interval: 3_600_000, limit: 10, prefix: "slot-notify" });

const optionalUuid = z
  .string()
  .trim()
  .refine((v) => isValidUuid(v), "Nieprawidłowy identyfikator")
  .transform((v) => v.toLowerCase())
  .nullable()
  .optional();

const BodySchema = z
  .object({
    date: z.string().trim().refine(isValidDayKey, "Nieprawidłowa data"),
    time: z.string().trim().refine(isValidSlotTime, "Nieprawidłowa godzina"),
    serviceId: optionalUuid,
    employeeId: optionalUuid,
  })
  .strict();

export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return NextResponse.json({ success: false, error }, { status });
}

/**
 * POST /api/slot-announcements/notify — „Powiadom klientki” na ekranie
 * „Ogłoś okienko”: e-mail o jednym wolnym terminie do klientek ze zgodą
 * „okienka” (lista oczekujących na tę usługę i ulubione, gdy działają).
 * Treść: { date: "YYYY-MM-DD", time: "HH:MM", serviceId?: uuid|null, employeeId?: uuid|null }.
 *
 * Salon wyłącznie z sesji; wysyła właściciel albo recepcja (wiadomość
 * marketingowa w imieniu salonu). Statusy: flaga wyłączona 404; bez sesji
 * 401; rola bez uprawnień 403; konto bez salonu 404; salon demo 409;
 * salon tylko do odczytu — odpowiedź bramki; zła treść 400; termin spoza
 * najbliższych dni ogłoszenia 400; usługa spoza salonu 404; termin minął,
 * zajęty albo godziny ciszy (21:00–8:00) 409; limit wysyłek salonu 429
 * z `Retry-After`; brak adresu aplikacji 503.
 * Odpowiedź: same liczby (ile kart, ile wysłano, ile pominięto i dlaczego).
 */
export async function POST(request: Request) {
  if (!isSlotNotificationsOn()) {
    return NextResponse.json(NOT_FOUND_BODY, { status: 404 });
  }

  const gate = await requireSalonStaff({ roles: ["receptionist"] });
  if (gate.error) return gate.error;
  const { salonId, userId } = gate.ctx;

  if (isDemoSalon(salonId)) {
    return NextResponse.json(demoSalonRefusal(DEMO_SALON_NOTIFY_MESSAGE), { status: 409 });
  }
  const readOnly = await requireWritableSalon(salonId);
  if (readOnly) return readOnly;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return fail(400, "Nieprawidłowe dane");
  }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) return fail(400, "Nieprawidłowe dane");

  const now = new Date();
  const slot: SlotRequest = {
    date: parsed.data.date,
    time: parsed.data.time,
    serviceId: parsed.data.serviceId ?? null,
    employeeId: parsed.data.employeeId ?? null,
  };
  const days = upcomingDayKeys(ANNOUNCEMENT_DAYS, now);
  if (!days.includes(slot.date)) return fail(400, "Termin spoza najbliższych dni");
  if (hasSlotRequestPassed(slot, now)) return fail(409, SLOT_PASSED_MESSAGE);
  if (isWaitingListSmsQuietTime(now)) return fail(409, QUIET_HOURS_MESSAGE);

  // Limit po sprawdzeniu treści i terminu: literówka ani termin, który minął, nie zużywają
  // wysyłki; liczy się każde żądanie, które dotknie bazy.
  const limit = await notifyRateLimit.checkAsync(salonId);
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: NOTIFY_RATE_LIMIT_MESSAGE },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))) } }
    );
  }

  try {
    const free = await loadFreeSlots(salonId, { days: [slot.date], serviceId: slot.serviceId, now });
    if (!free.found) {
      return fail(404, free.reason === "service" ? "Usługa nie znaleziona" : "Salon not found");
    }
    const day = free.days.find((d) => d.date === slot.date);
    const stillFree = day?.slots.some(
      (s) => s.time === slot.time && (slot.employeeId === null || s.employeeId === slot.employeeId)
    );
    if (!stillFree) return fail(409, SLOT_TAKEN_MESSAGE);

    const result = await notifySlotOffer({
      salon: free.salon,
      slot,
      serviceName: free.service?.name ?? null,
      sentBy: userId,
      now,
    });
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof SlotOfferLinkError) {
      logger.error("[Slot Notifications API] Missing app origin for links", { salonId });
      return fail(503, "Wysyłka chwilowo niedostępna");
    }
    logger.error("[Slot Notifications API] Error", { error, salonId });
    return fail(500, "Nie udało się wysłać powiadomień");
  }
}
