/**
 * Odczyt danych do wolnych terminów salonu w najbliższych dniach (pasek
 * „Wolne dziś i jutro”, ekran „Ogłoś okienko”). Wyliczenie godzin jest
 * w czystym module `src/lib/slot-announcements/free-slots.ts`.
 *
 * Wszystkie odczyty w jednej transakcji `forSalon(salonId)`. Wołający
 * decyduje, skąd pochodzi `salonId`: trasa panelu — wyłącznie z sesji
 * (`requireSalonStaff`), trasa publiczna — z adresu, tak jak dziś
 * GET /api/available-slots. Przy salonie z adresu RLS niczego nie chroni,
 * więc ochroną są jawne listy kolumn i jawne `eq(salonId)` przy każdej tabeli
 * z salonem; `work_schedules` i `time_blocks` filtrujemy po pracownikach
 * przeczytanych wcześniej z `eq(salonId)`.
 *
 * Do wyniku trafiają wyłącznie godziny i id pracowników — bez godzin pracy,
 * rozkładu wizyt i typów nieobecności (minimalizacja danych jak w widoku
 * publicznym available-slots).
 */
import { and, asc, eq, gt, gte, inArray, lt, not } from "drizzle-orm";
import { salonDayStart, addDaysToDayKey } from "@/lib/salon-clock";
import { appointments, employeeServices, employees, salons, services, timeBlocks, workSchedules } from "@/lib/schema";
import { bookableRoleCondition } from "@/lib/server/bookable-staff";
import { forSalon } from "@/lib/server/repository";
import {
  computeFreeDays,
  type BusyInterval,
  type EmployeeAvailability,
  type EmployeeShift,
  type FreeDay,
} from "@/lib/slot-announcements/free-slots";

export interface FreeSlotsSalon {
  id: string;
  name: string;
  slug: string | null;
}

export interface FreeSlotsService {
  id: string;
  name: string;
  duration: number;
}

export interface FreeSlotsFound {
  found: true;
  salon: FreeSlotsSalon;
  service: FreeSlotsService | null;
  days: FreeDay[];
}

export type FreeSlotsResult = { found: false; reason: "salon" | "service" } | FreeSlotsFound;

export interface LoadFreeSlotsOptions {
  /** Kolejne dni `YYYY-MM-DD` w strefie salonu (od najwcześniejszego). */
  days: readonly string[];
  /** Wybrana usługa; null = dowolna, która się zmieści u danego pracownika. */
  serviceId: string | null;
  now?: Date;
}

/** Wolne godziny salonu w podanych dniach. */
export async function loadFreeSlots(salonId: string, options: LoadFreeSlotsOptions): Promise<FreeSlotsResult> {
  const { days, serviceId, now = new Date() } = options;
  const firstDay = days[0];
  const lastDay = days[days.length - 1];

  return forSalon(salonId).raw(async (tx): Promise<FreeSlotsResult> => {
    const [salon] = await tx
      .select({ id: salons.id, name: salons.name, slug: salons.slug })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1);
    if (!salon) return { found: false, reason: "salon" };

    let service: FreeSlotsService | null = null;
    if (serviceId) {
      const [row] = await tx
        .select({ id: services.id, name: services.name, duration: services.baseDuration })
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.salonId, salonId), eq(services.isActive, true)))
        .limit(1);
      if (!row) return { found: false, reason: "service" };
      service = row;
    }

    if (!firstDay || !lastDay) return { found: true as const, salon, service, days: [] };

    // Pracownicy, których klient może wybrać w rezerwacji: aktywni,
    // przypisani do aktywnej usługi salonu (tej wybranej albo dowolnej),
    // bez recepcji (przy włączonym przełączniku planów, `bookable-staff`).
    const assignments = await tx
      .select({ employeeId: employeeServices.employeeId, duration: services.baseDuration })
      .from(employeeServices)
      .innerJoin(services, eq(employeeServices.serviceId, services.id))
      .innerJoin(employees, eq(employeeServices.employeeId, employees.id))
      .where(
        and(
          eq(services.salonId, salonId),
          eq(services.isActive, true),
          eq(employees.salonId, salonId),
          eq(employees.isActive, true),
          bookableRoleCondition(),
          ...(service ? [eq(services.id, service.id)] : []),
        ),
      );

    // Najkrótsza usługa pracownika = najmniejsze okienko, które da się u niego zarezerwować.
    const durationByEmployee = new Map<string, number>();
    for (const { employeeId, duration } of assignments) {
      const current = durationByEmployee.get(employeeId);
      if (duration > 0 && (current === undefined || duration < current)) durationByEmployee.set(employeeId, duration);
    }
    const employeeIds = [...durationByEmployee.keys()].sort();
    if (employeeIds.length === 0) return { found: true as const, salon, service, days: days.map((date) => ({ date, slots: [] })) };

    const rangeStart = salonDayStart(firstDay);
    const rangeEnd = salonDayStart(addDaysToDayKey(lastDay, 1));

    const shiftRows = await tx
      .select({
        employeeId: workSchedules.employeeId,
        dayOfWeek: workSchedules.dayOfWeek,
        startTime: workSchedules.startTime,
        endTime: workSchedules.endTime,
      })
      .from(workSchedules)
      .where(inArray(workSchedules.employeeId, employeeIds));

    const appointmentRows = await tx
      .select({ employeeId: appointments.employeeId, startTime: appointments.startTime, endTime: appointments.endTime })
      .from(appointments)
      .where(
        and(
          eq(appointments.salonId, salonId),
          inArray(appointments.employeeId, employeeIds),
          not(eq(appointments.status, "cancelled")),
          lt(appointments.startTime, rangeEnd),
          gt(appointments.endTime, rangeStart),
        ),
      );

    const blockRows = await tx
      .select({ employeeId: timeBlocks.employeeId, startTime: timeBlocks.startTime, endTime: timeBlocks.endTime })
      .from(timeBlocks)
      .where(
        and(
          inArray(timeBlocks.employeeId, employeeIds),
          lt(timeBlocks.startTime, rangeEnd),
          gte(timeBlocks.endTime, rangeStart),
        ),
      );

    const shiftsByEmployee = groupBy<EmployeeShift>(shiftRows);
    const busyByEmployee = groupBy<BusyInterval>(
      [...appointmentRows, ...blockRows].map((row) => ({
        employeeId: row.employeeId,
        startTime: new Date(row.startTime),
        endTime: new Date(row.endTime),
      })),
    );

    const availability: EmployeeAvailability[] = employeeIds.map((id) => ({
      id,
      duration: durationByEmployee.get(id) ?? 0,
      shifts: shiftsByEmployee.get(id) ?? [],
      busy: busyByEmployee.get(id) ?? [],
    }));

    return { found: true as const, salon, service, days: computeFreeDays({ days, employees: availability, now }) };
  });
}

/**
 * Aktywne usługi salonu (do wyboru na ekranie „Ogłoś okienko”), od nazwy.
 * Salon wyłącznie z sesji wołającego.
 */
export async function listActiveServices(salonId: string): Promise<FreeSlotsService[]> {
  return forSalon(salonId).raw((tx) =>
    tx
      .select({ id: services.id, name: services.name, duration: services.baseDuration })
      .from(services)
      .where(and(eq(services.salonId, salonId), eq(services.isActive, true)))
      .orderBy(asc(services.name)),
  );
}

function groupBy<T>(rows: readonly (T & { employeeId: string | null })[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.employeeId) continue;
    const list = grouped.get(row.employeeId) ?? [];
    list.push(row);
    grouped.set(row.employeeId, list);
  }
  return grouped;
}
