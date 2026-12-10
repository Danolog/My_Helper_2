"use client";

import { useEffect, useRef } from "react";
import { Lock } from "lucide-react";
import { PageSkeleton } from "@/components/skeletons";
import { useIsBelowMd } from "@/hooks/use-media-query";
import { useSubscription } from "@/hooks/use-subscription";
import { readOnlyTitle } from "@/lib/salon-read-only";
import type { Employee } from "@/types/calendar";
import { CalendarDialogs } from "./_components/calendar-dialogs";
import { CalendarGrid } from "./_components/calendar-grid";
import { CalendarToolbar } from "./_components/calendar-toolbar";
import { useCalendarData } from "./_hooks/use-calendar-data";
import { useCalendarNavigation } from "./_hooks/use-calendar-navigation";
import { useSessionEnd } from "./_hooks/use-session-end";

export default function CalendarPage() {
  // Okienko wizyty („Nie przyszedł”) odświeża wizyty przez ref: nawigacja
  // powstaje przed danymi kalendarza, które zależą od jej daty i widoku.
  const appointmentsChangedRef = useRef<(() => void) | null>(null);
  // Osoby z kolumn (z rolą) dla kliknięcia w kolumnę i upuszczenia wizyty — z tego samego powodu ref.
  const employeesRef = useRef<readonly Employee[] | null>(null);
  const isBelowMd = useIsBelowMd();
  const nav = useCalendarNavigation({ appointmentsChangedRef, employeesRef, forceDayView: isBelowMd });
  // Koniec sesji (wylogowanie, wygaśnięcie po 15 min): okienka z danymi wizyty
  // zamknięte i wyczyszczone, żeby na wspólnym komputerze nic nie zostało.
  useSessionEnd(nav.closeAppointmentUi);
  // Panel tylko do odczytu (D2): przyciski zapisu w pasku nieaktywne.
  const { readOnly, accessState } = useSubscription();

  const {
    session,
    isPending,
    employees,
    events,
    workSchedules,
    timeBlocks,
    loading,
    fetchAppointments,
    fetchTimeBlocks,
    handleConfirmReschedule,
  } = useCalendarData({
    currentDate: nav.currentDate,
    currentView: nav.currentView,
  });

  useEffect(() => {
    appointmentsChangedRef.current = () => {
      void fetchAppointments();
    };
  }, [fetchAppointments]);

  useEffect(() => {
    employeesRef.current = employees;
  }, [employees]);

  // Compute filtered data
  const { filteredEmployees, filteredEvents, filteredTimeBlocks } =
    nav.getFilteredData(employees, events, timeBlocks);

  // Wrap reschedule confirm to coordinate between data and navigation hooks
  const onConfirmReschedule = async (notifyClient: boolean) => {
    nav.setIsRescheduling(true);
    const success = await handleConfirmReschedule(nav.pendingReschedule, notifyClient);
    nav.setIsRescheduling(false);
    if (success !== false) {
      nav.setRescheduleDialogOpen(false);
      nav.setPendingReschedule(null);
      nav.setDraggedEvent(null);
    }
  };

  if (isPending) {
    return (
      <PageSkeleton variant="table" label="Ładowanie kalendarza…" />
    );
  }

  if (!session) {
    return (
      <div className="container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center">
          <Lock className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
          <h1 className="text-2xl font-bold mb-2">Wymagane logowanie</h1>
          <p className="text-muted-foreground mb-6">
            Musisz się zalogować, aby uzyskać dostęp do kalendarza
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-full">
      <CalendarToolbar
        currentView={nav.currentView}
        colorMode={nav.colorMode}
        selectedEmployeeFilter={nav.selectedEmployeeFilter}
        employees={employees}
        onViewChange={nav.setCurrentView}
        onEmployeeFilterChange={nav.setSelectedEmployeeFilter}
        onToggleColorMode={nav.toggleColorMode}
        onNewAppointment={nav.openNewAppointment}
        onBlockTime={() => nav.setBlockTimeDialogOpen(true)}
        onGoToPrevious={nav.goToPrevious}
        onGoToToday={nav.goToToday}
        onGoToNext={nav.goToNext}
        readOnlyReason={readOnly ? readOnlyTitle(accessState ?? "inactive") : undefined}
      />

      <CalendarGrid
        currentDate={nav.currentDate}
        currentView={nav.currentView}
        loading={loading}
        colorMode={nav.colorMode}
        employees={employees}
        filteredEmployees={filteredEmployees}
        filteredEvents={filteredEvents}
        filteredTimeBlocks={filteredTimeBlocks}
        workSchedules={workSchedules}
        draggedEvent={nav.draggedEvent}
        dateDisplay={nav.formatDateDisplay(nav.currentDate)}
        onDragStart={nav.handleDragStart}
        onDragEnd={nav.handleDragEnd}
        onDrop={nav.handleDrop}
        onEventClick={nav.handleEventClick}
        onEventCancel={nav.handleEventCancel}
        onEventComplete={nav.handleEventComplete}
        onDayClick={(date) => { nav.setCurrentDate(date); nav.setCurrentView("day"); }}
        onSlotClick={nav.handleSlotClick}
        mobileEmployeeId={nav.mobileEmployeeId}
        onMobileEmployeeChange={nav.setMobileEmployeeId}
        readOnly={readOnly}
      />

      <CalendarDialogs
        rescheduleDialogOpen={nav.rescheduleDialogOpen}
        onRescheduleOpenChange={nav.setRescheduleDialogOpen}
        pendingReschedule={nav.pendingReschedule}
        onConfirmReschedule={onConfirmReschedule}
        onCancelReschedule={nav.handleCancelReschedule}
        isRescheduling={nav.isRescheduling}
        newAppointmentDialogOpen={nav.newAppointmentDialogOpen}
        onNewAppointmentOpenChange={(v) => {
          nav.setNewAppointmentDialogOpen(v);
          if (!v) {
            nav.setScheduleNextData(null);
            nav.setNewAppointmentDefaults(null);
          }
        }}
        onAppointmentCreated={() => {
          fetchAppointments();
          nav.setScheduleNextData(null);
          nav.setNewAppointmentDefaults(null);
        }}
        defaultDate={nav.currentDate}
        newAppointmentDefaults={nav.newAppointmentDefaults}
        scheduleNextData={nav.scheduleNextData}
        cancelDialogOpen={nav.cancelDialogOpen}
        onCancelDialogOpenChange={nav.setCancelDialogOpen}
        cancelAppointmentId={nav.cancelAppointmentId}
        onAppointmentCancelled={fetchAppointments}
        blockTimeDialogOpen={nav.blockTimeDialogOpen}
        onBlockTimeOpenChange={nav.setBlockTimeDialogOpen}
        employees={employees}
        onBlockCreated={() => {
          fetchTimeBlocks();
        }}
        completeDialogOpen={nav.completeDialogOpen}
        onCompleteDialogOpenChange={nav.setCompleteDialogOpen}
        completeAppointment={nav.completeAppointment}
        completeMaterials={nav.completeMaterials}
        onCompleted={() => {
          fetchAppointments();
        }}
        onScheduleNext={(data) => {
          nav.setScheduleNextData({
            clientId: data.clientId,
            serviceId: data.serviceId,
            employeeId: data.employeeId,
            suggestedDate: data.suggestedDate,
          });
          nav.setNewAppointmentDefaults(null);
          nav.setCompleteAppointment(null);
          nav.setNewAppointmentDialogOpen(true);
        }}
      />
    </div>
  );
}
