"use client";

import { useSyncExternalStore } from "react";
import {
  dayLabel,
  formatHour,
  msUntilSalonMidnight,
  weekdayInSalonZone,
  type WorkingDay,
} from "@/lib/salon-working-hours";
import { HEADING_FONT_CLASS } from "../_lib/salon-profile";

interface SalonWorkingHoursProps {
  /** Brak pola (stary wpis cache katalogu) traktujemy jak brak grafików. */
  workingHours: WorkingDay[] | undefined;
}

const MAX_MIDNIGHT_TIMER_MS = 60 * 60 * 1000;

/**
 * Powiadamia o zmianie dnia: jeden timer do najbliższej północy w strefie salonu
 * (bez interwału co sekundę), po odpaleniu planuje następny. Opóźnienie ograniczone
 * do godziny: w noc zmiany czasu (doba 23 h lub 25 h) i po uśpieniu urządzenia
 * wyliczenie „do północy” może się mylić, a krótki krok je koryguje.
 * Sprzątany przy odmontowaniu.
 */
function subscribeToMidnight(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(() => {
      onChange();
      schedule();
    }, Math.min(msUntilSalonMidnight(new Date()), MAX_MIDNIGHT_TIMER_MS));
  };
  schedule();
  return () => clearTimeout(timer);
}
const readToday = () => weekdayInSalonZone(new Date());
/** Serwer i hydratacja bez wyróżnienia — data serwera mogłaby się różnić od klienta. */
const readTodayOnServer = () => null;

/**
 * „Godziny pracy” wyliczone z grafików zespołu. Salon bez grafików — sekcji
 * nie ma wcale. Dzień bez zmian przy grafikach w inne dni — „Zamknięte”.
 * Godziny to rozpiętość pracy zespołu, nie wolne terminy: stąd zdanie
 * o rezerwacji pod nagłówkiem.
 */
export function SalonWorkingHours({ workingHours }: SalonWorkingHoursProps) {
  const today = useSyncExternalStore(subscribeToMidnight, readToday, readTodayOnServer);

  if (!workingHours || workingHours.length === 0) return null;

  return (
    <section aria-labelledby="salon-godziny-pracy" data-testid="salon-working-hours">
      <h2 id="salon-godziny-pracy" className={`${HEADING_FONT_CLASS} text-2xl`}>
        Godziny pracy
      </h2>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">
        Dokładne wolne terminy zobaczysz przy rezerwacji.
      </p>
      <dl className="rounded-2xl border bg-card px-5 py-1 text-sm">
        {workingHours.map((day) => {
          const isToday = day.dayOfWeek === today;
          const isOpen = day.opensAt !== null && day.closesAt !== null;
          return (
            <div
              key={day.dayOfWeek}
              aria-current={isToday ? "date" : undefined}
              data-testid={`working-hours-day-${day.dayOfWeek}`}
              className={`flex items-center justify-between gap-4 border-t py-2 first:border-t-0 ${isToday ? "font-semibold" : ""}`}
            >
              <dt className="flex items-center gap-2">
                {dayLabel(day.dayOfWeek)}
                {isToday && (
                  <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
                    dziś
                  </span>
                )}
              </dt>
              <dd
                aria-label={isOpen ? `od ${formatHour(day.opensAt!)} do ${formatHour(day.closesAt!)}` : undefined}
                className={`text-right tabular-nums ${isOpen ? "" : "text-muted-foreground"}`}
              >
                {isOpen ? `${formatHour(day.opensAt!)}–${formatHour(day.closesAt!)}` : "Zamknięte"}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
