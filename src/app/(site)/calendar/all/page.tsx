"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Calendar, Lock, Palette, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  APPOINTMENT_TOAST_ID,
  appointmentClientInfo,
  appointmentToastDescription,
} from "@/components/calendar/appointment-toast-description";
import { CalendarLegend } from "@/components/calendar/calendar-legend";
import { fetchRescheduledSms, showSmsFromPhoneToast } from "@/components/appointments/send-sms-from-phone";
import { RescheduleDialog } from "@/components/calendar/reschedule-dialog";
import { TimeGrid } from "@/components/calendar/time-grid";
import { Button } from "@/components/ui/button";
import { useSmsMode } from "@/hooks/use-sms-mode";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { rescheduleNotificationDescription } from "@/lib/reschedule-notification-result";
import type { Appointment, CalendarEvent, Employee } from "@/types/calendar";

export default function CalendarAllPage() {
  const { data: session, isPending } = useSession();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [salonId, setSalonId] = useState<string | null>(null);
  const { info: smsInfo } = useSmsMode();

  // Okienko wizyty nie zamyka się samo: zamknięcie przy wyjściu z widoku.
  useEffect(() => () => {
    toast.dismiss(APPOINTMENT_TOAST_ID);
  }, []);

  // Fetch the user's salon
  useEffect(() => {
    async function fetchSalon() {
      try {
        const res = await fetch("/api/salons/mine");
        const data = await res.json();
        if (data.success && data.salon) {
          setSalonId(data.salon.id);
        } else {
          setLoading(false);
        }
      } catch {
        setLoading(false);
      }
    }
    if (session?.user) {
      fetchSalon();
    }
  }, [session]);

  // Default to employee color mode for /calendar/all
  const [colorMode, setColorMode] = useState<"status" | "employee">("employee");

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

  // Fetch employees
  const fetchEmployees = useCallback(async () => {
    if (!salonId) return;
    try {
      const response = await fetch(`/api/employees?salonId=${salonId}&activeOnly=true`);
      const data = await response.json();
      if (data.success) {
        setEmployees(data.data);
      }
    } catch {
      toast.error("Nie udało się pobrać listy pracowników");
    }
  }, [salonId]);

  // Fetch appointments for current date
  const fetchAppointments = useCallback(async () => {
    if (!salonId) return;
    try {
      const startOfDay = new Date(currentDate);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(currentDate);
      endOfDay.setHours(23, 59, 59, 999);

      const params = new URLSearchParams({
        salonId: salonId!,
        startDate: startOfDay.toISOString(),
        endDate: endOfDay.toISOString(),
      });

      const response = await fetch(`/api/appointments?${params}`);
      const data = await response.json();

      if (data.success) {
        // Transform appointments to calendar events
        const calendarEvents: CalendarEvent[] = data.data.map((apt: Appointment) => ({
          id: apt.id,
          title: apt.service?.name || "Wizyta",
          start: new Date(apt.startTime),
          end: new Date(apt.endTime),
          employeeId: apt.employeeId,
          employeeColor: apt.employee?.color || "#3b82f6",
          appointment: apt,
        }));
        setEvents(calendarEvents);
      }
    } catch {
      toast.error("Nie udało się pobrać wizyt");
    } finally {
      setLoading(false);
    }
  }, [currentDate, salonId]);

  // Initial data load - wait for salonId
  useEffect(() => {
    if (salonId) {
      fetchEmployees();
    }
  }, [salonId, fetchEmployees]);

  useEffect(() => {
    if (salonId) {
      fetchAppointments();
    }
  }, [salonId, fetchAppointments]);

  // Navigation handlers
  const goToPreviousDay = () => {
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      newDate.setDate(newDate.getDate() - 1);
      return newDate;
    });
  };

  const goToNextDay = () => {
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      newDate.setDate(newDate.getDate() + 1);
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
  const handleDragStart = (event: CalendarEvent) => {
    setDraggedEvent(event);
  };

  const handleDragEnd = () => {
    // Only clear if not opening dialog
    if (!rescheduleDialogOpen) {
      setDraggedEvent(null);
    }
  };

  const handleDrop = (employeeId: string, time: Date) => {
    if (!draggedEvent) return;

    // Open confirmation dialog
    setPendingReschedule({
      event: draggedEvent,
      newStartTime: time,
      newEmployeeId: employeeId,
    });
    setRescheduleDialogOpen(true);
  };

  // Event click handler
  const handleEventClick = (event: CalendarEvent) => {
    const statusLabels: Record<string, string> = {
      scheduled: "Zaplanowana",
      confirmed: "Potwierdzona",
      completed: "Zakonczona",
      cancelled: "Anulowana",
      no_show: "Niestawienie się",
    };

    const text = `${appointmentClientInfo(event.appointment)} | Status: ${
      statusLabels[event.appointment.status] || event.appointment.status
    }`;

    // Jak w kalendarzu panelu: jedno okienko naraz (stałe id), bez samozamykania,
    // odnośnik do szczegółów wizyty je zamyka. Bez przycisków — action i cancel
    // jawnie puste, bo sonner scala dane okienka o tym samym id.
    toast.info(`Wizyta: ${event.title}`, {
      id: APPOINTMENT_TOAST_ID,
      duration: Infinity,
      closeButton: true,
      description: appointmentToastDescription(text, event.id, () =>
        toast.dismiss(APPOINTMENT_TOAST_ID)
      ),
      action: undefined,
      cancel: undefined,
    });
  };

  // Confirm reschedule
  const handleConfirmReschedule = async (notifyClient: boolean) => {
    if (!pendingReschedule) return;

    setIsRescheduling(true);

    try {
      const { event, newStartTime, newEmployeeId } = pendingReschedule;
      const duration = new Date(event.end).getTime() - new Date(event.start).getTime();
      const newEndTime = new Date(newStartTime.getTime() + duration);

      const response = await mutationFetch(`/api/appointments/${event.id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startTime: newStartTime.toISOString(),
          endTime: newEndTime.toISOString(),
          employeeId: newEmployeeId,
          notifyClient,
        }),
      });

      const data = await response.json();

      if (data.success) {
        // Opis według faktycznego wyniku wysyłki z API, nie według zaznaczenia w oknie.
        toast.success("Wizyta została przeniesiona", {
          description: rescheduleNotificationDescription(notifyClient, data.clientNotification),
        });
        // Najpierw odświeżenie kalendarza: zapis jest już zrobiony.
        fetchAppointments();
        // Tryb SMS z telefonu salonu: osobny komunikat z nowym terminem. Numer
        // klienta ze szczegółów wizyty (lista wizyt nie wysyła telefonów) —
        // bez czekania, okno przeniesienia nie stoi na tym odczycie.
        void fetchRescheduledSms(smsInfo, event.id, event.appointment, newEmployeeId, newStartTime).then((sms) => {
          if (sms) showSmsFromPhoneToast(sms);
        });
      } else {
        toast.error("Nie udało się przenieść wizyty", {
          description: data.error,
        });
      }
    } catch {
      toast.error("Wystąpił błąd podczas przenoszenia wizyty");
    } finally {
      setIsRescheduling(false);
      setRescheduleDialogOpen(false);
      setPendingReschedule(null);
      setDraggedEvent(null);
    }
  };

  // Cancel reschedule
  const handleCancelReschedule = () => {
    setRescheduleDialogOpen(false);
    setPendingReschedule(null);
    setDraggedEvent(null);
  };

  const formatDate = (date: Date) => {
    return date.toLocaleDateString("pl-PL", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  };

  if (isPending) {
    return (
      <div className="flex justify-center items-center h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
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
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
        <div className="flex items-center gap-4">
          <Calendar className="w-8 h-8 text-primary" />
          <div>
            <h1 className="text-2xl font-bold">Kalendarz - Wszyscy Pracownicy</h1>
            <p className="text-muted-foreground text-sm">
              Widok kalendarza dla wszystkich pracowników. Kolory oznaczają przypisanego pracownika.
            </p>
          </div>
        </div>

        {/* Navigation & Controls */}
        <div className="flex items-center gap-2">
          {/* Add employee button */}
          <Link href="/dashboard/employees/add">
            <Button variant="outline" size="sm" title="Dodaj pracownika">
              <Plus className="h-4 w-4 mr-1" />
              Pracownik
            </Button>
          </Link>

          {/* Color mode toggle */}
          <Button
            variant="outline"
            size="sm"
            onClick={toggleColorMode}
            title={colorMode === "status" ? "Koloruj wg statusu" : "Koloruj wg pracownika"}
          >
            <Palette className="h-4 w-4 mr-1" />
            {colorMode === "status" ? "Status" : "Pracownik"}
          </Button>

          <div className="w-px h-6 bg-border mx-1" />

          <Button variant="outline" size="sm" onClick={goToPreviousDay}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={goToToday}>
            Dzisiaj
          </Button>
          <Button variant="outline" size="sm" onClick={goToNextDay}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Current date display */}
      <div className="mb-4">
        <h2 className="text-lg font-medium capitalize">{formatDate(currentDate)}</h2>
      </div>

      {/* Legend - Shows employee colors when in employee mode */}
      <div className="mb-4">
        <CalendarLegend colorMode={colorMode} employees={employees} />
      </div>

      {/* Calendar grid */}
      {loading ? (
        <div className="flex justify-center items-center h-96">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
        </div>
      ) : employees.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-96 text-center">
          <p className="text-muted-foreground mb-4">
            Brak pracowników w salonie. Dodaj pracowników, aby korzystać z kalendarza.
          </p>
          <Link href="/dashboard/employees/add">
            <Button>
              <Plus className="h-4 w-4 mr-2" />
              Dodaj pracownika
            </Button>
          </Link>
        </div>
      ) : (
        <TimeGrid
          date={currentDate}
          employees={employees}
          events={events}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDrop={handleDrop}
          onEventClick={handleEventClick}
          draggedEvent={draggedEvent}
          colorMode={colorMode}
        />
      )}

      {/* Reschedule confirmation dialog */}
      <RescheduleDialog
        open={rescheduleDialogOpen}
        onOpenChange={setRescheduleDialogOpen}
        event={pendingReschedule?.event || null}
        newStartTime={pendingReschedule?.newStartTime || null}
        newEmployeeId={pendingReschedule?.newEmployeeId || null}
        onConfirm={handleConfirmReschedule}
        onCancel={handleCancelReschedule}
        isLoading={isRescheduling}
      />
    </div>
  );
}
