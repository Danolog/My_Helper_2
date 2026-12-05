"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock } from "lucide-react";
import { useBookingSource } from "@/hooks/use-booking-source";
import type { FreeDay } from "@/lib/slot-announcements/free-slots";
import { displayTime, slotDayLabel } from "@/lib/slot-announcements/slot-labels";
import { slotBookingPath, type SlotRequest } from "@/lib/slot-announcements/slot-link";

interface FreeSlotsBarProps {
  salonId: string;
  /**
   * Na stronie rezerwacji: wybór godziny w bieżącym formularzu zamiast
   * przejścia pod adres z terminem.
   */
  onPick?: (slot: SlotRequest) => void;
}

/** Dni z co najmniej jedną godziną z odpowiedzi trasy albo null (pasek ukryty). */
function toFreeDays(json: unknown): FreeDay[] | null {
  if (!json || typeof json !== "object") return null;
  const { success, data } = json as { success?: unknown; data?: { days?: unknown } };
  if (success !== true || !Array.isArray(data?.days)) return null;
  const days = (data.days as FreeDay[]).filter((d) => Array.isArray(d?.slots) && d.slots.length > 0);
  return days.length > 0 ? days : null;
}

/**
 * Pasek „Wolne dziś i jutro” na stronie salonu i rezerwacji. Godziny liczy na
 * żywo trasa `GET /api/salons/[id]/free-slots` (te same reguły co wybór
 * godziny w rezerwacji). Pasek nie pokazuje się, gdy trasa odpowiada błędem
 * (np. 404 przy wyłączonej fladze okienek) albo nie ma wolnych godzin.
 */
export function FreeSlotsBar({ salonId, onPick }: FreeSlotsBarProps) {
  const [days, setDays] = useState<FreeDay[] | null>(null);
  const bookingSource = useBookingSource();

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/salons/${encodeURIComponent(salonId)}/free-slots`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) return;
        setDays(toFreeDays(await res.json()));
      } catch {
        // Pasek jest dodatkiem: błąd sieci = brak paska, strona działa dalej.
      }
    })();
    return () => controller.abort();
  }, [salonId]);

  if (!days) return null;

  return (
    <section
      aria-labelledby="free-slots-bar-heading"
      className="mb-4 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 sm:mx-0"
      data-testid="free-slots-bar"
    >
      <h2 id="free-slots-bar-heading" className="flex items-center gap-2 text-sm font-semibold">
        <Clock className="h-4 w-4" aria-hidden="true" />
        Wolne dziś i jutro
      </h2>
      <div className="mt-2 space-y-2">
        {days.map((day) => {
          const dayLabel = slotDayLabel(day.date);
          return (
            <div key={day.date} className="flex flex-wrap items-center gap-2">
              <span className="w-14 shrink-0 text-sm text-muted-foreground">{dayLabel}</span>
              {day.slots.map((slot) => {
                const request: SlotRequest = {
                  date: day.date,
                  time: slot.time,
                  serviceId: null,
                  employeeId: slot.employeeId,
                };
                const label = `${dayLabel}, ${displayTime(slot.time)}`;
                const className =
                  "inline-flex min-h-11 min-w-16 items-center justify-center rounded-lg border bg-background px-3 text-sm font-medium hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
                return onPick ? (
                  <button
                    key={slot.time}
                    type="button"
                    className={className}
                    aria-label={`Wybierz termin: ${label}`}
                    onClick={() => onPick(request)}
                    data-testid="free-slots-bar-slot"
                  >
                    {displayTime(slot.time)}
                  </button>
                ) : (
                  <Link
                    key={slot.time}
                    href={slotBookingPath(salonId, request, bookingSource)}
                    className={className}
                    aria-label={`Zarezerwuj termin: ${label}`}
                    data-testid="free-slots-bar-slot"
                  >
                    {displayTime(slot.time)}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
