import Link from "next/link";
import { CalendarDays, ClipboardList, Globe } from "lucide-react";
import { ModeToggle } from "@/components/ui/mode-toggle";

/**
 * Trzy punkty o wartości MyHelper obok formularza. Tylko funkcje, które
 * działają dziś: bez cen, liczby salonów i opinii (pilnuje tego
 * __tests__/lib/marketing-truth.test.ts).
 */
const VALUE_POINTS = [
  {
    icon: CalendarDays,
    title: "Kalendarz całego zespołu",
    text: "Wizyty wszystkich pracowników w jednym widoku, na komputerze i w telefonie.",
  },
  {
    icon: Globe,
    title: "Rezerwacje przez internet",
    text: "Klient sam wybiera usługę i termin na wizytówce salonu, a wizyta od razu trafia do kalendarza.",
  },
  {
    icon: ClipboardList,
    title: "Klienci w jednym miejscu",
    text: "Historia wizyt i notatki o kliencie pod ręką przed każdą kolejną wizytą.",
  },
] as const;

/**
 * Układ ekranów logowania, rejestracji i resetu hasła: na komputerze (≥lg)
 * dwie kolumny — formularz po lewej, opis wartości po prawej; na telefonie
 * jedna kolumna, opis pod formularzem.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen bg-background text-foreground lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex flex-col px-4 py-6 sm:px-8 lg:px-12">
        <header className="flex items-center justify-between gap-4">
          <Link
            href="/"
            className="rounded-md text-lg font-bold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            MyHelper
          </Link>
          <ModeToggle />
        </header>
        <main className="flex flex-1 items-center justify-center py-8">
          {children}
        </main>
      </div>
      <aside
        aria-labelledby="auth-value-heading"
        className="flex flex-col justify-center border-t border-border bg-secondary px-4 py-10 sm:px-8 lg:border-t-0 lg:border-l lg:px-12 lg:py-16"
      >
        <div className="mx-auto w-full max-w-md">
          <h2
            id="auth-value-heading"
            className="text-2xl font-bold tracking-tight text-foreground lg:text-3xl"
          >
            Salon poukładany w jednym miejscu
          </h2>
          <ul className="mt-8 space-y-6">
            {VALUE_POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span
                  aria-hidden="true"
                  className="flex size-10 shrink-0 items-center justify-center rounded-full bg-card text-primary"
                >
                  <Icon className="size-5" />
                </span>
                <div>
                  <p className="font-semibold text-foreground">{title}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
