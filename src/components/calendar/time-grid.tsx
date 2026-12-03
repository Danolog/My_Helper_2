"use client";

import { useMemo, useRef, useState } from "react";
import type { CalendarEvent, Employee, TimeBlock, TimeSlot, WorkSchedule } from "@/types/calendar";
import { getBlockStyle } from "./calendar-constants";
import { CalendarEventComponent } from "./calendar-event";
import { getEventGeometry, getSlotHeight } from "./calendar-geometry";
import { canMoveAppointmentTo, getDropSlotIndex, getDurationMinutes, getGrabSlotOffset } from "./drop-slot";
import { NowLine, useScrollToNowOnOpen, useToday } from "./now-indicator";
import { isSlotPast } from "./slot-availability";

interface TimeGridProps {
  date: Date;
  employees: Employee[];
  events: CalendarEvent[];
  workSchedules?: WorkSchedule[];
  timeBlocks?: TimeBlock[];
  onDragStart: (event: CalendarEvent) => void;
  onDragEnd: () => void;
  onDrop: (employeeId: string, time: Date) => void;
  onEventClick: (event: CalendarEvent) => void;
  onEventCancel?: (event: CalendarEvent) => void;
  onEventComplete?: (event: CalendarEvent) => void;
  /** Click (or Enter/Space) on a free slot: quick add of an appointment at this time for this employee */
  onSlotClick?: (time: Date, employeeId: string) => void;
  draggedEvent: CalendarEvent | null;
  startHour?: number;
  endHour?: number;
  slotDuration?: number; // in minutes
  colorMode?: "employee" | "status"; // Color appointments by employee or status
  /** Read-only salon panel (D2): visits cannot be dragged (the server refuses a reschedule anyway). */
  dragDisabled?: boolean | undefined;
}

