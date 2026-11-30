"use client";

import Link from "next/link";
import { Calendar, ArrowRight, Plus } from "lucide-react";
import { ListBones } from "@/components/skeletons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatPrice, formatTime, pickNextAppointment, STATUS_STYLES, STATUS_LABELS } from "./dashboard-types";
import type { StatsProps, TodayAppointment } from "./dashboard-types";

interface DashboardTodayAppointmentsProps extends StatsProps {
  /** Chwila odniesienia do wyróżnienia następnej wizyty; w testach stała. */
  now?: Date;
}

/** Kolor pracownika, gdy nie ma własnego — token akcentu zamiast stałej barwy. */
const FALLBACK_EMPLOYEE_COLOR = "var(--primary)";

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="secondary" className={cn("text-[11px] px-1.5 py-0", STATUS_STYLES[status])}>
      {STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

function EmployeeDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color || FALLBACK_EMPLOYEE_COLOR }}
    />
  );
}

/** Komputer (≥ md): tabela — wiele wizyt naraz, kolumny do porównania. */
function AppointmentsTable({ appointments, nextId }: { appointments: TodayAppointment[]; nextId: string | null }) {
  return (
    <div className="hidden md:block" data-testid="today-appointments-table">
      <table className="w-full text-sm">
        <caption className="sr-only">Dzisiejsze wizyty</caption>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="py-2 pr-3 font-medium">Godzina</th>
            <th scope="col" className="py-2 pr-3 font-medium">Klientka</th>
            <th scope="col" className="py-2 pr-3 font-medium">Usługa</th>
            <th scope="col" className="py-2 pr-3 font-medium">Pracownik</th>
            <th scope="col" className="py-2 pr-3 font-medium">Status</th>
            <th scope="col" className="py-2 text-right font-medium">Cena</th>
          </tr>
        </thead>
        <tbody>
          {appointments.map((appt) => (
            <tr
              key={appt.id}
              aria-current={appt.id === nextId ? "true" : undefined}
              className={cn("border-b last:border-0", appt.id === nextId && "bg-accent text-accent-foreground")}
            >
              <td className="py-2.5 pr-3 font-semibold tabular-nums whitespace-nowrap">
                {formatTime(appt.startTime)}
                <span className="ml-1 font-normal text-muted-foreground">– {formatTime(appt.endTime)}</span>
              </td>
              <td className="py-2.5 pr-3 font-medium">{appt.clientName}</td>
              <td className="py-2.5 pr-3">{appt.serviceName}</td>
              <td className="py-2.5 pr-3">
                <span className="inline-flex items-center gap-2">
                  <EmployeeDot color={appt.employeeColor} />
                  {appt.employeeName}
                </span>
              </td>
              <td className="py-2.5 pr-3">
                <StatusBadge status={appt.status} />
              </td>
              <td className="py-2.5 text-right tabular-nums whitespace-nowrap">{formatPrice(appt.servicePrice)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Telefon (< md): karty — tabela z 6 kolumnami nie mieści się na 390 px. */
function AppointmentsCards({ appointments, nextId }: { appointments: TodayAppointment[]; nextId: string | null }) {
  return (
    <ul className="space-y-2 md:hidden" data-testid="today-appointments-cards">
      {appointments.map((appt) => (
        <li
          key={appt.id}
          aria-current={appt.id === nextId ? "true" : undefined}
          className={cn(
            "flex items-center gap-3 rounded-lg border bg-card p-3",
            appt.id === nextId && "border-primary/40 bg-accent text-accent-foreground",
          )}
        >
          <div className="min-w-[56px] shrink-0">
            <div className="text-sm font-semibold tabular-nums">{formatTime(appt.startTime)}</div>
            <div className="text-xs text-muted-foreground tabular-nums">{formatTime(appt.endTime)}</div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{appt.clientName}</div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <EmployeeDot color={appt.employeeColor} />
              <span className="truncate">
                {appt.serviceName} · {appt.employeeName}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <StatusBadge status={appt.status} />
            <span className="text-xs tabular-nums text-muted-foreground">{formatPrice(appt.servicePrice)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DashboardTodayAppointments({ stats, statsLoading, statsError, now }: DashboardTodayAppointmentsProps) {
  const appointments = stats?.todayAppointments ?? [];
  const nextId = stats ? (pickNextAppointment(appointments, now ?? new Date())?.id ?? null) : null;

  return (
    <Card className="mb-6" data-testid="today-appointments">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Calendar className="h-5 w-5 text-primary" aria-hidden="true" />
            Wizyty dziś
            {stats && (
              <Badge variant="secondary" className="text-xs">
                {appointments.length}
              </Badge>
            )}
          </CardTitle>
          <Button variant="outline" size="sm" asChild>
            <Link href="/dashboard/calendar">
              Otwórz kalendarz
              <ArrowRight className="h-3.5 w-3.5 ml-1.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {statsLoading ? (
          <ListBones rows={3} withAvatar={false} />
        ) : statsError ? (
          <p className="text-sm text-destructive py-4">{statsError}</p>
        ) : stats && appointments.length === 0 ? (
          <div className="text-center py-8">
            <p className="font-semibold">Dziś nie masz jeszcze wizyt</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Rezerwacje od klientek pojawią się tutaj.
            </p>
            <Button variant="outline" size="sm" className="mt-4" asChild>
              <Link href="/dashboard/calendar">
                <Plus className="h-4 w-4" aria-hidden="true" />
                Dodaj wizytę ręcznie
              </Link>
            </Button>
          </div>
        ) : stats ? (
          <>
            <AppointmentsTable appointments={appointments} nextId={nextId} />
            <AppointmentsCards appointments={appointments} nextId={nextId} />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
