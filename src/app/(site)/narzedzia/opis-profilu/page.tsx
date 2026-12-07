import { notFound } from "next/navigation";
import { isFreeToolAIOn, isFreeToolsOn } from "@/lib/features";
import { freeToolPageMetadata, PROFILE_DESCRIPTION_TOOL } from "@/lib/free-tools/catalog";
import { FreeToolPrivacyNote } from "../_components/FreeToolPrivacyNote";
import { FreeToolSignupCta } from "../_components/FreeToolSignupCta";
import { ProfileDescriptionGenerator } from "./_components/ProfileDescriptionGenerator";
import type { Metadata } from "next";

const PAGE_METADATA: Metadata = freeToolPageMetadata({
  path: PROFILE_DESCRIPTION_TOOL.path,
  title: "Opis profilu salonu na Instagram z AI — darmowy generator",
  description:
    "Darmowy generator opisu profilu salonu na Instagram: podaj specjalność, miasto i kilka słów, a AI przygotuje trzy krótkie propozycje. Bez konta, bez e-maila.",
});

/** Narzędzie dostępne tylko przy obu flagach: `FREE_TOOLS` i `FREE_TOOL_AI`. */
function isAvailable(): boolean {
  return isFreeToolsOn() && isFreeToolAIOn();
}

/** Bez flag 404 także w metadanych, żeby tytuł i opis narzędzia nie trafiły do odpowiedzi 404. */
export async function generateMetadata(): Promise<Metadata> {
  if (!isAvailable()) notFound();
  return PAGE_METADATA;
}

/**
 * Darmowe narzędzie z AI bez konta. Tekst idzie do modelu Google w UE przez
 * `POST /api/narzedzia/opis-profilu` (z limitami), stąd wariant noty o danych
 * `ai`. `force-dynamic`, bo flagi czytamy przy każdym żądaniu.
 */
export const dynamic = "force-dynamic";

export default function ProfileDescriptionPage() {
  if (!isAvailable()) notFound();
  return (
    <div className="container mx-auto max-w-5xl px-4 py-10 md:py-16">
      <header className="max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-foreground md:text-4xl">Opis profilu na Instagram</h1>
        <p className="mt-3 text-lg text-muted-foreground">
          Podaj specjalność, miasto i kilka słów o salonie. AI przygotuje trzy krótkie propozycje opisu profilu, które
          możesz poprawić i wkleić.
        </p>
        <FreeToolPrivacyNote variant="ai" />
      </header>
      <div className="mt-8">
        <ProfileDescriptionGenerator />
      </div>
      <FreeToolSignupCta
        headline="Wklej w opis także link do rezerwacji — załóż go za darmo"
        source={PROFILE_DESCRIPTION_TOOL.ref}
      />
    </div>
  );
}
