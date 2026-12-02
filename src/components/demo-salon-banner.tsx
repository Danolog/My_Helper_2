import { Info } from "lucide-react";

/**
 * Pasek salonu demonstracyjnego (`isDemoSalon`, `src/lib/demo-salon.ts`).
 * Dane salonu demo są zmyślone, więc osoba na wizytówce i w panelu ma to
 * widzieć od razu, zanim cokolwiek kliknie. Teksty paska czyta CRCO:
 * każda zmiana treści wraca do jego lektury.
 *
 * Bez `"use client"`: renderują go layouty serwerowe (wizytówka, panel).
 */

export const DEMO_SALON_BANNER_TITLE = "Salon demonstracyjny, dane przykładowe.";

/** Wizytówka i rezerwacja: publiczne zapisy dostają 409 `DEMO_SALON`. */
export const DEMO_SALON_BANNER_PUBLIC_TEXT = "Rezerwacje online są wyłączone.";

/** Panel: `sendSms`, `sendEmail` i push pomijają salon demo. */
export const DEMO_SALON_BANNER_PANEL_TEXT =
  "SMS-y, e-maile i powiadomienia do klientów nie są wysyłane.";

export type DemoSalonBannerVariant = "public" | "panel";

const VARIANT_TEXT: Record<DemoSalonBannerVariant, string> = {
  public: DEMO_SALON_BANNER_PUBLIC_TEXT,
  panel: DEMO_SALON_BANNER_PANEL_TEXT,
};

export function DemoSalonBanner({ variant }: { variant: DemoSalonBannerVariant }) {
  return (
    <div
      role="note"
      data-testid="demo-salon-banner"
      data-variant={variant}
      className="flex items-center justify-center gap-2 border-b border-warning bg-warning/10 px-4 py-2 text-center text-sm text-foreground"
    >
      <Info className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <p>
        <strong className="font-semibold">{DEMO_SALON_BANNER_TITLE}</strong> {VARIANT_TEXT[variant]}
      </p>
    </div>
  );
}
