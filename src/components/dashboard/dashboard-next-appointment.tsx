"use client";

import Link from "next/link";
import { Clock, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatPrice, formatTime, pickNextAppointment, telHref } from "./dashboard-types";
import type { StatsProps } from "./dashboard-types";

interface DashboardNextAppointmentProps extends StatsProps {
  /** Chwila odniesienia; w testach stała, w aplikacji „teraz”. */
  now?: Date;
}

/**
 * Karta „Następna wizyta” na górze „Dziś” (z makiety C): kto, co, o której,
 * u kogo — i jeden przycisk „Zadzwoń”, bo to najczęstsza czynność
 * właścicielki między wizytami. Bez wizyt do końca dnia karta znika;
 * podczas ładowania też (szkielet ma lista wizyt — jeden region ładowania).
 */
export function DashboardNextAppointment({ stats, statsLoading, statsError, now }: DashboardNextAppointmentProps) {
  if (statsLoading || statsError || !stats) return null;

  const next = pickNextAppointment(stats.todayAppointments, now ?? new Date());
  if (!next) return null;

  const callHref = telHref(next.clientPhone);

  return (
    <Card className="mb-6 border-primary/30" data-testid="next-appointment">
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <section aria-labelledby="next-appointment-title" className="min-w-0">
          <h2 id="next-appointment-title" className="text-sm font-semibold text-muted-foreground">
            Następna wizyta
          </h2>
          <p className="mt-1 flex items-center gap-2 text-2xl font-semibold tabular-nums">
            <Clock className="h-5 w-5 text-primary" aria-hidden="true" />
            {formatTime(next.startTime)}
          </p>
          <p className="mt-1 truncate font-semibold">{next.clientName}</p>
          <p className="text-sm text-muted-foreground">
            {next.serviceName} · {next.employeeName} · {formatPrice(next.servicePrice)}
          </p>
        </section>
        {callHref ? (
          <Button asChild size="lg" className="w-full sm:w-auto">
            <a href={callHref} aria-label={`Zadzwoń do: ${next.clientName}`}>
              <Phone className="h-4 w-4" aria-hidden="true" />
              Zadzwoń
            </a>
          </Button>
        ) : (
          <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
            <Link href="/dashboard/calendar">Otwórz w kalendarzu</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
