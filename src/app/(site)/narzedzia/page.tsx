import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { isFreeToolAIOn, isFreeToolsOn } from "@/lib/features";
import { FREE_TOOLS_INDEX_PATH, freeToolPageMetadata, listedFreeTools } from "@/lib/free-tools/catalog";
import type { Metadata } from "next";

const PAGE_METADATA: Metadata = freeToolPageMetadata({
  path: FREE_TOOLS_INDEX_PATH,
  title: "Darmowe narzędzia dla salonu — cennik i kalkulator pustych terminów",
  description:
    "Darmowe narzędzia dla salonów kosmetycznych, fryzjerskich i gabinetów: generator cennika i kalkulator pustych terminów. Bez konta, bez e-maila.",
});

/** Bez flagi 404 także w metadanych, żeby tytuł i opis nie trafiły do odpowiedzi 404. */
export async function generateMetadata(): Promise<Metadata> {
  if (!isFreeToolsOn()) notFound();
  return PAGE_METADATA;
}

/**
 * Strona zbiorcza darmowych narzędzi, za flagą `FREE_TOOLS` jak same
 * narzędzia: bez flagi 404. Narzędzie z AI na liście tylko przy drugiej
 * fladze `FREE_TOOL_AI`. `force-dynamic`, bo flagi czytamy przy każdym
 * żądaniu — strona statyczna zapamiętałaby stan z chwili buildu.
 */
export const dynamic = "force-dynamic";

export default function FreeToolsIndexPage() {
  if (!isFreeToolsOn()) notFound();
  return (
    <div className="container mx-auto max-w-5xl px-4 py-10 md:py-16">
      <header className="max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">Darmowe narzędzia dla salonu</h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Proste narzędzia do codziennej pracy salonu. Działają w przeglądarce, bez zakładania konta i bez podawania
          e-maila.
        </p>
      </header>
      <ul className="mt-8 grid gap-4 md:grid-cols-2" data-testid="free-tools-list">
        {listedFreeTools(isFreeToolAIOn()).map((tool) => (
          <li key={tool.path}>
            <Link
              href={tool.path}
              className="group flex h-full flex-col rounded-xl border border-border bg-card p-6 transition-colors hover:border-primary"
            >
              <h2 className="text-xl font-semibold text-foreground">{tool.name}</h2>
              <p className="mt-2 flex-1 text-base text-muted-foreground">{tool.summary}</p>
              <span className="mt-4 inline-flex items-center text-sm font-medium text-primary">
                Otwórz narzędzie
                <ArrowRight className="ml-1 size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
