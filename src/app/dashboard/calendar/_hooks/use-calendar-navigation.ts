"use client";

import { useState, useCallback, useEffect, useRef, type RefObject } from "react";
import { toast } from "sonner";
import {
  APPOINTMENT_TOAST_ID,
  appointmentClientInfo,
  appointmentToastDescription,
} from "@/components/calendar/appointment-toast-description";
import { usePlanFeatureState } from "@/components/dashboard/plan-scope-provider";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { mutationFetch } from "@/lib/api-client";
import { CLIENT_AUTO_BLOCKED_TOAST, isNoShowClientAutoBlocked } from "@/lib/client-block";
import { getStartOfWeek, getEndOfWeek } from "@/lib/date-utils";
import { RECEPTION_TAKES_NO_BOOKINGS_MESSAGE, refusesBookings } from "@/lib/employee-roles";
import { NO_SHOW_LABEL, canMarkNoShow, noShowErrorToastMessage } from "@/lib/no-show";
import type { CalendarEvent, CalendarView, Employee, TimeBlock } from "@/types/calendar";

const NO_SHOW_GENERIC_ERROR = "Nie udało się oznaczyć wizyty";

/** Id komunikatu „Recepcja nie przyjmuje wizyt”: kolejne kliknięcia podmieniają go zamiast mnożyć. */
const RECEPTION_TOAST_ID = "calendar-reception-takes-no-bookings";

/** Values a clicked free slot hands to the new-appointment dialog. */
export interface NewAppointmentDefaults {
  date: Date;
  /** HH:MM, the format of the dialog's time input */
  time: string;
  employeeId: string | undefined;
}

