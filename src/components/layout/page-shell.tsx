import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

/**
 * Szerokości treści panelu. Trzy stałe zamiast dowolnego `max-w-*` na każdej
 * stronie, żeby ekrany o tym samym charakterze miały tę samą szerokość:
 * - `narrow` — listy i formularze (klienci, usługi, pracownicy),
 * - `default` — tabele i karty w kilku kolumnach (produkty),
 * - `wide` — przeglądy z wieloma sekcjami (pulpit, raporty).
 */
export const PAGE_SHELL_WIDTHS = {
  narrow: "max-w-4xl",
  default: "max-w-6xl",
  wide: "max-w-7xl",
} as const;

export type PageShellWidth = keyof typeof PAGE_SHELL_WIDTHS;

const DEFAULT_BACK_LABEL = "Wróć";

export interface PageShellProps {
  /** Tytuł strony — jedyny `<h1>` na ekranie. */
  title: React.ReactNode;
  /** Jedno zdanie pod tytułem: co można tu zrobić. */
  description?: React.ReactNode;
  /** Ikona przed tytułem (dekoracyjna, ukryta przed czytnikiem ekranu). */
  icon?: LucideIcon;
  /** Adres przycisku „Wróć”; bez niego przycisk się nie pokazuje. */
  backHref?: string;
  /** Dostępna nazwa przycisku „Wróć”, np. „Wróć do raportów”. */
  backLabel?: string;
  /** Przyciski po prawej stronie nagłówka (na telefonie pod tytułem). */
  actions?: React.ReactNode;
  width?: PageShellWidth;
  /** `data-testid` tytułu — dla testów E2E, które go już używają. */
  titleTestId?: string;
  className?: string;
  children: React.ReactNode;
}

/**
 * Wspólny szablon strony panelu: szerokość, odstępy i nagłówek (powrót,
 * ikona, tytuł, opis, akcje). Kolory wyłącznie z tokenów motywu, więc
 * szablon działa w jasnym i ciemnym motywie bez dodatkowych klas `dark:`.
 */
export function PageShell({
  title,
  description,
  icon: Icon,
  backHref,
  backLabel = DEFAULT_BACK_LABEL,
  actions,
  width = "default",
  titleTestId,
  className,
  children,
}: PageShellProps) {
  return (
    <div
      data-slot="page-shell"
      className={cn("mx-auto w-full px-4 py-6 md:px-6", PAGE_SHELL_WIDTHS[width], className)}
    >
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          {backHref && (
            <Button variant="ghost" size="icon" asChild>
              <Link href={backHref} aria-label={backLabel}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
          )}
          {Icon && <Icon className="h-8 w-8 shrink-0 text-primary" aria-hidden="true" />}
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight" data-testid={titleTestId}>
              {title}
            </h1>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
