import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Wejście do „Ogłoś okienko” na ekranie „Dziś” (pierwsze z trzech dotknięć:
 * ekran → godzina → udostępnij). Pokazywane tylko przy włączonej fladze
 * okienek — decyzję podejmuje komponent serwerowy strony.
 */
export function SlotAnnouncementCta() {
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="font-semibold">Masz wolne okienko?</p>
        <p className="text-sm text-muted-foreground">Zrób grafikę do relacji z linkiem do rezerwacji wolnego terminu.</p>
      </div>
      <Button asChild className="min-h-11">
        <Link href="/dashboard/okienka" data-testid="slot-announcement-cta">
          <CalendarClock className="mr-2 h-4 w-4" aria-hidden="true" />
          Ogłoś okienko
        </Link>
      </Button>
    </div>
  );
}
