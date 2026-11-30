import { CalendarDays, ClipboardList, Link2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { DesktopShot, PhoneShot } from "./ScreenFrame";

/**
 * Funkcje pokazane na prawdziwych zrzutach z salonu demo
 * (scripts/seed-demo.ts). Każdy punkt opisuje to, co widać na zrzucie.
 */
function FeatureText({
  icon: Icon,
  title,
  text,
  points,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  points: readonly string[];
}) {
  return (
    <div className="max-w-xl">
      <span aria-hidden="true" className="flex size-11 items-center justify-center rounded-xl bg-secondary text-primary">
        <Icon className="size-5" />
      </span>
      <h3 className="mt-5 text-2xl font-bold tracking-tight text-foreground md:text-3xl">{title}</h3>
      <p className="mt-3 text-lg text-muted-foreground">{text}</p>
      <ul className="mt-6 space-y-3">
        {points.map((point) => (
          <li key={point} className="flex gap-3 text-foreground">
            <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" />
            <span>{point}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FeatureRow({ children, reverse }: { children: React.ReactNode; reverse?: boolean }) {
  return (
    <div
      className={cn(
        "grid items-center gap-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16",
        reverse && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:[&>*:first-child]:order-2",
      )}
    >
      {children}
    </div>
  );
}

export function DlaSalonowFeatures() {
  return (
    <section id="features" className="border-t border-border bg-secondary/40 py-20 md:py-28" aria-labelledby="features-heading">
      <div className="container mx-auto px-4">
        <div className="mx-auto mb-16 max-w-2xl text-center md:mb-20">
          <h2 id="features-heading" className="text-3xl font-bold tracking-tight text-foreground md:text-5xl">
            Tak wygląda praca w MyHelper
          </h2>
          <p className="mt-4 text-lg text-muted-foreground">
            Poniżej prawdziwe ekrany aplikacji — bez makiet i zdjęć z banku.
          </p>
          <p className="mt-2 text-sm text-muted-foreground">Salon demonstracyjny, dane przykładowe.</p>
        </div>

        <div className="mx-auto max-w-6xl space-y-24 md:space-y-32">
          <FeatureRow>
            <FeatureText
              icon={CalendarDays}
              title="Kalendarz całego zespołu"
              text="Wizyty wszystkich pracowników obok siebie, w widoku dnia albo tygodnia, na komputerze i w telefonie."
              points={[
                "Przeciągasz wizytę, aby zmienić jej termin.",
                "Blokujesz czas na przerwę albo wolne jednym przyciskiem.",
                "Kolor statusu od razu pokazuje, które wizyty są potwierdzone, a które zakończone.",
              ]}
            />
            <DesktopShot
              src="/marketing/kalendarz-desktop-light.png"
              alt="Kalendarz dnia w panelu salonu: trzy kolumny pracownic z kolorowymi blokami wizyt, legenda statusów i przyciski Nowa wizyta oraz Zablokuj czas"
              sizes="(min-width: 1024px) 680px, 92vw"
            />
          </FeatureRow>

          <FeatureRow reverse>
            <FeatureText
              icon={Link2}
              title="Rezerwacja online z linku salonu"
              text="Wysyłasz klientkom link do swojej wizytówki. Klientka widzi cennik i sama rezerwuje wizytę o dowolnej porze."
              points={[
                "Wizytówka z adresem i cennikiem podzielonym na kategorie.",
                "Rezerwacja w czterech krokach: usługa, pracownik, termin, potwierdzenie.",
                "Nowa wizyta od razu trafia do Twojego kalendarza.",
              ]}
            />
            <div className="mx-auto flex w-full max-w-md items-start justify-center gap-4 sm:gap-6">
              <PhoneShot
                src="/marketing/wizytowka-telefon-light.png"
                alt="Wizytówka salonu na telefonie: nazwa i adres salonu, cennik usług fryzjerskich z czasem trwania i przycisk Zarezerwuj wizytę"
                sizes="(min-width: 640px) 210px, 44vw"
                className="w-1/2"
              />
              <PhoneShot
                src="/marketing/rezerwacja-telefon-light.png"
                alt="Rezerwacja wizyty na telefonie: krok pierwszy z czterech, wybór usługi z listy z ceną i czasem trwania"
                sizes="(min-width: 640px) 210px, 44vw"
                className="mt-12 w-1/2"
              />
            </div>
          </FeatureRow>

          <FeatureRow>
            <FeatureText
              icon={ClipboardList}
              title="Klienci w jednym miejscu"
              text="Kartoteka klientów salonu z kontaktem i historią wizyt pod ręką przed każdą kolejną wizytą."
              points={[
                "Szukasz klientki po imieniu, nazwisku, telefonie albo e-mailu.",
                "Filtrujesz listę po dacie dodania, dacie wizyty i alergiach.",
                "Informację o alergii zapisujesz tylko za zgodą klientki.",
              ]}
            />
            <DesktopShot
              src="/marketing/klienci-desktop-light.png"
              alt="Lista klientów w panelu salonu: wyszukiwarka, filtry i tabela z imieniem i nazwiskiem, telefonem, alergiami, datą wizyty i datą dodania"
              sizes="(min-width: 1024px) 680px, 92vw"
            />
          </FeatureRow>
        </div>
      </div>
    </section>
  );
}
