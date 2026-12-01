"use client";

import { useMemo, useRef, useState } from "react";
import { getWeekDays, isSameDay } from "@/lib/date-utils";
import type { CalendarEvent, Employee, TimeBlock, TimeSlot, WorkSchedule } from "@/types/calendar";
import { getBlockStyle } from "./calendar-constants";
import { CalendarEventComponent } from "./calendar-event";
import { canMoveAppointmentTo, getDropSlotIndex, getDurationMinutes, getGrabSlotOffset } from "./drop-slot";
import { NowLine, useScrollToNowOnOpen, useToday } from "./now-indicator";
import { getFreeEmployeeIds, isSlotPast } from "./slot-availability";

interface WeekTimeGridProps {
  weekStart: Date;
  employees: Employee[];
  events: CalendarEvent[];
  workSchedules?: WorkSchedule[];
  timeBlocks?: TimeBlock[];
  onEventClick: (event: CalendarEvent) => void;
  onEventCancel?: (event: CalendarEvent) => void;
  onEventComplete?: (event: CalendarEvent) => void;
  onDayClick: (date: Date) => void;
  /**
   * Click (or Enter/Space) on a free slot: quick add at this day and time. The employee is
   * passed only when exactly one shown employee has the slot free; with several, the dialog
   * asks for one.
   */
  onSlotClick?: (time: Date, employeeId?: string) => void;
  colorMode?: "employee" | "status";
  /**
   * Drag and drop reschedule. A day column mixes employees, so a drop keeps the dragged
   * appointment's employee and changes only the day and time. Without these the cards
   * still render, but nothing takes a drop.
   */
  onDragStart?: (event: CalendarEvent) => void;
  onDragEnd?: () => void;
  onDrop?: (employeeId: string, time: Date) => void;
  draggedEvent?: CalendarEvent | null;
  startHour?: number;
  endHour?: number;
  slotDuration?: number;
}

const DAY_NAMES = ["Pon", "Wt", "Śr", "Czw", "Pt", "Sob", "Ndz"];

// Fallback drag handlers when the parent passes none. Module-level, so they keep their identity
// across renders and the memoised event component can skip re-renders.
const noopDragStart = () => {};
const noopDragEnd = () => {};