export function TimeGrid({
  date,
  employees,
  events,
  workSchedules = [],
  timeBlocks = [],
  onDragStart,
  onDragEnd,
  onDrop,
  onEventClick,
  onEventCancel,
  onEventComplete,
  onSlotClick,
  draggedEvent,
  startHour = 8,
  endHour = 20,
  slotDuration = 30,
  colorMode = "status",
  dragDisabled = false,
}: TimeGridProps) {
  // Generate time slots
  const timeSlots: TimeSlot[] = useMemo(() => {
    const slots: TimeSlot[] = [];
    const slotStart = new Date(date);
    slotStart.setHours(startHour, 0, 0, 0);
    const slotEnd = new Date(date);
    slotEnd.setHours(endHour, 0, 0, 0);

    let current = new Date(slotStart);
    while (current < slotEnd) {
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
  }, [date, startHour, endHour, slotDuration]);

  const slotHeight = getSlotHeight(slotDuration);

  // "Now" line: the clock lives in <NowLine>, so the grid itself does not re-render every minute
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const gridBodyRef = useRef<HTMLDivElement>(null);
  useScrollToNowOnOpen({
    containerRef: scrollContainerRef,
    contentRef: gridBodyRef,
    days: [date],
    scrollKey: date.toDateString(),
    startHour,
    endHour,
    slotDuration,
    slotHeight,
  });

  // Past slots (days before today, or already ended today) take no quick add. useToday()
  // re-renders the grid at midnight; within the day "now" is read at render and again on click,
  // so the grid does not need its own minute clock.
  const today = useToday();
  const renderNow = new Date();

  // Build schedule lookup: employeeId -> { startTime, endTime } for this day
  const dayOfWeek = date.getDay(); // 0=Sun, 1=Mon, etc.
  const employeeScheduleMap = useMemo(() => {
    const map: Record<string, { startTime: string; endTime: string } | null> = {};
    for (const emp of employees) {
      const schedule = workSchedules.find(
        (s) => s.employeeId === emp.id && s.dayOfWeek === dayOfWeek
      );
      map[emp.id] = schedule ? { startTime: schedule.startTime, endTime: schedule.endTime } : null;
    }
    return map;
  }, [employees, workSchedules, dayOfWeek]);

  // Check if a time slot is outside working hours for an employee
  const isOutsideWorkingHours = (employeeId: string, slotTime: Date): boolean => {
    const schedule = employeeScheduleMap[employeeId];
    // If no schedule defined, all hours are available (no restrictions)
    if (!schedule) return false;

    const slotHour = slotTime.getHours();
    const slotMinute = slotTime.getMinutes();
    const slotTimeStr = `${slotHour.toString().padStart(2, "0")}:${slotMinute.toString().padStart(2, "0")}`;

    // Outside working hours if before start or at/after end
    return slotTimeStr < schedule.startTime || slotTimeStr >= schedule.endTime;
  };

  // Check if employee has a day off (no schedule entry for this day)
  const isDayOff = (employeeId: string): boolean => {
    const hasScheduleEntries = workSchedules.some((s) => s.employeeId === employeeId);
    if (!hasScheduleEntries) return false; // No schedule = no restrictions
    return !workSchedules.some(
      (s) => s.employeeId === employeeId && s.dayOfWeek === dayOfWeek
    );
  };

  // Get events for a specific employee
  const getEmployeeEvents = (employeeId: string) => {
    return events.filter((event) => event.employeeId === employeeId);
  };

  // Get time blocks for a specific employee
  const getEmployeeTimeBlocks = (employeeId: string) => {
    return timeBlocks.filter((block) => block.employeeId === employeeId);
  };

  // Check if a slot overlaps with any time block for an employee
  const isBlockedByTimeBlock = (employeeId: string, slotTime: Date): boolean => {
    const slotEnd = new Date(slotTime.getTime() + slotDuration * 60 * 1000);
    return timeBlocks.some(
      (block) =>
        block.employeeId === employeeId &&
        new Date(block.startTime) < slotEnd &&
        new Date(block.endTime) > slotTime
    );
  };

  // A slot is taken when an appointment that still holds the time overlaps it
  // (a cancelled one gives its time back, the same rule as the booking collision check)
  const isOccupiedByEvent = (employeeEvents: CalendarEvent[], slotTime: Date): boolean => {
    const slotEnd = new Date(slotTime.getTime() + slotDuration * 60 * 1000);
    return employeeEvents.some(
      (event) =>
        event.appointment.status !== "cancelled" &&
        new Date(event.start) < slotEnd &&
        new Date(event.end) > slotTime
    );
  };

  // Quick add from a free slot. Slots are not quick-add targets while an event is dragged
  // (see canQuickAdd), so the end of a drag never doubles as a click. The past check is
  // repeated here: the render may be older than the click (slot ended since then).
  const activateSlot = (employeeId: string, slotTime: Date) => {
    if (!onSlotClick || isSlotPast(slotTime, slotDuration, today, new Date())) return;
    onSlotClick(slotTime, employeeId);
  };

  const handleSlotKeyDown = (e: React.KeyboardEvent, employeeId: string, slotTime: Date) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateSlot(employeeId, slotTime);
    }
  };

  // Calculate time block overlay position and height (same approach as events)
  const getTimeBlockPosition = (block: TimeBlock) => {
    const blockStart = new Date(block.startTime);
    const blockEnd = new Date(block.endTime);
    const dayStart = new Date(date);
    dayStart.setHours(startHour, 0, 0, 0);
    const dayEnd = new Date(date);
    dayEnd.setHours(endHour, 0, 0, 0);

    // Clamp to visible range so blocks spanning outside the grid still render correctly
    const visibleStart = blockStart < dayStart ? dayStart : blockStart;
    const visibleEnd = blockEnd > dayEnd ? dayEnd : blockEnd;

    const minutesFromStart = (visibleStart.getTime() - dayStart.getTime()) / (1000 * 60);
    const durationMinutes = (visibleEnd.getTime() - visibleStart.getTime()) / (1000 * 60);

    const top = (minutesFromStart / slotDuration) * slotHeight;
    const height = (durationMinutes / slotDuration) * slotHeight;

    return { top, height };
  };

  // Same scale as the week view, so a tile is exactly as tall as the slots it covers
  const getEventPosition = (event: CalendarEvent) =>
    getEventGeometry(event.start, event.end, date, startHour);

  // Slot highlighted under a dragged appointment (hover styles do not apply during a native drag)
  const [dropTarget, setDropTarget] = useState<{ employeeId: string; index: number } | null>(null);

  // Slots between the dragged card's top edge and the point where it was grabbed. A ref, not
  // state: it is read on every dragover and never drawn.
  const grabSlotsRef = useRef(0);
  const handleColumnDragStartCapture = (e: React.DragEvent<HTMLElement>) => {
    grabSlotsRef.current = getGrabSlotOffset(e, slotHeight);
  };

  // Drops are taken by the whole employee column, so a drop on an appointment card (which
  // covers the slots) still lands in the right slot: the one the card's top moves to. The
  // whole visit has to fit: in working hours (not a day off), clear of time blocks, and not
  // starting in the past. Without a dragged appointment (a file dragged in from the desktop)
  // nothing is accepted.
  const getDropSlot = (e: React.DragEvent<HTMLElement>, employeeId: string): number | null => {
    if (!draggedEvent) return null;
    const index = getDropSlotIndex(e, slotHeight, timeSlots.length, grabSlotsRef.current);
    const slot = index === null ? undefined : timeSlots[index];
    if (index === null || !slot) return null;
    const allowed = canMoveAppointmentTo({
      employeeId,
      start: slot.time,
      durationMinutes: getDurationMinutes(draggedEvent),
      workSchedules,
      timeBlocks,
      now: new Date(),
    });
    return allowed ? index : null;
  };

  const handleColumnDragOver = (e: React.DragEvent<HTMLElement>, employeeId: string) => {
    const index = getDropSlot(e, employeeId);
    if (index === null) {
      if (dropTarget) setDropTarget(null);
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (dropTarget?.employeeId !== employeeId || dropTarget.index !== index) {
      setDropTarget({ employeeId, index });
    }
  };

  const handleColumnDragLeave = (e: React.DragEvent<HTMLElement>) => {
    // Leaving for a child (slot, card) is not leaving the column
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setDropTarget(null);
  };

  const handleColumnDrop = (e: React.DragEvent<HTMLElement>, employeeId: string) => {
    const index = getDropSlot(e, employeeId);
    setDropTarget(null);
    const slot = index === null ? undefined : timeSlots[index];
    if (!slot) return;
    e.preventDefault();
    onDrop(employeeId, slot.time);
  };

  return (
    <div ref={scrollContainerRef} className="border border-border rounded-lg overflow-auto bg-background" role="grid" aria-label="Kalendarz wizyt">
      <div className="flex flex-col min-w-fit">
      {/* Header with employee names */}
      <div className="flex border-b border-border bg-muted/50 sticky top-0 z-10">
        <div className="w-20 flex-shrink-0 border-r border-border p-2 text-xs font-medium text-muted-foreground sticky left-0 bg-muted/50 z-[5]">
          Czas
        </div>
        {employees.map((employee) => {
          const empDayOff = isDayOff(employee.id);
          const empSchedule = employeeScheduleMap[employee.id];
          return (
            <div
              key={employee.id}
              className="flex-1 min-w-[150px] border-r border-border last:border-r-0 p-2 text-sm font-medium truncate"
              style={{ borderTopColor: employee.color || "#3b82f6", borderTopWidth: 3 }}
            >
              <div>{employee.firstName} {employee.lastName}</div>
              {empDayOff ? (
                <div className="text-[10px] text-red-500 font-normal">Dzień wolny</div>
              ) : empSchedule ? (
                <div className="text-[10px] text-muted-foreground font-normal">
                  {empSchedule.startTime} - {empSchedule.endTime}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Time slots grid */}
      <div ref={gridBodyRef} className="flex flex-1 relative">
        {/* Time labels column */}
        <div className="w-20 flex-shrink-0 border-r border-border sticky left-0 bg-background z-[5]">
          {timeSlots.map((slot, index) => (
            <div
              key={index}
              className="border-b border-border last:border-b-0 px-2 py-1 text-xs text-muted-foreground text-right"
              style={{ height: slotHeight }}
            >
              {slot.displayTime}
            </div>
          ))}
        </div>

        {/* Employee columns */}
        {employees.map((employee) => {
          const employeeEvents = getEmployeeEvents(employee.id);
          const employeeBlocks = getEmployeeTimeBlocks(employee.id);
          const empDayOff = isDayOff(employee.id);

          return (
            <div
              key={employee.id}
              className="flex-1 min-w-[150px] border-r border-border last:border-r-0 relative"
              onDragStartCapture={handleColumnDragStartCapture}
              onDragOver={(e) => handleColumnDragOver(e, employee.id)}
              onDragLeave={handleColumnDragLeave}
              onDrop={(e) => handleColumnDrop(e, employee.id)}
            >
              {/* Time slots */}
              {timeSlots.map((slot, index) => {
                const outsideHours = empDayOff || isOutsideWorkingHours(employee.id, slot.time);
                const blocked = isBlockedByTimeBlock(employee.id, slot.time);
                const isDropDisabled = outsideHours || blocked;
                const isDropTarget =
                  Boolean(draggedEvent) && dropTarget?.employeeId === employee.id && dropTarget.index === index;
                // Quick add only in free, future slots and not during a drag: outside hours, blocked,
                // occupied and past slots stay inert (and without hover classes that would fight the
                // drop highlight)
                const canQuickAdd =
                  Boolean(onSlotClick) &&
                  !draggedEvent &&
                  !isDropDisabled &&
                  !isSlotPast(slot.time, slotDuration, today, renderNow) &&
                  !isOccupiedByEvent(employeeEvents, slot.time);
                return (
                  <div
                    key={index}
                    className={`
                      border-b border-border last:border-b-0 relative
                      ${outsideHours
                        ? "bg-muted/40"
                        : draggedEvent && !blocked
                          ? "hover:bg-primary/10"
                          : ""
                      }
                      ${isDropTarget ? "bg-primary/15" : ""}
                      ${canQuickAdd
                        ? "cursor-pointer hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                        : ""
                      }
                      transition-colors
                    `}
                    style={{ height: slotHeight }}
                    {...(canQuickAdd
                      ? {
                          role: "button",
                          tabIndex: 0,
                          "aria-label": `Dodaj wizytę: ${employee.firstName} ${employee.lastName}, ${slot.displayTime}`,
                          onClick: () => activateSlot(employee.id, slot.time),
                          onKeyDown: (e: React.KeyboardEvent) => handleSlotKeyDown(e, employee.id, slot.time),
                        }
                      : {})}
                    data-employee-id={employee.id}
                    data-time={slot.time.toISOString()}
                    data-slot-index={index}
                    data-drop-target={isDropTarget ? "true" : undefined}
                    data-outside-hours={outsideHours ? "true" : undefined}
                    data-time-blocked={blocked ? "true" : undefined}
                    data-quick-add={canQuickAdd ? "true" : undefined}
                  >
                    {outsideHours && (
                      <div className="absolute inset-0 flex items-center justify-center">
                        <div
                          className="w-full h-full"
                          style={{
                            backgroundImage:
                              "repeating-linear-gradient(135deg, transparent, transparent 4px, rgba(0,0,0,0.04) 4px, rgba(0,0,0,0.04) 8px)",
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Time block overlays - rendered below events so events still show on top */}
              {employeeBlocks.map((block) => {
                const { top, height } = getTimeBlockPosition(block);
                const config = getBlockStyle(block.blockType);
                // Skip rendering if the block has no visible height (fully outside grid range)
                if (height <= 0) return null;
                return (
                  <div
                    key={`block-${block.id}`}
                    className="absolute left-0 right-0 pointer-events-none z-[1]"
                    style={{ top, height }}
                    data-testid="time-block-overlay"
                    data-block-type={block.blockType}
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
                        className="px-2 py-1 text-xs font-medium truncate"
                        style={{ color: config.border }}
                      >
                        {config.label}
                        {block.reason && (
                          <span className="font-normal opacity-80"> - {block.reason}</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Events overlay - cancelled events sit one layer lower so they never
                  intercept clicks meant for an active event in the same slot (#164) */}
              {employeeEvents.map((event) => {
                const { top, height } = getEventPosition(event);
                const layer = event.appointment.status === "cancelled" ? "z-[1]" : "z-[2]";
                return (
                  <div
                    key={event.id}
                    className={`absolute left-0 right-0 ${layer}`}
                    style={{ top, height }}
                  >
                    <CalendarEventComponent
                      event={event}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onClick={onEventClick}
                      {...(onEventCancel ? { onCancel: onEventCancel } : {})}
                      {...(onEventComplete ? { onComplete: onEventComplete } : {})}
                      colorMode={colorMode}
                      dragDisabled={dragDisabled}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}

        {/* One line across all employee columns (they all show the same day), after the time labels */}
        <NowLine
          day={date}
          startHour={startHour}
          endHour={endHour}
          slotDuration={slotDuration}
          slotHeight={slotHeight}
          className="left-20 right-0"
        />
      </div>
      </div>
    </div>
  );
}
