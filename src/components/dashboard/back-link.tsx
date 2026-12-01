import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Rodzice podstron panelu w hierarchii nawigacji. Podstrona wraca do swojego
 * rodzica, a nie zawsze do „Dziś” — stąd jedno miejsce na adresy i etykiety,
 * żeby ta sama sekcja wszędzie miała ten sam tekst powrotu.
 */
export const BACK_TARGETS = {
  settings: { href: "/dashboard/settings", label: "Wróć do ustawień" },
  results: { href: "/dashboard/results", label: "Wróć do wyników" },
  reports: { href: "/dashboard/reports", label: "Wróć do raportów" },
  clients: { href: "/dashboard/clients", label: "Wróć do klientów" },
} as const satisfies Record<string, { href: string; label: string }>;

export interface BackLinkProps {
  /** Adres rodzica w hierarchii panelu. */
  href: string;
  /** Widoczny tekst i dostępna nazwa, np. „Wróć do ustawień”. */
  label: string;
  className?: string;
}

/**
 * Jedyny przycisk powrotu na podstronach panelu: strzałka i tekst „Wróć do …”.
 * Strony pierwszego poziomu (pozycje menu) go nie mają — tam nawigacją jest
 * menu. Na telefonie cel dotyku ma co najmniej 44 px wysokości; kolory
 * wyłącznie z tokenów motywu (jasny i ciemny bez klas `dark:`).
 */
export function BackLink({ href, label, className }: BackLinkProps) {
  return (
    <Link
      href={href}
      aria-label={label}
      data-slot="back-link"
      className={cn(
        "-ml-2 inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9",
        className
      )}
    >
      <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </Link>
  );
}