export function WeekTimeGrid({
  weekStart,
  employees,
  events,
  workSchedules = [],
  timeBlocks = [],
  onEventClick,
  onEventCancel,
  onEventComplete,
  onDayClick,
  onSlotClick,
  colorMode = "status",
  onDragStart = noopDragStart,
  onDragEnd = noopDragEnd,
  onDrop,
  draggedEvent = null,
  startHour = 8,
  endHour = 20,
  slotDuration = 30,
}: WeekTimeGridProps) {
  const weekDays = useMemo(() => getWeekDays(weekStart), [weekStart]);
  // Refreshed at midnight (not frozen at mount), so the "today" highlight survives midnight
  // while the grid renders once a day; the minute clock lives in <NowLine> only
  const today = useToday();

  // Generate time slots (shared for every day column)
  const timeSlots: TimeSlot[] = useMemo(() => {
    const slots: TimeSlot[] = [];
    const base = new Date(weekStart);
    base.setHours(startHour, 0, 0, 0);
    const end = new Date(weekStart);
    end.setHours(endHour, 0, 0, 0);

    let current = new Date(base);
    while (current < end) {
      slots.push({
        time: new Date(current),
        displayTime: current.toLocaleTimeString("pl-PL", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      });
      current = new Date(current.getTime() + slotDuration * 60 * 1000);
    }
    return slots;
  }, [weekStart, startHour, endHour, slotDuration]);

  const slotHeight = (slotDuration / 30) * 40;

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  useScrollToNowOnOpen({
    containerRef: scrollContainerRef,
    days: weekDays,
    scrollKey: weekStart.toDateString(),
    startHour,
    endHour,
    slotDuration,
    slotHeight,
  });

  // Group events by day
  const eventsByDay = useMemo(() => {
    const map = new Map<number, CalendarEvent[]>();
    for (let i = 0; i < 7; i++) map.set(i, []);
    for (const ev of events) {
      const evStart = new Date(ev.start);
      for (let i = 0; i < 7; i++) {
        if (isSameDay(evStart, weekDays[i]!)) {
          map.get(i)!.push(ev);
          break;
        }
      }
    }
    return map;
  }, [events, weekDays]);

  // Group time blocks by day
  const blocksByDay = useMemo(() => {
    const map = new Map<number, TimeBlock[]>();
    for (let i = 0; i < 7; i++) map.set(i, []);
    for (const block of timeBlocks) {
      const blockStart = new Date(block.startTime);
      const blockEnd = new Date(block.endTime);
      // A block may span multiple days
      for (let i = 0; i < 7; i++) {
        const dayStart = new Date(weekDays[i]!);
        dayStart.setHours(0, 0, 0, 0);
        const dayEnd = new Date(weekDays[i]!);
        dayEnd.setHours(23, 59, 59, 999);
        if (blockStart <= dayEnd && blockEnd >= dayStart) {
          map.get(i)!.push(block);
        }
      }
    }
    return map;
  }, [timeBlocks, weekDays]);

  // Build a set of employeeIds that have any schedule defined
  const employeesWithSchedule = useMemo(() => {
    const s = new Set<string>();
    for (const ws of workSchedules) s.add(ws.employeeId);
    return s;
  }, [workSchedules]);

  // Check if a slot on a given day is outside all selected employees' working hours
  // When filtering a single employee — shade non-working slots
  // When "all" employees — no shading (different employees have different schedules)
  const isOutsideWorkingHours = (dayDate: Date, slotTime: Date): boolean => {
    if (employees.length !== 1) return false;
    const emp = employees[0]!;
    if (!employeesWithSchedule.has(emp.id)) return false;

    const dow = dayDate.getDay();
    const schedule = workSchedules.find(
      (s) => s.employeeId === emp.id && s.dayOfWeek === dow
    );
    if (!schedule) return true; // day off

    const h = slotTime.getHours();
    const m = slotTime.getMinutes();
    const slotStr = `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
    return slotStr < schedule.startTime || slotStr >= schedule.endTime;
  };

  const employeeIds = useMemo(() => employees.map((e) => e.id), [employees]);
  const employeesById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  // "Now" for past slots is read at render and again on click (the render may be older);
  // useToday() re-renders the grid at midnight, so no minute clock is needed here
  const renderNow = new Date();

  // The day column mixes all shown employees, so a slot takes quick add when at least one of
  // them has it free (working hours, no time block, no appointment holding the time), with the
  // day view's rules per employee. That employee is preselected only when they are the only one
  // free; with several, the dialog asks for one and the API overlap guard rejects a collision.
  const getSlotFreeEmployeeIds = (
    dayEvents: CalendarEvent[],
    dayBlocks: TimeBlock[],
    slotTime: Date
  ): string[] =>
    getFreeEmployeeIds({
      employeeIds,
      slotStart: slotTime,
      slotDurationMinutes: slotDuration,
      events: dayEvents,
      timeBlocks: dayBlocks,
      workSchedules,
    });

  const activateSlot = (slotTime: Date, employeeId: string | undefined) => {
    if (!onSlotClick || isSlotPast(slotTime, slotDuration, today, new Date())) return;
    onSlotClick(slotTime, employeeId);
  };

  const handleSlotKeyDown = (e: React.KeyboardEvent, slotTime: Date, employeeId: string | undefined) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateSlot(slotTime, employeeId);
    }
  };

  // Slot highlighted under a dragged appointment (hover styles do not apply during a native drag)
  const [dropTarget, setDropTarget] = useState<{ dayIdx: number; index: number } | null>(null);

  // Slots between the dragged card's top edge and the point where it was grabbed (see the
  // day view). A ref: read on every dragover, never drawn.
  const grabSlotsRef = useRef(0);
  const handleColumnDragStartCapture = (e: React.DragEvent<HTMLElement>) => {
    grabSlotsRef.current = getGrabSlotOffset(e, slotHeight);
  };

  // The day column takes the drop (a card covering the slot still gives the slot the dragged
  // card's top moves to). The appointment keeps its employee, so the day view's rules are
  // checked for that employee over the whole visit: working hours (a day off included), their
  // time blocks, and no start in the past.
  const getDropTime = (e: React.DragEvent<HTMLElement>, day: Date, dayBlocks: TimeBlock[]) => {
    if (!draggedEvent || !onDrop) return null;
    const index = getDropSlotIndex(e, slotHeight, timeSlots.length, grabSlotsRef.current);
    const slot = index === null ? undefined : timeSlots[index];
    if (index === null || !slot) return null;
    const time = new Date(day);
    time.setHours(slot.time.getHours(), slot.time.getMinutes(), 0, 0);
    const employeeId = draggedEvent.employeeId;
    const allowed = canMoveAppointmentTo({
      employeeId,
      start: time,
      durationMinutes: getDurationMinutes(draggedEvent),
      workSchedules,
      timeBlocks: dayBlocks,
      now: new Date(),
    });
    return allowed ? { index, time, employeeId } : null;
  };

  const handleColumnDragOver = (e: React.DragEvent<HTMLElement>, day: Date, dayIdx: number, dayBlocks: TimeBlock[]) => {
    const drop = getDropTime(e, day, dayBlocks);
    if (!drop) {
      if (dropTarget) setDropTarget(null);
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (dropTarget?.dayIdx !== dayIdx || dropTarget.index !== drop.index) {
      setDropTarget({ dayIdx, index: drop.index });
    }
  };

  const handleColumnDragLeave = (e: React.DragEvent<HTMLElement>) => {
    // Leaving for a child (slot, card) is not leaving the column
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setDropTarget(null);
  };

  const handleColumnDrop = (e: React.DragEvent<HTMLElement>, day: Date, dayBlocks: TimeBlock[]) => {
    const drop = getDropTime(e, day, dayBlocks);
    setDropTarget(null);
    if (!drop || !onDrop) return;
    e.preventDefault();
    onDrop(drop.employeeId, drop.time);
  };

  // Overlap layout algorithm: assign column index to overlapping events
  const layoutEvents = (dayEvents: CalendarEvent[]) => {
    if (dayEvents.length === 0) return [];

    const sorted = [...dayEvents].sort(
      (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
    );

    type LayoutItem = {
      event: CalendarEvent;
      col: number;
      totalCols: number;
    };

    // Greedy interval-graph colouring
    const columns: { end: number }[] = [];
    const assignments: { event: CalendarEvent; col: number }[] = [];

    for (const ev of sorted) {
      const evStart = new Date(ev.start).getTime();
      const evEnd = new Date(ev.end).getTime();

      let placed = false;
      for (let c = 0; c < columns.length; c++) {
        if (columns[c]!.end <= evStart) {
          columns[c]!.end = evEnd;
          assignments.push({ event: ev, col: c });
          placed = true;
          break;
        }
      }
      if (!placed) {
        columns.push({ end: evEnd });
        assignments.push({ event: ev, col: columns.length - 1 });
      }
    }

    const totalCols = columns.length;
    return assignments.map<LayoutItem>((a) => ({
      event: a.event,
      col: a.col,
      totalCols,
    }));
  };

  // Position helpers
  const getEventTop = (event: CalendarEvent, dayDate: Date) => {
    const evStart = new Date(event.start);
    const dayStart = new Date(dayDate);
    dayStart.setHours(startHour, 0, 0, 0);
    const minutesFromStart = (evStart.getTime() - dayStart.getTime()) / (1000 * 60);
    return (minutesFromStart / slotDuration) * slotHeight;
  };

  const getEventHeight = (event: CalendarEvent) => {
    const dur = (new Date(event.end).getTime() - new Date(event.start).getTime()) / (1000 * 60);
    return (dur / slotDuration) * slotHeight;
  };

  const getBlockPosition = (block: TimeBlock, dayDate: Date) => {
    const blockStart = new Date(block.startTime);
    const blockEnd = new Date(block.endTime);
    const dayStart = new Date(dayDate);
    dayStart.setHours(startHour, 0, 0, 0);
    const dayEnd = new Date(dayDate);
    dayEnd.setHours(endHour, 0, 0, 0);

    const visibleStart = blockStart < dayStart ? dayStart : blockStart;
    const visibleEnd = blockEnd > dayEnd ? dayEnd : blockEnd;

    const minutesFromStart = (visibleStart.getTime() - dayStart.getTime()) / (1000 * 60);
    const durationMinutes = (visibleEnd.getTime() - visibleStart.getTime()) / (1000 * 60);

    return {
      top: (minutesFromStart / slotDuration) * slotHeight,
      height: (durationMinutes / slotDuration) * slotHeight,
    };
  };

  return (
    <div className="flex flex-col border border-border rounded-lg overflow-hidden bg-background">
      {/* Header row: time label + 7 day columns */}
      <div className="flex border-b border-border bg-muted/50 sticky top-0 z-10">
        <div className="w-16 flex-shrink-0 border-r border-border p-2 text-xs font-medium text-muted-foreground">
          Czas
        </div>
        {weekDays.map((day, i) => {
          const isToday = isSameDay(day, today);
          return (
            <div
              key={i}
              className={`flex-1 min-w-[120px] border-r border-border last:border-r-0 p-2 text-sm font-medium cursor-pointer hover:bg-muted/80 transition-colors ${
                isToday ? "bg-primary/10" : ""
              }`}
              onClick={() => onDayClick(day)}
            >
              <div className={`text-center ${isToday ? "text-primary font-bold" : ""}`}>
                {DAY_NAMES[i]}
              </div>
              <div className={`text-center text-xs ${isToday ? "text-primary" : "text-muted-foreground"}`}>
                {day.getDate()}.{String(day.getMonth() + 1).padStart(2, "0")}
              </div>
            </div>
          );
        })}
      </div>

      {/* Grid body */}
      <div ref={scrollContainerRef} className="flex flex-1 overflow-auto">
        {/* Time labels */}
        <div className="w-16 flex-shrink-0 border-r border-border">
          {timeSlots.map((slot, idx) => (
            <div
              key={idx}
              className="border-b border-border last:border-b-0 px-2 py-1 text-xs text-muted-foreground text-right"
              style={{ height: slotHeight }}
            >
              {slot.displayTime}
            </div>
          ))}
        </div>

        {/* Day columns */}
        {weekDays.map((day, dayIdx) => {
          const dayEvents = eventsByDay.get(dayIdx) || [];
          const dayBlocks = blocksByDay.get(dayIdx) || [];
          const layoutItems = layoutEvents(dayEvents);
          const isToday = isSameDay(day, today);

          return (
            <div
              key={dayIdx}
              className={`flex-1 min-w-[120px] border-r border-border last:border-r-0 relative ${
                isToday ? "bg-primary/5" : ""
              }`}
              onDragStartCapture={handleColumnDragStartCapture}
              onDragOver={(e) => handleColumnDragOver(e, day, dayIdx, dayBlocks)}
              onDragLeave={handleColumnDragLeave}
              onDrop={(e) => handleColumnDrop(e, day, dayBlocks)}
            >
              {/* Slot backgrounds */}
              {timeSlots.map((slot, idx) => {
                const outside = isOutsideWorkingHours(day, slot.time);
                // timeSlots are built on weekStart, so the slot's hour is moved onto this day
                const slotTime = new Date(day);
                slotTime.setHours(slot.time.getHours(), slot.time.getMinutes(), 0, 0);
                // Past slots skip the per-employee check entirely
                // Not during a drag, as in the day view: the end of a drag never doubles as a click
                const freeIds =
                  onSlotClick && !draggedEvent && !isSlotPast(slotTime, slotDuration, today, renderNow)
                    ? getSlotFreeEmployeeIds(dayEvents, dayBlocks, slotTime)
                    : [];
                const canQuickAdd = freeIds.length > 0;
                const soleFree = freeIds.length === 1 ? employeesById.get(freeIds[0]!) : undefined;
                const dayLabel = `${DAY_NAMES[dayIdx]} ${day.getDate()}.${String(day.getMonth() + 1).padStart(2, "0")}`;
                const who = soleFree ? `${soleFree.firstName} ${soleFree.lastName}, ` : "";
                const isDropTarget =
                  Boolean(draggedEvent) && dropTarget?.dayIdx === dayIdx && dropTarget.index === idx;
                return (
                  <div
                    key={idx}
                    className={`border-b border-border last:border-b-0 ${
                      outside ? "bg-muted/40" : ""
                    } ${isDropTarget ? "bg-primary/15" : ""} ${
                      canQuickAdd
                        ? "cursor-pointer hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                        : ""
                    }`}
                    style={{ height: slotHeight }}
                    {...(canQuickAdd
                      ? {
                          role: "button",
                          tabIndex: 0,
                          "aria-label": `Dodaj wizytę: ${who}${dayLabel}, ${slot.displayTime}`,
                          onClick: () => activateSlot(slotTime, soleFree?.id),
                          onKeyDown: (e: React.KeyboardEvent) => handleSlotKeyDown(e, slotTime, soleFree?.id),
                        }
                      : {})}
                    data-time={slotTime.toISOString()}
                    data-slot-index={idx}
                    data-drop-target={isDropTarget ? "true" : undefined}
                    data-quick-add={canQuickAdd ? "true" : undefined}
                  >
                    {outside && (
                      <div
                        className="w-full h-full"
                        style={{
                          backgroundImage:
                            "repeating-linear-gradient(135deg, transparent, transparent 4px, rgba(0,0,0,0.04) 4px, rgba(0,0,0,0.04) 8px)",
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Time block overlays */}
              {dayBlocks.map((block) => {
                const { top, height } = getBlockPosition(block, day);
                if (height <= 0) return null;
                const config = getBlockStyle(block.blockType);
                return (
                  <div
                    key={`block-${block.id}-${dayIdx}`}
                    className="absolute left-0 right-0 pointer-events-none z-[1]"
                    style={{ top, height }}
                  >
                    <div
                      className="h-full mx-0.5 rounded-sm border-l-4 overflow-hidden"
                      style={{
                        backgroundColor: config.bg,
                        borderLeftColor: config.border,
                        backgroundImage: `repeating-linear-gradient(
                          135deg,
                          transparent,
                          transparent 6px,
                          ${config.stripe} 6px,
                          ${config.stripe} 12px
                        )`,
                      }}
                    >
                      <div
                        className="px-1 py-0.5 text-[10px] font-medium truncate"
                        style={{ color: config.border }}
                      >
                        {config.label}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Event overlays */}
              {layoutItems.map(({ event, col, totalCols }) => {
                const top = getEventTop(event, day);
                const height = getEventHeight(event);
                const widthPercent = 100 / totalCols;
                const leftPercent = col * widthPercent;
                // Cancelled below active, same as the day view (#164)
                const layer = event.appointment.status === "cancelled" ? "z-[1]" : "z-[2]";

                return (
                  <div
                    key={event.id}
                    className={`absolute ${layer}`}
                    style={{
                      top,
                      height,
                      left: `${leftPercent}%`,
                      width: `${widthPercent}%`,
                    }}
                  >
                    <CalendarEventComponent
                      event={event}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onClick={onEventClick}
                      {...(onEventCancel ? { onCancel: onEventCancel } : {})}
                      {...(onEventComplete ? { onComplete: onEventComplete } : {})}
                      colorMode={colorMode}
                    />
                  </div>
                );
              })}

              {/* Only today's column mounts a line, so the week runs a single minute clock */}
              {isToday && (
                <NowLine
                  day={day}
                  startHour={startHour}
                  endHour={endHour}
                  slotDuration={slotDuration}
                  slotHeight={slotHeight}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
