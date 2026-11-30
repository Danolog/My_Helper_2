"use client";

import Link from "next/link";
import { ArrowRight, Calendar } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * „Dziś” dla pracownika i recepcji. Statystyki pulpitu są tylko dla
 * właścicielki (/api/dashboard/stats odpowiada 403), więc zamiast czerwonych
 * błędów w kartach personel dostaje jedno wejście do kalendarza.
 */
export function DashboardStaffToday() {
  return (
    <Card className="mb-6" data-testid="staff-today">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Calendar className="h-5 w-5 text-primary" aria-hidden="true" />
          Wizyty dziś
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">Twoje wizyty dziś są w kalendarzu.</p>
        <Button size="sm" className="mt-4" asChild>
          <Link href="/dashboard/calendar">
            Otwórz kalendarz
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
