/**
 * Mapa strony i manifest PWA a zamrożony katalog salonów (`salonCatalog`)
 * i flaga darmowych narzędzi (`FREE_TOOLS`).
 *
 * Lista salonów i strona dla klientów przekierowują na `/` — w mapie strony
 * ich nie ma, a aplikacja z ekranu głównego startuje na `/`. Dawne
 * `/dla-salonow` też przekierowuje, więc nie jest indeksowane. Narzędzia
 * są w mapie tylko przy `FREE_TOOLS=on` (bez flagi odpowiadają 404), a opis
 * profilu z AI dodatkowo tylko przy `FREE_TOOL_AI=on`.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import manifest from "@/app/manifest";
import sitemap, { dynamic } from "@/app/sitemap";
import { PLANS } from "@/lib/constants";

const BASE = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
const FREE_TOOL_PATHS = ["/narzedzia", "/narzedzia/generator-cennika", "/narzedzia/kalkulator-pustych-terminow"];
const AI_TOOL_PATH = "/narzedzia/opis-profilu";

function sitemapPaths(): string[] {
  return sitemap().map((entry) => entry.url.slice(BASE.length) || "/");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sitemap", () => {
  it("bez flagi narzędzi: tylko strona główna i cennik", () => {
    vi.stubEnv("FREE_TOOLS", undefined);
    expect(sitemapPaths()).toEqual(["/", "/pricing"]);
  });

  it.each([["off"], ["On"], [""]])("FREE_TOOLS=%j: narzędzi nie ma w mapie", (value) => {
    vi.stubEnv("FREE_TOOLS", value);
    expect(sitemapPaths()).toEqual(["/", "/pricing"]);
  });

  it("z flagą narzędzi: strona zbiorcza i oba narzędzia", () => {
    vi.stubEnv("FREE_TOOLS", "on");
    expect(sitemapPaths()).toEqual(["/", "/pricing", ...FREE_TOOL_PATHS]);
  });

  it("opis profilu z AI tylko przy obu flagach (FREE_TOOLS i FREE_TOOL_AI)", () => {
    vi.stubEnv("FREE_TOOLS", "on");
    vi.stubEnv("FREE_TOOL_AI", undefined);
    expect(sitemapPaths()).not.toContain(AI_TOOL_PATH);
    vi.stubEnv("FREE_TOOL_AI", "on");
    expect(sitemapPaths()).toEqual(["/", "/pricing", ...FREE_TOOL_PATHS, AI_TOOL_PATH]);
    vi.stubEnv("FREE_TOOLS", undefined);
    expect(sitemapPaths()).toEqual(["/", "/pricing"]);
  });

  it("flaga czytana przy każdym żądaniu (mapa nie jest liczona przy buildzie)", () => {
    expect(dynamic).toBe("force-dynamic");
    vi.stubEnv("FREE_TOOLS", "on");
    expect(sitemapPaths()).toContain("/narzedzia");
    vi.stubEnv("FREE_TOOLS", undefined);
    expect(sitemapPaths()).not.toContain("/narzedzia");
  });

  it.each(["/salons", "/dla-klientow", "/dla-salonow"])("%s nie jest w mapie strony", (path) => {
    vi.stubEnv("FREE_TOOLS", "on");
    expect(sitemapPaths()).not.toContain(path);
  });
});

describe("manifest", () => {
  it("start_url to strona główna, nie lista salonów", () => {
    expect(manifest().start_url).toBe("/");
  });

  it("opis z ceną planu Basic: netto + 23% VAT (jak cennik), bez kwoty brutto i bez gwiazdki", () => {
    const description = manifest().description ?? "";
    expect(description).toContain(`od ${PLANS.basic.priceMonthly} zł netto + 23% VAT miesięcznie`);
    expect(description).not.toMatch(/\*|brutto/);
  });
});
