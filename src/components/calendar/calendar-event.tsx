"use client";

import { memo } from "react";
import { Coins } from "lucide-react";
import { useDraggable } from "@/hooks/use-draggable";
import { STATUS_TOKEN, TINT, type AppointmentStatus, type StatusToken } from "@/lib/status-tint";
import type { CalendarEvent } from "@/types/calendar";
import { isCompactEvent } from "./calendar-geometry";

interface CalendarEventProps {
  event: CalendarEvent;
  onDragStart: (event: CalendarEvent) => void;
  onDragEnd: () => void;
  onClick: (event: CalendarEvent) => void;
  onCancel?: (event: CalendarEvent) => void;
  onComplete?: (event: CalendarEvent) => void;
  colorMode?: "employee" | "status"; // Color by employee or by status
  /**
   * Read-only salon panel (D2): no visit can be dragged to a new time. Convenience only:
   * the server refuses the reschedule anyway (403 SALON_READ_ONLY).
   */
  dragDisabled?: boolean | undefined;
}

interface StatusStyle {
  /** Theme token behind the status (globals.css), named for tests and docs. */
  token: StatusToken;
  /** Block surface: 15% of the token mixed into --card, so the block stays opaque
   * over hatched off-hours and "today" tints. The share is pinned by the contrast
   * test in __tests__/lib/theme-contrast.test.ts (text-foreground on this surface). */
  surface: string;
  /** Left bar in the token's full colour. */
  bar: string;
  /** Small swatch/dot in the token's full colour (employee mode, legend). */
  dot: string;
  /** Text colour on the surface; both pairs are in the contrast test. */
  text: "text-foreground" | "text-muted-foreground";
}

// Status → token and the literal class names live in src/lib/status-tint.ts, shared with
// the "Today" badges and the client portal, so one visit has one colour everywhere.
function statusStyle(status: AppointmentStatus): StatusStyle {
  const token = STATUS_TOKEN[status];
  const { surface, bar, dot, text } = TINT[token];
  return { token, surface, bar, dot, text };
}

const STATUS_COLORS: Record<AppointmentStatus, StatusStyle> = {
  scheduled: statusStyle("scheduled"),
  confirmed: statusStyle("confirmed"),
  completed: statusStyle("completed"),
  cancelled: statusStyle("cancelled"),
  no_show: statusStyle("no_show"),
};

// Status labels for display
const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Zaplanowana",
  confirmed: "Potwierdzona",
  completed: "Zakończona",
  cancelled: "Anulowana",
  no_show: "Nie przyszedł",
};

