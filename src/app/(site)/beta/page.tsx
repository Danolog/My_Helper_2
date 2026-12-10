import { BetaSignupForm } from "./_components/BetaSignupForm";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Bezpłatne testy MyHelper dla salonów",
  description:
    "Zgłoszenie salonu do bezpłatnych testów MyHelper: rezerwacje online, kalendarz i przypomnienia dla salonów kosmetycznych, fryzjerskich i gabinetów.",
};

/**
 * Strona zapisu salonu do bety, cel kodu QR z ulotki i listu. Nie ma do niej
 * linków z innych stron ani wpisu w mapie strony: wchodzi się z kodu QR.
 */
export default function BetaSignupPage() {
  return (
    <div className="container mx-auto max-w-2xl px-4 py-10 md:py-16">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">
          Bezpłatne testy MyHelper dla salonów
        </h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Zapraszamy Państwa salon do bezpłatnych testów MyHelper: rezerwacji online, kalendarza i przypomnień o
          wizytach. Po zgłoszeniu wyślemy na podany adres e-mail zaproszenie z dalszymi krokami.
        </p>
      </header>
      <div className="mt-8">
        <BetaSignupForm />
      </div>
    </div>
  );
}
