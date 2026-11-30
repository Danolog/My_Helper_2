"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";
import type { Employee } from "@/types/calendar";

/** Id of the panel (the day grid) the employee tabs control. */
export const EMPLOYEE_DAY_PANEL_ID = "calendar-employee-day-panel";

export function employeeTabId(employeeId: string): string {
  return `calendar-employee-tab-${employeeId}`;
}

interface EmployeeDayTabsProps {
  employees: Employee[];
  activeEmployeeId: string;
  onSelect: (employeeId: string) => void;
}

/**
 * Phone day view: one employee column at a time, picked from a scrollable row of
 * tabs (WAI-ARIA tabs pattern: roving tabindex, arrows / Home / End move and select).
 */
export function EmployeeDayTabs({ employees, activeEmployeeId, onSelect }: EmployeeDayTabsProps) {
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const focusAndSelect = (index: number) => {
    const target = employees[index];
    if (!target) return;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent, index: number) => {
    const last = employees.length - 1;
    const next =
      e.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : e.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    focusAndSelect(next);
  };

  return (
    <div
      role="tablist"
      aria-label="Pracownik"
      className="mb-3 flex gap-2 overflow-x-auto pb-1"
      data-testid="calendar-employee-tabs"
    >
      {employees.map((employee, index) => {
        const selected = employee.id === activeEmployeeId;
        return (
          <button
            key={employee.id}
            ref={(el) => {
              if (el) tabRefs.current.set(employee.id, el);
              else tabRefs.current.delete(employee.id);
            }}
            type="button"
            role="tab"
            id={employeeTabId(employee.id)}
            aria-selected={selected}
            aria-controls={EMPLOYEE_DAY_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            data-employee-id={employee.id}
            onClick={() => onSelect(employee.id)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={cn(
              "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            {employee.color && (
              // Employee color is salon data (the same dot as the legend), not a palette choice
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: employee.color }}
              />
            )}
            {employee.firstName} {employee.lastName}
          </button>
        );
      })}
    </div>
  );
}
