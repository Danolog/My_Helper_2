import { notFound } from "next/navigation";
import { isFreeToolsOn } from "@/lib/features";
import { EMPTY_SLOTS_TOOL, freeToolPageMetadata } from "@/lib/free-tools/catalog";
import { FreeToolPrivacyNote } from "../_components/FreeToolPrivacyNote";
import { FreeToolSignupCta } from "../_components/FreeToolSignupCta";
import { EmptySlotsCalculator } from "./_components/EmptySlotsCalculator";
import type { Metadata } from "next";

const PAGE_METADATA: Metadata = freeToolPageMetadata({
  path: EMPTY_SLOTS_TOOL.path,
  title: "Kalkulator pustych terminów — ile tracisz na pustych terminach i nieprzyjściach",
  description:
    "Darmowy kalkulator dla salonów: policz, ile miesięcznie i rocznie kosztują Cię puste terminy i nieprzyjścia klientów. Bez konta, bez e-maila.",
});

/** Bez flagi 404 także w metadanych, żeby tytuł i opis narzędzia nie trafiły do odpowiedzi 404. */
export async function generateMetadata(): Promise<Metadata> {
  if (!isFreeToolsOn()) notFound();
  return PAGE_METADATA;
}

/**
 * Darmowe narzędzie bez konta, za flagą `FREE_TOOLS` (`isFreeToolsOn`): bez
 * flagi 404. `force-dynamic`, bo flagę czytamy przy każdym żądaniu — strona
 * statyczna zapamiętałaby stan z chwili buildu.
 */
export const dynamic = "force-dynamic";

export default function EmptySlotsCalculatorPage() {
  if (!isFreeToolsOn()) notFound();
  return (
    <div className="container mx-auto max-w-5xl px-4 py-10 md:py-16">
      <header className="max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">
          Ile tracisz na pustych terminach i nieprzyjściach?
        </h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Wpisz kilka liczb o swoim salonie. Kalkulator pokaże, ile pieniędzy miesięcznie i rocznie zostaje w pustych
          terminach i w wizytach, na które klient nie przyszedł.
        </p>
        <FreeToolPrivacyNote />
      </header>
      <div className="mt-8">
        <EmptySlotsCalculator />
      </div>
      <FreeToolSignupCta headline="Wypróbuj MyHelper w swoim salonie" source={EMPTY_SLOTS_TOOL.ref} />
    </div>
  );
}
