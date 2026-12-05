import { notFound } from "next/navigation";
import { isFreeToolsOn } from "@/lib/features";
import { FreeToolPrivacyNote } from "../_components/FreeToolPrivacyNote";
import { FreeToolSignupCta } from "../_components/FreeToolSignupCta";
import { PriceListGenerator } from "./_components/PriceListGenerator";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Generator cennika dla salonu — PDF do druku i grafika na Instagram",
  description:
    "Darmowy generator cennika: wpisz usługi, ceny i czas trwania, pobierz cennik jako PDF do druku i grafikę na Instagram. Bez konta, bez e-maila.",
};

/**
 * Darmowe narzędzie bez konta, za flagą `FREE_TOOLS` (`isFreeToolsOn`): bez
 * flagi 404. `force-dynamic`, bo flagę czytamy przy każdym żądaniu — strona
 * statyczna zapamiętałaby stan z chwili buildu.
 */
export const dynamic = "force-dynamic";

export default function PriceListGeneratorPage() {
  if (!isFreeToolsOn()) notFound();
  return (
    <div className="container mx-auto max-w-5xl px-4 py-10 md:py-16">
      <header className="max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">Generator cennika</h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Wpisz usługi, ceny i czas trwania albo wklej listę z notatek. Pobierz gotowy cennik do druku i grafikę na
          Instagram.
        </p>
        <FreeToolPrivacyNote />
      </header>
      <div className="mt-8">
        <PriceListGenerator />
      </div>
      <FreeToolSignupCta headline="Przyjmuj rezerwacje online w MyHelper" />
    </div>
  );
}
