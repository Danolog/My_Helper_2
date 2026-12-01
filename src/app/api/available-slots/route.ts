import { NextResponse } from "next/server";
import { eq, and, gte, lt, not } from "drizzle-orm";
import { isValidUuid } from "@/lib/api-validation";
import { rangesOverlap } from "@/lib/appointment-overlap";
import { logger } from "@/lib/logger";
import { isWithinPublicSlotsWindow, PUBLIC_SLOTS_WINDOW_ERROR } from "@/lib/public-slots-window";
import { apiRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  isValidDayKey,
  minutesOfDayInSalonZone,
  salonDayStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";
import { getSalonContext } from "@/lib/salon-context";
import { appointments, employees, workSchedules, timeBlocks } from "@/lib/schema";
import { EMPLOYEE_DAY_OFF_MESSAGE } from "@/lib/work-schedule-fit";
// Publiczny endpoint bookingu (bez wymaganego logowania; sesję czytamy tylko,
// by rozpoznać personel salonu z zapytania): wszystkie odczyty
// w jednej transakcji forSalon(salonId z zapytania). RLS przy salonId z URL
// niczego nie chroni (kontekst ustawia wołający) — ochroną są jawne listy
// kolumn, jawne eq(salonId) i sprawdzenie, że pracownik należy do salonu.
import { forSalon } from "@/lib/server/repository";

// Ta sama odpowiedź dla pracownika nieistniejącego i pracownika z obcego
// salonu — inaczej trasa byłaby wyrocznią do wyliczania pracowników.
const EMPLOYEE_NOT_FOUND_BODY = { success: false, error: "Employee not found" } as const;

const MINUTES_PER_DAY = 24 * 60;

/** Minuty od północy → "HH:MM". */
function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

// GET /api/available-slots?salonId=xxx&employeeId=xxx&date=2026-02-10&duration=60
// Returns available time slots for booking.
//
// Dwa widoki jednej trasy. Personel salonu z zapytania (właściciel albo aktywny
// pracownik — getSalonContext, salon wyłącznie z sesji) dostaje pełną odpowiedź
// panelu: grafik, zajęte przedziały, wszystkie sloty, dowolna data. Wszyscy inni
// (gość, klient, personel innego salonu) dostają tylko to, czego potrzebuje
// rezerwacja: data, długość, dzień wolny i wolne godziny, w oknie od dziś do
// PUBLIC_SLOTS_MAX_DAYS_AHEAD dni. Bez godzin pracy, rozkładu wizyt innych
// klientów i typów nieobecności pracownika (minimalizacja danych).
export async function GET(request: Request) {
  try {
    // Publiczny endpoint (do 4 zapytań DB w jednej transakcji na wywołanie, employeeId z query)
    // — limit per IP; checkAsync uzywa Upstash gdy skonfigurowany, inaczej in-memory
    const ip = getClientIp(request);
    const rateLimitResult = await apiRateLimit.checkAsync(ip);
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get("employeeId");
    const date = searchParams.get("date"); // YYYY-MM-DD format
    const durationStr = searchParams.get("duration"); // in minutes

    if (!employeeId || !date || !durationStr) {
      return NextResponse.json(
        { success: false, error: "employeeId, date, and duration are required" },
        { status: 400 }
      );
    }

    const duration = parseInt(durationStr, 10);
    if (isNaN(duration) || duration <= 0) {
      return NextResponse.json(
        { success: false, error: "duration must be a positive number (in minutes)" },
        { status: 400 }
      );
    }

    // Dzień jako klucz YYYY-MM-DD w strefie salonu — nie parsujemy go do Date
    // w strefie procesu (serwer działa w UTC, grafik w czasie warszawskim).
    if (!isValidDayKey(date)) {
      return NextResponse.json(
        { success: false, error: "Invalid date format. Use YYYY-MM-DD" },
        { status: 400 }
      );
    }

    // salonId walidowany PRZED forSalon: polityka RLS rzutuje kontekst na
    // ::uuid, więc zły format dałby 500 z bazy zamiast 400.
    const salonId = searchParams.get("salonId");
    if (!salonId || !isValidUuid(salonId)) {
      return NextResponse.json(
        { success: false, error: "salonId must be a valid UUID" },
        { status: 400 }
      );
    }

    // Zły format employeeId odrzucamy przed bazą (inaczej 500 z rzutowania
    // ::uuid). Odpowiedź zależy tylko od formatu, nie od istnienia pracownika.
    if (!isValidUuid(employeeId)) {
      return NextResponse.json(
        { success: false, error: "employeeId must be a valid UUID" },
        { status: 400 }
      );
    }

    // Salon z sesji tylko porównujemy z salonem z zapytania — nigdy go nie
    // wybieramy. Konto bez salonu albo z kilkoma rekordami pracownika (null)
    // to widok publiczny.
    const salonContext = await getSalonContext();
    const isSalonStaff = salonContext?.salonId === salonId;

    if (!isSalonStaff && !isWithinPublicSlotsWindow(date)) {
      return NextResponse.json({ success: false, error: PUBLIC_SLOTS_WINDOW_ERROR }, { status: 400 });
    }

    const dayOfWeek = weekdayOfDayKey(date); // 0=Sunday, 1=Monday, ...

    logger.info(`[AvailableSlots API] Query for salon=${salonId}, employee=${employeeId}, date=${date}, duration=${duration}min, dayOfWeek=${dayOfWeek}`);

    // Granice doby salonu jako chwile: [00:00 tego dnia, 00:00 następnego) w Warszawie.
    const dayStart = salonDayStart(date);
    const dayEnd = salonDayStart(addDaysToDayKey(date, 1));

    // Jedna transakcja forSalon: najpierw przynależność pracownika do salonu,
    // dopiero potem grafik, wizyty i blokady tego (sprawdzonego) pracownika.
    // work_schedules i time_blocks nie mają salon_id — filtrujemy je po
    // sprawdzonym employeeId, a RLS przez employees jest drugą tamą.
    const result = await forSalon(salonId).raw(async (tx) => {
      const employeeRows = await tx
        .select({ id: employees.id })
        .from(employees)
        .where(and(eq(employees.id, employeeId), eq(employees.salonId, salonId)))
        .limit(1);
      if (employeeRows.length === 0) {
        return { employeeFound: false as const };
      }

      // 1. Get employee's work schedule for this day of week
      const schedules = await tx
        .select({ startTime: workSchedules.startTime, endTime: workSchedules.endTime })
        .from(workSchedules)
        .where(
          and(
            eq(workSchedules.employeeId, employeeId),
            eq(workSchedules.dayOfWeek, dayOfWeek)
          )
        );
      if (schedules.length === 0) {
        return { employeeFound: true as const, schedules, existingAppointments: [], existingBlocks: [] };
      }

      // 2. Get existing appointments for this employee on this date
      const existingAppointments = await tx
        .select({ startTime: appointments.startTime, endTime: appointments.endTime })
        .from(appointments)
        .where(
          and(
            eq(appointments.salonId, salonId),
            eq(appointments.employeeId, employeeId),
            not(eq(appointments.status, "cancelled")),
            gte(appointments.startTime, dayStart),
            lt(appointments.startTime, dayEnd)
          )
        );

      // 3. Get time blocks (vacations, breaks) for this employee on this date
      const existingBlocks = await tx
        .select({
          startTime: timeBlocks.startTime,
          endTime: timeBlocks.endTime,
          blockType: timeBlocks.blockType,
        })
        .from(timeBlocks)
        .where(
          and(
            eq(timeBlocks.employeeId, employeeId),
            // Time block overlaps with the day
            lt(timeBlocks.startTime, dayEnd),
            gte(timeBlocks.endTime, dayStart)
          )
        );

      return { employeeFound: true as const, schedules, existingAppointments, existingBlocks };
    });

    if (!result.employeeFound) {
      return NextResponse.json(EMPLOYEE_NOT_FOUND_BODY, { status: 404 });
    }

    const { schedules, existingAppointments, existingBlocks } = result;

    if (schedules.length === 0) {
      // Employee doesn't work on this day
      if (!isSalonStaff) {
        return NextResponse.json({
          success: true,
          data: { date, duration, dayOff: true, slots: [], message: EMPLOYEE_DAY_OFF_MESSAGE },
        });
      }
      return NextResponse.json({
        success: true,
        data: {
          date,
          employeeId,
          duration,
          dayOff: true,
          workStart: null,
          workEnd: null,
          slots: [],
          message: EMPLOYEE_DAY_OFF_MESSAGE,
        },
      });
    }

    const schedule = schedules[0]!;
    const workStart = schedule.startTime; // e.g., "09:00"
    const workEnd = schedule.endTime; // e.g., "17:00"

    logger.info(`[AvailableSlots API] Found ${existingAppointments.length} existing appointments`);
    logger.info(`[AvailableSlots API] Found ${existingBlocks.length} time blocks`);

    // 4. Build list of blocked time ranges
    interface TimeRange {
      start: number; // minutes from midnight
      end: number; // minutes from midnight
      type: string;
      label?: string;
    }

    const blockedRanges: TimeRange[] = [];

    // Minuty od północy na zegarze salonu, przycięte do żądanego dnia: początek
    // przed tym dniem = 0, koniec po nim = koniec doby.
    const startMinutesInDay = (instant: Date) =>
      dayKeyInSalonZone(instant) === date ? minutesOfDayInSalonZone(instant) : 0;
    const endMinutesInDay = (instant: Date) =>
      dayKeyInSalonZone(instant) === date ? minutesOfDayInSalonZone(instant) : MINUTES_PER_DAY;

    // Add appointments as blocked ranges
    for (const appt of existingAppointments) {
      const start = startMinutesInDay(new Date(appt.startTime));
      const end = endMinutesInDay(new Date(appt.endTime));
      blockedRanges.push({
        start,
        end,
        type: "appointment",
        label: `Wizyta ${formatMinutes(start)}-${formatMinutes(end)}`,
      });
    }

    // Add time blocks as blocked ranges
    for (const block of existingBlocks) {
      const startMinutes = startMinutesInDay(new Date(block.startTime));
      const endMinutes = endMinutesInDay(new Date(block.endTime));

      blockedRanges.push({
        start: startMinutes,
        end: endMinutes,
        type: block.blockType,
        // NIE ujawniamy `block.reason` (prywatny powód blokady, np. „wizyta lekarska")
        // w publicznej odpowiedzi rezerwacji — etykieta to wyłącznie typ bloku.
        label: block.blockType,
      });
    }

    // 5. Generate available slots with 15-minute intervals
    const SLOT_INTERVAL = 15; // Check every 15 minutes
    const workStartParts = workStart.split(":").map(Number);
    const workEndParts = workEnd.split(":").map(Number);
    const workStartHour = workStartParts[0] ?? 0;
    const workStartMin = workStartParts[1] ?? 0;
    const workEndHour = workEndParts[0] ?? 0;
    const workEndMin = workEndParts[1] ?? 0;
    const workStartMinutes = workStartHour * 60 + workStartMin;
    const workEndMinutes = workEndHour * 60 + workEndMin;

    const slots: Array<{ time: string; available: boolean }> = [];

    // Sloty z przeszlosci nie sa rezerwowalne: dla dnia dzisiejszego odcinamy
    // godziny <= teraz, dla dat wstecznych caly dzien (UAT B-5). „Dziś” i „teraz”
    // na zegarze salonu, nie procesu.
    const now = new Date();
    const todayKey = dayKeyInSalonZone(now);
    const isPastDay = date < todayKey;
    const isToday = date === todayKey;
    const nowMinutes = minutesOfDayInSalonZone(now);

    for (let slotStart = workStartMinutes; slotStart + duration <= workEndMinutes; slotStart += SLOT_INTERVAL) {
      const slotEnd = slotStart + duration;

      const isPast = isPastDay || (isToday && slotStart <= nowMinutes);

      // Kolizja półotwarta [start, end) — ta sama definicja co przy zapisie (#165)
      const isBlocked = isPast || blockedRanges.some((range) =>
        rangesOverlap(slotStart, slotEnd, range.start, range.end)
      );

      slots.push({
        time: formatMinutes(slotStart),
        available: !isBlocked,
      });
    }

    const availableSlots = slots.filter((s) => s.available);

    logger.info(`[AvailableSlots API] Generated ${slots.length} total slots, ${availableSlots.length} available`);

    if (!isSalonStaff) {
      return NextResponse.json({
        success: true,
        data: { date, duration, dayOff: false, slots: availableSlots },
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        date,
        employeeId,
        duration,
        dayOff: false,
        workStart,
        workEnd,
        slots: availableSlots,
        allSlots: slots,
        blockedRanges: blockedRanges.map((r) => ({
          start: formatMinutes(r.start),
          end: formatMinutes(r.end),
          type: r.type,
          label: r.label,
        })),
      },
    });
  } catch (error) {
    logger.error("[AvailableSlots API] Database error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to calculate available slots" },
      { status: 500 }
    );
  }
}
