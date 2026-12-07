import { isFreeToolAIOn, isFreeToolsOn, isModuleFrozen } from "@/lib/features";
import { FREE_TOOLS, FREE_TOOLS_INDEX_PATH, PROFILE_DESCRIPTION_TOOL } from "@/lib/free-tools/catalog";
import type { MetadataRoute } from "next";

/**
 * Publiczne strony do indeksowania. Bez panelu (`/dashboard`), który
 * robots.txt wyklucza. Strona sprzedażowa jest na `/` (dawne `/dla-salonow`
 * przekierowuje tam, więc go tu nie ma). Lista salonów i strona dla klientów
 * należą do katalogu salonów — przy zamrożonym module (`salonCatalog`)
 * przekierowują na `/` i nie trafiają do mapy strony. Darmowe narzędzia
 * (`/narzedzia` i strony narzędzi) są w mapie tylko przy włączonej fladze
 * `FREE_TOOLS` — bez niej odpowiadają 404. Narzędzie z AI (opis profilu)
 * wymaga obu flag: `FREE_TOOLS` i `FREE_TOOL_AI`.
 */
const PUBLIC_PATHS: ReadonlyArray<{
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
  catalog?: true;
  freeTool?: true;
  freeToolAI?: true;
}> = [
  { path: "", changeFrequency: "monthly", priority: 1 },
  { path: "/pricing", changeFrequency: "monthly", priority: 0.9 },
  { path: "/dla-klientow", changeFrequency: "monthly", priority: 0.8, catalog: true },
  { path: "/salons", changeFrequency: "weekly", priority: 0.8, catalog: true },
  { path: FREE_TOOLS_INDEX_PATH, changeFrequency: "monthly", priority: 0.7, freeTool: true },
  ...FREE_TOOLS.map(({ path }) => ({ path, changeFrequency: "monthly" as const, priority: 0.7, freeTool: true as const })),
  { path: PROFILE_DESCRIPTION_TOOL.path, changeFrequency: "monthly", priority: 0.7, freeTool: true, freeToolAI: true },
];

/**
 * Flagi `FREE_TOOLS` i `FREE_TOOL_AI` czytamy przy każdym żądaniu: `sitemap.ts` jest
 * domyślnie liczony raz przy buildzie, a flaga zmienia się na usłudze bez
 * nowego obrazu (build nie zna jej wartości).
 */
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const lastModified = new Date();
  const catalogFrozen = isModuleFrozen("salonCatalog");
  const freeToolsOn = isFreeToolsOn();
  const freeToolAIOn = freeToolsOn && isFreeToolAIOn();

  return PUBLIC_PATHS.filter(
    ({ catalog, freeTool, freeToolAI }) =>
      !(catalog && catalogFrozen) && !(freeTool && !freeToolsOn) && !(freeToolAI && !freeToolAIOn)
  ).map(
    ({ path, changeFrequency, priority }) => ({
      url: `${baseUrl}${path}`,
      lastModified,
      changeFrequency,
      priority,
    })
  );
}
