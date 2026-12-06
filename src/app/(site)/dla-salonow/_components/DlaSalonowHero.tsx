import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { RegisterLink } from "@/components/auth/register-link";
import { Button } from "@/components/ui/button";
import { TRIAL_DAYS } from "@/lib/constants";
import { DesktopShot, PhoneShot } from "./ScreenFrame";

/**
 * Sekcja główna: prawdziwy ekran „Dziś” z panelu (komputer) i kalendarz
 * z telefonu nałożony na jego róg. Teksty opisują tylko działające funkcje
 * (pilnuje __tests__/lib/marketing-truth.test.ts).
 */
export function DlaSalonowHero() {
  return (
    <section className="overflow-hidden bg-background" aria-labelledby="hero-heading">
      <div className="container mx-auto px-4 pt-16 pb-24 md:pt-24 md:pb-32">
        <div className="mx-auto max-w-3xl text-center">
          <p className="mb-5 inline-flex rounded-full bg-secondary px-4 py-1.5 text-sm font-semibold text-primary">
            System rezerwacji dla salonów
          </p>
          <h1 id="hero-heading" className="text-4xl font-bold tracking-tight text-foreground sm:text-5xl md:text-6xl">
            Cały dzień salonu na jednym ekranie
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground md:text-xl">
            Rezerwacje online z linku Twojego salonu, kalendarz zespołu i kartoteka klientów w jednym miejscu.
          </p>
          <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild size="lg" className="h-12 rounded-xl px-6 text-base">
              <RegisterLink href="/register">
                Zacznij za darmo
                <ArrowRight className="ml-2 size-5" aria-hidden="true" />
              </RegisterLink>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-12 rounded-xl px-6 text-base">
              <Link href="#pricing">Zobacz cennik</Link>
            </Button>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">{TRIAL_DAYS} dni za darmo, bez zobowiązań.</p>
        </div>

        <div className="relative mx-auto mt-16 max-w-5xl pr-[14%] md:mt-20">
          <DesktopShot
            src="/marketing/dzis-desktop-light.png"
            darkSrc="/marketing/dzis-desktop-dark.png"
            alt="Ekran „Dziś” w panelu salonu: tabela dzisiejszych wizyt z godziną, klientką, usługą, pracownicą, statusem i ceną oraz statystyki z ostatnich 30 dni"
            sizes="(min-width: 1024px) 860px, 86vw"
            preload
          />
          <PhoneShot
            src="/marketing/kalendarz-telefon-light.png"
            alt="Kalendarz salonu na telefonie: plan dnia pracownicy z godzinami wizyt i przyciskiem dodania nowej wizyty"
            sizes="(min-width: 1024px) 220px, 26vw"
            className="absolute right-0 -bottom-10 w-[26%] max-w-[220px]"
          />
        </div>
        {/* Salon na zrzutach nie jest klientem MyHelper — nie udajemy dowodu społecznego. */}
        <p className="mt-16 text-center text-sm text-muted-foreground">Salon demonstracyjny, dane przykładowe.</p>
      </div>
    </section>
  );
}