/** Local HH:MM of a slot start (the grid builds slots in local time). */
export function formatSlotTime(time: Date): string {
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

interface CalendarNavigationOptions {
  /**
   * Odświeżenie wizyt po zmianie z okienka wizyty („Nie przyszedł”). Ref, nie
   * funkcja: dane kalendarza powstają po tym hooku, a stały obiekt nie
   * odtwarza `handleEventClick` (memo wizyt w siatce) przy każdym renderze.
   */
  appointmentsChangedRef?: RefObject<(() => void) | null>;
  /**
   * Osoby z kolumn kalendarza (z rolą). Ref z tego samego powodu co wyżej: lista
   * powstaje po tym hooku. Klik w kolumnę i upuszczenie wizyty u osoby, która
   * nie przyjmuje wizyt (recepcja przy włączonym przełączniku planów), kończą
   * się komunikatem zamiast okna. Bez refa: bez tej kontroli (decyduje serwer).
   */
  employeesRef?: RefObject<readonly Employee[] | null>;
  /**
   * Phone (below md): the week grid (7 × columns) is unreadable there, so the
   * view is always "day". The chosen view is kept and comes back on a wide screen.
   */
  forceDayView?: boolean;
}

/**
 * POST /api/appointments/[id]/no-show z okienka wizyty w kalendarzu.
 *
 * `inFlight` blokuje przycisk na czas żądania: przycisk okienka sonnera nie ma
 * stanu `disabled`, a podwójne kliknięcie (albo kliknięcie w okienku otwartym
 * ponownie dla tej samej wizyty) wysłałoby drugi POST i drugi toast sukcesu.
 * Kolejne kliknięcia dla tej wizyty są ignorowane do końca odpowiedzi.
 */
async function markNoShowFromCalendar(
  appointmentId: string,
  inFlight: Set<string>,
  onChanged: () => void
) {
  if (inFlight.has(appointmentId)) return;
  inFlight.add(appointmentId);
  try {
    const res = await mutationFetch(`/api/appointments/${appointmentId}/no-show`, { method: "POST" });
    const data = (await res.json().catch(() => null)) as
      | { success?: boolean; error?: unknown; data?: unknown }
      | null;
    if (res.ok && data?.success === true) {
      toast.success(`Wizyta oznaczona: „${NO_SHOW_LABEL}”`);
      if (isNoShowClientAutoBlocked(data.data)) toast.info(CLIENT_AUTO_BLOCKED_TOAST);
      onChanged();
      return;
    }
    toast.error(noShowErrorToastMessage(res.status, data?.error, NO_SHOW_GENERIC_ERROR));
  } catch {
    toast.error(NO_SHOW_GENERIC_ERROR);
  } finally {
    inFlight.delete(appointmentId);
  }
}

export function useCalendarNavigation(options: CalendarNavigationOptions = {}) {
  const { appointmentsChangedRef, employeesRef, forceDayView = false } = options;
  const role = useSalonRole();
  // Magazyn jest w planie Pro: na Basic okno zakończenia nie pyta o materiały.
  const inventoryAvailable = usePlanFeatureState("inventory") === "available";
  // Wizyty, dla których trwa POST „Nie przyszedł” z okienka (blokada na czas żądania).
  const noShowInFlightRef = useRef<Set<string>>(new Set());

  // Okienko wizyty nie zamyka się samo, a Toaster siedzi w układzie głównym:
  // bez tego zostałoby na innej stronie po wyjściu z kalendarza menu.
  useEffect(() => () => {
    toast.dismiss(APPOINTMENT_TOAST_ID);
  }, []);
  const [currentDate, setCurrentDate] = useState(new Date());
  const [chosenView, setCurrentView] = useState<CalendarView>("day");
  const currentView: CalendarView = forceDayView ? "day" : chosenView;

  // Phone day view: employee column picked in the tabs, kept across date changes
  const [mobileEmployeeId, setMobileEmployeeId] = useState<string | null>(null);

  // Employee filter: "all" shows all employees, or a specific employee ID
  const [selectedEmployeeFilter, setSelectedEmployeeFilter] = useState<string>("all");

  // Color mode: "status" for status-based colors, "employee" for employee-based colors
  const [colorMode, setColorMode] = useState<"status" | "employee">("status");

  // Drag & drop state
  const [draggedEvent, setDraggedEvent] = useState<CalendarEvent | null>(null);

  // Reschedule dialog state
  const [rescheduleDialogOpen, setRescheduleDialogOpen] = useState(false);
  const [pendingReschedule, setPendingReschedule] = useState<{
    event: CalendarEvent;
    newStartTime: Date;
    newEmployeeId: string;
  } | null>(null);
  const [isRescheduling, setIsRescheduling] = useState(false);

  // New appointment dialog state
  const [newAppointmentDialogOpen, setNewAppointmentDialogOpen] = useState(false);

  // Pre-fill from a clicked free slot; null when the dialog is opened from the toolbar
  const [newAppointmentDefaults, setNewAppointmentDefaults] = useState<NewAppointmentDefaults | null>(null);

  // Schedule next appointment data (from complete dialog)
  const [scheduleNextData, setScheduleNextData] = useState<{
    clientId: string;
    serviceId: string;
    employeeId: string;
    suggestedDate: string;
  } | null>(null);

  // Block time dialog state
  const [blockTimeDialogOpen, setBlockTimeDialogOpen] = useState(false);

  // Cancel appointment dialog state
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelAppointmentId, setCancelAppointmentId] = useState<string | null>(null);

  // Complete appointment dialog state
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const [completeAppointment, setCompleteAppointment] = useState<CalendarEvent["appointment"] | null>(null);
  const [completeMaterials, setCompleteMaterials] = useState<Array<{id: string; product: {name: string; pricePerUnit: string | null; unit: string | null;} | null; quantityUsed: string;}>>([]);

  // Navigation handlers
  const goToPrevious = () => {
    const step = currentView === "week" ? 7 : 1;
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      newDate.setDate(newDate.getDate() - step);
      return newDate;
    });
  };

  const goToNext = () => {
    const step = currentView === "week" ? 7 : 1;
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      newDate.setDate(newDate.getDate() + step);
      return newDate;
    });
  };

  const goToToday = () => {
    setCurrentDate(new Date());
  };

  // Toggle color mode
  const toggleColorMode = () => {
    setColorMode((prev) => (prev === "status" ? "employee" : "status"));
  };

  // Drag handlers
  const handleDragStart = useCallback((event: CalendarEvent) => {
    setDraggedEvent(event);
  }, []);

  const handleDragEnd = useCallback(() => {
    // Only clear if not opening dialog
    if (!rescheduleDialogOpen) {
      setDraggedEvent(null);
    }
  }, [rescheduleDialogOpen]);

  // Kolumna osoby, która nie przyjmuje wizyt (recepcja): okno wizyty proponowałoby
  // ją jako wykonawcę, a serwer odmówiłby ogólnym komunikatem.
  const columnRefusesBookings = useCallback(
    (employeeId: string | undefined) => refusesBookings(employeesRef?.current ?? [], employeeId),
    [employeesRef]
  );

  const handleDrop = useCallback((employeeId: string, time: Date) => {
    setDraggedEvent((current) => {
      if (!current) return current;
      // Dropped back where it started (a short drag over its own card): nothing to move
      if (current.employeeId === employeeId && new Date(current.start).getTime() === time.getTime()) {
        return null;
      }
      // Na kolumnę recepcji nie przenosimy. Wizyta umówiona u niej wcześniej może
      // zmienić godzinę we własnej kolumnie (edycja też zostawia obecnego wykonawcę).
      if (current.employeeId !== employeeId && columnRefusesBookings(employeeId)) {
        // Stałe id: updater w trybie StrictMode biegnie dwa razy, komunikat ma być jeden.
        toast.info(RECEPTION_TAKES_NO_BOOKINGS_MESSAGE, { id: RECEPTION_TOAST_ID });
        return null;
      }
      setPendingReschedule({
        event: current,
        newStartTime: time,
        newEmployeeId: employeeId,
      });
      setRescheduleDialogOpen(true);
      return current;
    });
  }, [columnRefusesBookings]);

  // Toolbar "Nowa wizyta": empty form, as before quick add existed
  const openNewAppointment = useCallback(() => {
    setNewAppointmentDefaults(null);
    setNewAppointmentDialogOpen(true);
  }, []);

  // Free slot clicked in the grid: open the dialog pre-filled with its date, time and employee
  const handleSlotClick = useCallback((time: Date, employeeId?: string) => {
    if (columnRefusesBookings(employeeId)) {
      toast.info(RECEPTION_TAKES_NO_BOOKINGS_MESSAGE, { id: RECEPTION_TOAST_ID });
      return;
    }
    setScheduleNextData(null);
    setNewAppointmentDefaults({ date: time, time: formatSlotTime(time), employeeId });
    setNewAppointmentDialogOpen(true);
  }, [columnRefusesBookings]);

  // Handle opening cancel dialog
  const handleCancelAppointment = useCallback((appointmentId: string) => {
    setCancelAppointmentId(appointmentId);
    setCancelDialogOpen(true);
  }, []);

  // Handle opening complete dialog
  const handleCompleteAppointment = useCallback(async (event: CalendarEvent) => {
    setCompleteAppointment(event.appointment);
    if (!inventoryAvailable) {
      setCompleteMaterials([]);
      setCompleteDialogOpen(true);
      return;
    }
    // Fetch materials for this appointment
    try {
      const res = await fetch(`/api/appointments/${event.id}/materials`);
      const data = await res.json();
      if (data.success) {
        setCompleteMaterials(data.data.map((m: { id: string; quantityUsed: string; product: { name: string; pricePerUnit: string | null; unit: string | null } | null }) => ({
          id: m.id,
          product: m.product ? {
            name: m.product.name,
            pricePerUnit: m.product.pricePerUnit,
            unit: m.product.unit,
          } : null,
          quantityUsed: m.quantityUsed,
        })));
      }
    } catch {
      setCompleteMaterials([]);
    }
    setCompleteDialogOpen(true);
  }, [inventoryAvailable]);

  // Stable callbacks for event cancel/complete (wrapping event -> appointmentId)
  const handleEventCancel = useCallback((event: CalendarEvent) => {
    handleCancelAppointment(event.id);
  }, [handleCancelAppointment]);

  const handleEventComplete = useCallback((event: CalendarEvent) => {
    handleCompleteAppointment(event);
  }, [handleCompleteAppointment]);

  // Event click handler - shows details with action buttons
  const handleEventClick = useCallback((event: CalendarEvent) => {
    const statusLabels: Record<string, string> = {
      scheduled: "Zaplanowana",
      confirmed: "Potwierdzona",
      completed: "Zakończona",
      cancelled: "Anulowana",
      no_show: NO_SHOW_LABEL,
    };

    const clientInfo = appointmentClientInfo(event.appointment);
    const statusInfo = `Status: ${statusLabels[event.appointment.status] || event.appointment.status}`;

    // Check if the client has allergies or preferences
    const clientAllergies = event.appointment.client?.allergies;
    const clientPreferences = event.appointment.client?.preferences;
    const hasAllergies = clientAllergies && clientAllergies.trim().length > 0;
    const hasPreferences = clientPreferences && clientPreferences.trim().length > 0;

    let description = `${clientInfo} | ${statusInfo}`;
    if (hasPreferences) {
      description += `\nPreferencje: ${clientPreferences}`;
    }
    if (hasAllergies) {
      description += `\nUWAGA ALERGIE: ${clientAllergies}`;
    }

    // Show "Complete" button for completable appointments (scheduled/confirmed)
    const isCompletable = event.appointment.status === "scheduled" || event.appointment.status === "confirmed";

    // Drugi przycisk okienka: „Nie przyszedł” dla wizyty minionej albo
    // dzisiejszej (właściciel i recepcja). Podpowiedź — decyduje serwer.
    // Cofnięcie jest w szczegółach wizyty.
    const noShowButton = canMarkNoShow({
      role,
      status: event.appointment.status,
      startTime: event.start,
    })
      ? {
          label: NO_SHOW_LABEL,
          onClick: () => {
            void markNoShowFromCalendar(event.id, noShowInFlightRef.current, () =>
              appointmentsChangedRef?.current?.()
            );
          },
        }
      : undefined;

    // Szczegóły wizyty zawsze przez odnośnik w opisie (przyciski zajmują
    // „Zakończ wizytę” i „Nie przyszedł”).
    // Okienko nie zamyka się samo: na telefonie znikało, zanim dało się
    // stuknąć „Szczegóły wizyty”. Zamyka je krzyżyk, odnośnik albo przycisk.
    // Jedno okienko naraz (stałe id); action i cancel zawsze wpisane jawnie,
    // bo sonner scala dane okienka o tym samym id (zob. APPOINTMENT_TOAST_ID).
    const toastOptions = {
      id: APPOINTMENT_TOAST_ID,
      duration: Infinity,
      closeButton: true,
      description: appointmentToastDescription(description, event.id, () =>
        toast.dismiss(APPOINTMENT_TOAST_ID)
      ),
      action: isCompletable
        ? { label: "Zakończ wizytę", onClick: () => handleCompleteAppointment(event) }
        : undefined,
      cancel: noShowButton,
    };
    const title = `Wizyta: ${event.title}`;

    if (hasAllergies) {
      toast.warning(title, toastOptions);
    } else {
      toast.info(title, toastOptions);
    }
  }, [handleCompleteAppointment, role, appointmentsChangedRef]);

  /**
   * Zamknięcie wszystkich okienek z danymi wizyty i wyczyszczenie ich stanu
   * (imię, telefon, alergie gościa). Wołane przy końcu sesji (wylogowanie,
   * wygaśnięcie): na wspólnym komputerze recepcji nic nie zostaje na ekranie
   * ani nie wraca po ponownym zalogowaniu innej osoby.
   */
  const closeAppointmentUi = useCallback(() => {
    toast.dismiss(APPOINTMENT_TOAST_ID);
    setRescheduleDialogOpen(false);
    setPendingReschedule(null);
    setIsRescheduling(false);
    setDraggedEvent(null);
    setNewAppointmentDialogOpen(false);
    setNewAppointmentDefaults(null);
    setScheduleNextData(null);
    setBlockTimeDialogOpen(false);
    setCancelDialogOpen(false);
    setCancelAppointmentId(null);
    setCompleteDialogOpen(false);
    setCompleteAppointment(null);
    setCompleteMaterials([]);
  }, []);

  // Cancel reschedule
  const handleCancelReschedule = () => {
    setRescheduleDialogOpen(false);
    setPendingReschedule(null);
    setDraggedEvent(null);
  };

  // Format date display based on current view
  const formatDateDisplay = (date: Date) => {
    if (currentView === "week") {
      const weekStart = getStartOfWeek(date);
      const weekEnd = getEndOfWeek(date);
      const startStr = weekStart.toLocaleDateString("pl-PL", { day: "numeric", month: "short" });
      const endStr = weekEnd.toLocaleDateString("pl-PL", { day: "numeric", month: "short", year: "numeric" });
      return `${startStr} - ${endStr}`;
    }
    return date.toLocaleDateString("pl-PL", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  };

  // Compute filtered data based on employee selection
  const getFilteredData = (
    employees: Employee[],
    events: CalendarEvent[],
    timeBlocks: TimeBlock[],
  ) => {
    const filteredEmployees = selectedEmployeeFilter === "all"
      ? employees
      : employees.filter((emp) => emp.id === selectedEmployeeFilter);

    const filteredEvents = selectedEmployeeFilter === "all"
      ? events
      : events.filter((event) => event.employeeId === selectedEmployeeFilter);

    const filteredTimeBlocks = selectedEmployeeFilter === "all"
      ? timeBlocks
      : timeBlocks.filter((block) => block.employeeId === selectedEmployeeFilter);

    return { filteredEmployees, filteredEvents, filteredTimeBlocks };
  };

  return {
    // Navigation state
    currentDate,
    setCurrentDate,
    currentView,
    setCurrentView,

    // Filter state
    selectedEmployeeFilter,
    setSelectedEmployeeFilter,
    mobileEmployeeId,
    setMobileEmployeeId,
    colorMode,
    toggleColorMode,

    // Drag & drop
    draggedEvent,
    setDraggedEvent,
    handleDragStart,
    handleDragEnd,
    handleDrop,

    // Reschedule
    rescheduleDialogOpen,
    setRescheduleDialogOpen,
    pendingReschedule,
    setPendingReschedule,
    isRescheduling,
    setIsRescheduling,
    handleCancelReschedule,

    // New appointment
    newAppointmentDialogOpen,
    setNewAppointmentDialogOpen,
    newAppointmentDefaults,
    setNewAppointmentDefaults,
    openNewAppointment,
    handleSlotClick,
    scheduleNextData,
    setScheduleNextData,

    // Block time
    blockTimeDialogOpen,
    setBlockTimeDialogOpen,

    // Cancel
    cancelDialogOpen,
    setCancelDialogOpen,
    cancelAppointmentId,

    // Complete
    completeDialogOpen,
    setCompleteDialogOpen,
    completeAppointment,
    setCompleteAppointment,
    completeMaterials,
    handleCompleteAppointment,

    // Event handlers
    handleEventCancel,
    handleEventComplete,
    handleEventClick,

    // Koniec sesji
    closeAppointmentUi,

    // Navigation actions
    goToPrevious,
    goToNext,
    goToToday,

    // Utilities
    formatDateDisplay,
    getFilteredData,
  };
}
