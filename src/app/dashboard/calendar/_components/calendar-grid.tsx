"use client";

import { CalendarLegend } from "@/components/calendar/calendar-legend";
import { TimeGrid } from "@/components/calendar/time-grid";
import { WeekTimeGrid } from "@/components/calendar/week-time-grid";
import { TableSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { useIsBelowMd } from "@/hooks/use-media-query";
import { getStartOfWeek } from "@/lib/date-utils";
import type { CalendarEvent, CalendarView, Employee, TimeBlock, WorkSchedule } from "@/types/calendar";
import { EMPLOYEE_DAY_PANEL_ID, EmployeeDayTabs, employeeTabId } from "./employee-day-tabs";

interface CalendarGridProps {
  currentDate: Date;
  currentView: CalendarView;
  loading: boolean;
  colorMode: "status" | "employee";
  employees: Employee[];
  filteredEmployees: Employee[];
  filteredEvents: CalendarEvent[];
  filteredTimeBlocks: TimeBlock[];
  workSchedules: WorkSchedule[];
  draggedEvent: CalendarEvent | null;
  dateDisplay: string;
  onDragStart: (event: CalendarEvent) => void;
  onDragEnd: () => void;
  onDrop: (employeeId: string, time: Date) => void;
  onEventClick: (event: CalendarEvent) => void;
  onEventCancel: (event: CalendarEvent) => void;
  onEventComplete: (event: CalendarEvent) => void;
  onDayClick: (date: Date) => void;
  onSlotClick: (time: Date, employeeId?: string) => void;
  /** Phone day view: employee whose column is shown (null = the first one) */
  mobileEmployeeId: string | null;
  onMobileEmployeeChange: (employeeId: string) => void;
  /** Read-only salon panel (D2): visits are not draggable; the server refuses a reschedule anyway. */
  readOnly?: boolean | undefined;
}

export function CalendarGrid({
  currentDate,
  currentView,
  loading,
  colorMode,
  employees,
  filteredEmployees,
  filteredEvents,
  filteredTimeBlocks,
  workSchedules,
  draggedEvent,
  dateDisplay,
  onDragStart,
  onDragEnd,
  onDrop,
  onEventClick,
  onEventCancel,
  onEventComplete,
  onDayClick,
  onSlotClick,
  mobileEmployeeId,
  onMobileEmployeeChange,
  readOnly = false,
}: CalendarGridProps) {
  // Below md the day grid shows one employee column (a column per employee needs
  // horizontal scrolling on a phone). With one employee there is nothing to pick.
  const isBelowMd = useIsBelowMd();
  const singleEmployee = currentView === "day" && isBelowMd && filteredEmployees.length > 1;
  // A remembered employee filtered out (or removed) falls back to the first column
  const activeEmployee = singleEmployee
    ? (filteredEmployees.find((emp) => emp.id === mobileEmployeeId) ?? filteredEmployees[0])
    : undefined;

  const dayEmployees = activeEmployee ? [activeEmployee] : filteredEmployees;
  const dayEvents = activeEmployee
    ? filteredEvents.filter((event) => event.employeeId === activeEmployee.id)
    : filteredEvents;
  const dayTimeBlocks = activeEmployee
    ? filteredTimeBlocks.filter((block) => block.employeeId === activeEmployee.id)
    : filteredTimeBlocks;

  const dayGrid = (
    <TimeGrid
      date={currentDate}
      employees={dayEmployees}
      events={dayEvents}
      workSchedules={workSchedules}
      timeBlocks={dayTimeBlocks}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
      onEventClick={onEventClick}
      onEventCancel={onEventCancel}
      onEventComplete={onEventComplete}
      onSlotClick={onSlotClick}
      draggedEvent={draggedEvent}
      colorMode={colorMode}
      dragDisabled={readOnly}
    />
  );

  return (
    <>
      {/* Current date display */}
      <div className="mb-4">
        <h2 className="text-lg font-medium capitalize">{dateDisplay}</h2>
      </div>

      {/* Legend */}
      <div className="mb-4">
        <CalendarLegend colorMode={colorMode} employees={employees} />
      </div>

      {/* Calendar grid */}
      {loading ? (
        <TableSkeleton rows={8} columns={5} label="Ładowanie kalendarza…" className="h-96 overflow-hidden" />
      ) : employees.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-96 text-center">
          <p className="text-muted-foreground mb-4">
            Brak pracowników w salonie. Dodaj pracowników, aby korzystać z kalendarza.
          </p>
          <Button variant="outline">Dodaj pracownika</Button>
        </div>
      ) : currentView === "day" ? (
        activeEmployee ? (
          <>
            <EmployeeDayTabs
              employees={filteredEmployees}
              activeEmployeeId={activeEmployee.id}
              onSelect={onMobileEmployeeChange}
            />
            <div
              role="tabpanel"
              id={EMPLOYEE_DAY_PANEL_ID}
              aria-labelledby={employeeTabId(activeEmployee.id)}
            >
              {dayGrid}
            </div>
          </>
        ) : (
          dayGrid
        )
      ) : (
        <WeekTimeGrid
          weekStart={getStartOfWeek(currentDate)}
          employees={filteredEmployees}
          events={filteredEvents}
          workSchedules={workSchedules}
          timeBlocks={filteredTimeBlocks}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDrop={onDrop}
          draggedEvent={draggedEvent}
          onEventClick={onEventClick}
          onEventCancel={onEventCancel}
          onEventComplete={onEventComplete}
          onDayClick={onDayClick}
          onSlotClick={onSlotClick}
          colorMode={colorMode}
          dragDisabled={readOnly}
        />
      )}
    </>
  );
}
