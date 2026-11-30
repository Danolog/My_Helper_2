/**
 * Rules shared by the day and week grids for quick add from a free slot.
 * Pure functions, so they are tested without rendering a grid.
 */
import type { CalendarEvent, TimeBlock, WorkSchedule } from "@/types/calendar";

const MS_PER_MINUTE = 60 * 1000;

/** Local midnight at the start of the given day. */
function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * A slot is in the past when its day is before today, or when it has already ended.
 * The slot that contains "now" stays open: a walk-in client is entered right away.
 * `today` comes from useToday() (refreshed at midnight); `now` is read at render or click.
 */
export function isSlotPast(slotStart: Date, slotDurationMinutes: number, today: Date, now: Date): boolean {
  if (startOfLocalDay(slotStart) < startOfLocalDay(today)) return true;
  return slotStart.getTime() + slotDurationMinutes * MS_PER_MINUTE <= now.getTime();
}

/**
 * Whether the employee works at this slot, with the day view's rules: an employee with no
 * schedule at all has no restrictions; with a schedule but no entry for this weekday it is a
 * day off; otherwise the slot start must fall in [startTime, endTime).
 */
export function isWithinWorkingHours(employeeId: string, slotStart: Date, workSchedules: WorkSchedule[]): boolean {
  const own = workSchedules.filter((s) => s.employeeId === employeeId);
  if (own.length === 0) return true;
  const schedule = own.find((s) => s.dayOfWeek === slotStart.getDay());
  if (!schedule) return false;
  const hhmm = `${String(slotStart.getHours()).padStart(2, "0")}:${String(slotStart.getMinutes()).padStart(2, "0")}`;
  return hhmm >= schedule.startTime && hhmm < schedule.endTime;
}

interface FreeEmployeesInput {
  employeeIds: string[];
  slotStart: Date;
  slotDurationMinutes: number;
  events: CalendarEvent[];
  timeBlocks: TimeBlock[];
  workSchedules: WorkSchedule[];
}

/**
 * Employees (in the given order) who have the slot free: in working hours, without a time
 * block and without an appointment that still holds the time (a cancelled one gives it back,
 * the same rule as the booking collision check). Overlap is half-open [start, end).
 */
export function getFreeEmployeeIds({
  employeeIds,
  slotStart,
  slotDurationMinutes,
  events,
  timeBlocks,
  workSchedules,
}: FreeEmployeesInput): string[] {
  const start = slotStart.getTime();
  const end = start + slotDurationMinutes * MS_PER_MINUTE;
  const overlaps = (from: Date, to: Date) => new Date(from).getTime() < end && new Date(to).getTime() > start;

  return employeeIds.filter(
    (id) =>
      isWithinWorkingHours(id, slotStart, workSchedules) &&
      !timeBlocks.some((b) => b.employeeId === id && overlaps(b.startTime, b.endTime)) &&
      !events.some(
        (ev) => ev.employeeId === id && ev.appointment.status !== "cancelled" && overlaps(ev.start, ev.end)
      )
  );
}