export const CalendarEventComponent = memo(function CalendarEventComponent({
  event,
  onDragStart,
  onDragEnd,
  onClick,
  onCancel,
  onComplete,
  colorMode = "status",
  dragDisabled = false,
}: CalendarEventProps) {
  const { isDragging, dragProps } = useDraggable({
    onDragStart: () => onDragStart(event),
    onDragEnd: () => onDragEnd(),
  });

  const startTime = new Date(event.start);
  const endTime = new Date(event.end);
  const duration = (endTime.getTime() - startTime.getTime()) / (1000 * 60); // minutes
  // The grid wrapper sets the height from the visit length; short visits have room for one line only.
  const isCompact = isCompactEvent(duration);

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString("pl-PL", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Get color based on mode
  const status = event.appointment.status || "scheduled";
  const statusColors = STATUS_COLORS[status] || STATUS_COLORS.scheduled;

  const isStatusMode = colorMode === "status";
  // Employee mode keeps the salon's own employee colour with white text, as before.
  const employeeColor = event.employeeColor || "#3b82f6";

  const isCancelled = status === "cancelled";
  // Dimming only on salon colours; on theme surfaces it would push text below WCAG AA.
  const secondaryTextClass = isStatusMode ? "" : "opacity-80";

  // Check if appointment is draggable (only scheduled or confirmed can be rescheduled)
  const isDraggable = !dragDisabled && (status === "scheduled" || status === "confirmed");
  const isCancellable = status === "scheduled" || status === "confirmed";
  const isCompletable = status === "scheduled" || status === "confirmed";

  // Same deposit-amount check as the deposit card in the appointment window,
  // so the calendar and the window never disagree about whether a deposit exists.
  const hasDeposit = Boolean(
    event.appointment.depositAmount && parseFloat(event.appointment.depositAmount) > 0
  );
  // Only scheduled or confirmed visits get the marker; completed, cancelled and no-show visits never show it.
  const isDepositPending =
    hasDeposit &&
    event.appointment.depositPaid === false &&
    (status === "scheduled" || status === "confirmed");

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Only keys pressed on the event itself. Enter/Space on the inner complete/cancel
    // buttons must keep their native click instead of opening details (#164).
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onClick(event);
    }
  };

  const clientName = event.appointment.client
    ? `${event.appointment.client.firstName} ${event.appointment.client.lastName}`
    : "";
  const ariaLabel = `${event.title}, ${formatTime(startTime)}-${formatTime(endTime)}${clientName ? `, ${clientName}` : ""}, ${STATUS_LABELS[status]}${isDepositPending ? ", czeka na zadatek" : ""}`;

  return (
    <div
      {...(isDraggable ? dragProps : {})}
      onClick={(e) => {
        e.stopPropagation();
        onClick(event);
      }}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      // The one-line tile hides the service name and status label; the tooltip keeps them reachable by mouse.
      title={isCompact ? ariaLabel : undefined}
      className={`
        group/event absolute left-1 right-1 top-0 h-full rounded-md px-2 text-xs overflow-hidden
        ${isCompact ? "py-0.5 leading-4" : "py-1"}
        transition-all duration-200 border-l-4
        ${isDraggable ? "cursor-pointer pointer-fine:cursor-grab" : "cursor-pointer"}
        ${isDragging ? "opacity-50 cursor-grabbing shadow-lg scale-105 z-50" : "hover:shadow-md"}
        ${isStatusMode ? `${statusColors.surface} ${statusColors.bar} ${statusColors.text}` : "text-white"}
        ${isCancelled && !isStatusMode ? "opacity-60" : ""}
        focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1
      `}
      style={{
        // In status mode the colours come from the classes above; employee mode
        // needs inline colours because they are salon data, not theme tokens.
        ...(isStatusMode
          ? {}
          : {
              backgroundColor: employeeColor,
              borderLeftColor: employeeColor,
              backgroundImage: isCancelled
                ? "repeating-linear-gradient(45deg, transparent, transparent 5px, rgba(0,0,0,0.1) 5px, rgba(0,0,0,0.1) 10px)"
                : undefined,
            }),
      }}
      data-event-id={event.id}
      data-status={status}
      data-compact={isCompact ? "true" : undefined}
    >
      <div className="flex items-center gap-1">
        <div className={`font-medium truncate flex-1 ${isCancelled ? "line-through" : ""}`}>
          {isCompact ? `${formatTime(startTime)} ${clientName || event.title}` : event.title}
        </div>
        {/* Deposit pending marker - in the title row so it stays visible on short visits */}
        {isDepositPending && (
          <span
            className="shrink-0 w-4 h-4 rounded-full bg-card text-warning border border-border flex items-center justify-center"
            title="Czeka na zadatek"
            data-testid="deposit-pending-marker"
          >
            <Coins className="w-3 h-3" aria-hidden="true" />
            <span className="sr-only">Czeka na zadatek</span>
          </span>
        )}
        {/* Complete button - appears on hover for completable appointments */}
        {isCompletable && onComplete && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onComplete(event);
            }}
            className="[@media(hover:none)]:hidden opacity-0 group-hover/event:opacity-100 focus:opacity-100 transition-opacity shrink-0 w-4 h-4 rounded-full bg-white/30 hover:bg-success hover:text-success-foreground flex items-center justify-center"
            title="Zakończ wizytę"
            aria-label={`Zakończ wizytę: ${event.title}`}
            data-testid="complete-event-btn"
          >
            <span className="text-[10px] leading-none font-bold">✓</span>
          </button>
        )}
        {/* Cancel button - appears on hover for cancellable appointments */}
        {isCancellable && onCancel && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCancel(event);
            }}
            className="[@media(hover:none)]:hidden opacity-0 group-hover/event:opacity-100 focus:opacity-100 transition-opacity shrink-0 w-4 h-4 rounded-full bg-white/30 hover:bg-destructive hover:text-destructive-foreground flex items-center justify-center"
            title="Anuluj wizytę"
            aria-label={`Anuluj wizytę: ${event.title}`}
            data-testid="cancel-event-btn"
          >
            <span className="text-[10px] leading-none font-bold">✕</span>
          </button>
        )}
        {/* Status indicator dot for employee color mode */}
        {colorMode === "employee" && (
          <div
            className={`w-2 h-2 rounded-full flex-shrink-0 ring-1 ring-white/70 ${statusColors.dot}`}
            title={STATUS_LABELS[status]}
            data-testid="status-dot"
          />
        )}
      </div>
      {!isCompact && (
        <>
          <div className={`${secondaryTextClass} truncate`}>
            {formatTime(startTime)} - {formatTime(endTime)}
          </div>
          {event.appointment.client && (
            <div className={`${secondaryTextClass} truncate`}>
              {event.appointment.client.firstName} {event.appointment.client.lastName}
            </div>
          )}
          {/* Status label for cancelled/completed; in the one-line tile the colour and aria-label carry it */}
          {(isCancelled || status === "completed" || status === "no_show") && (
            <div className={`text-[10px] ${isStatusMode ? "" : "opacity-90"} mt-0.5 font-medium uppercase tracking-wide`}>
              {STATUS_LABELS[status]}
            </div>
          )}
        </>
      )}
    </div>
  );
}, (prev, next) => {
  return (
    prev.event.id === next.event.id &&
    prev.event.appointment.status === next.event.appointment.status &&
    // A moved visit keeps its id; without the times the card would keep showing the old hours.
    new Date(prev.event.start).getTime() === new Date(next.event.start).getTime() &&
    new Date(prev.event.end).getTime() === new Date(next.event.end).getTime() &&
    // Deposit fields drive the pending marker; without them a marked payment would not re-render.
    prev.event.appointment.depositAmount === next.event.appointment.depositAmount &&
    prev.event.appointment.depositPaid === next.event.appointment.depositPaid &&
    prev.event.employeeColor === next.event.employeeColor &&
    prev.colorMode === next.colorMode &&
    prev.dragDisabled === next.dragDisabled &&
    prev.onDragStart === next.onDragStart &&
    prev.onDragEnd === next.onDragEnd &&
    prev.onClick === next.onClick &&
    prev.onCancel === next.onCancel &&
    prev.onComplete === next.onComplete
  );
});

// Export status colors for legend component
export { STATUS_COLORS, STATUS_LABELS };
export type { AppointmentStatus, StatusStyle };
