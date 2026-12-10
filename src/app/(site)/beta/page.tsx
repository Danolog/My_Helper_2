import { BetaSignupForm } from "./_components/BetaSignupForm";
import type { Metadata } from "next";

const PILOT_HEADING = "Pilotaż MyHelper dla salonów";

export const metadata: Metadata = {
  title: PILOT_HEADING,
  description:
    "Zaproszenie salonu do pilotażu MyHelper: 2 miesiące gratis, potem 6 miesięcy z rabatem 50% w zamian za krótką opinię co dwa tygodnie.",
};

/**
 * Strona zapisu salonu do pilotażu (beta), cel kodu QR z ulotki i listu. Nie ma do niej
 * linków z innych stron ani wpisu w mapie strony: wchodzi się z kodu QR.
 */
export default function BetaSignupPage() {
  return (
    <div className="container mx-auto max-w-2xl px-4 py-10 md:py-16">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">
          {PILOT_HEADING}
        </h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Zapraszamy Państwa salon do etapu pilotażowego wprowadzania MyHelper na rynek: rezerwacji online,
          kalendarza i przypomnień o wizytach.
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-base text-foreground">
          <li>W podziękowaniu za udział: 2 miesiące korzystania z MyHelper gratis.</li>
          <li>Następnie 6 miesięcy z rabatem 50%.</li>
          <li>W zamian prosimy o krótką opinię co dwa tygodnie, która pomoże nam rozwijać aplikację.</li>
        </ul>
        <p className="mt-4 text-base text-muted-foreground">
          Po zgłoszeniu wyślemy na podany adres e-mail zaproszenie do pilotażu z dalszymi krokami.
        </p>
      </header>
      <div className="mt-8">
        <BetaSignupForm />
      </div>
    </div>
  );
}
