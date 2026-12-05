import { ArrowRight } from "lucide-react";
import { RegisterLink } from "@/components/auth/register-link";
import { Button } from "@/components/ui/button";
import { TRIAL_DAYS } from "@/lib/constants";

export function DlaSalonowCta() {
  return (
    <section className="border-t border-border bg-secondary/40" aria-labelledby="cta-heading">
      <div className="container mx-auto px-4 py-20 text-center md:py-28">
        <h2 id="cta-heading" className="text-3xl font-bold tracking-tight text-foreground md:text-5xl">
          Gotowy na zmianę?
        </h2>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-muted-foreground">
          Sprawdź MyHelper w swoim salonie.
          {" "}{TRIAL_DAYS} dni za darmo, bez zobowiązań.
        </p>
        <Button asChild size="lg" className="mt-10 h-12 rounded-xl px-6 text-base">
          <RegisterLink href="/register">
            Załóż konto za darmo
            <ArrowRight className="ml-2 size-5" aria-hidden="true" />
          </RegisterLink>
        </Button>
      </div>
    </section>
  );
}
