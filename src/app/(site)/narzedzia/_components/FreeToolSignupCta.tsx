import { ArrowRight } from "lucide-react";
import { RegisterLink } from "@/components/auth/register-link";
import { Button } from "@/components/ui/button";
import { TRIAL_DAYS } from "@/lib/constants";

/**
 * Zachęta na końcu każdego darmowego narzędzia. Sam link do rejestracji
 * ze źródłem narzędzia (`ref`, np. `narzedzie-cennik`), które trafia do
 * `salon_signup_sources`; `ref` i `utm_*` z adresu strony mają
 * pierwszeństwo (`RegisterLink`). Dane wpisane w narzędziu nie idą tym
 * linkiem dalej; usługi z generatora cennika przenosi jego własny przycisk
 * „Zrób z tego stronę rezerwacji” (`price-list-handoff.ts`).
 */
export function FreeToolSignupCta({ headline, source }: { headline: string; source: string }) {
  return (
    <section
      className="mt-12 rounded-xl border border-border bg-secondary/40 px-6 py-10 text-center"
      aria-labelledby="free-tool-cta-heading"
    >
      <h2 id="free-tool-cta-heading" className="text-2xl font-bold tracking-tight text-foreground md:text-3xl">
        {headline}
      </h2>
      <p className="mx-auto mt-3 max-w-xl text-base text-muted-foreground">
        Rezerwacje online, przypomnienia i kalendarz w jednym miejscu. {TRIAL_DAYS} dni za darmo, bez zobowiązań.
      </p>
      <Button asChild size="lg" className="mt-6 h-12 rounded-xl px-6 text-base">
        <RegisterLink href="/register" defaultParams={{ ref: source }} data-testid="free-tool-signup-link">
          Załóż konto za darmo
          <ArrowRight className="ml-2 size-5" aria-hidden="true" />
        </RegisterLink>
      </Button>
    </section>
  );
}
