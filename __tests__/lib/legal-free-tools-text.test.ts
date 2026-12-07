/**
 * Teksty prawne darmowych narzędzi bez konta (warunek włączenia FREE_TOOLS
 * i FREE_TOOL_AI, runbook docs/runbook-darmowe-narzedzia.md).
 *
 * Liczby i nazwy w dokumentach pochodzą z kodu narzędzi: klucz i ważność
 * zapisu cennika w przeglądarce, limit opisu profilu na adres, źródło
 * rejestracji z narzędzia. Zmiana w kodzie bez zmiany dokumentu ma tu paść.
 */
import { describe, expect, it } from "vitest";
import { FREE_TOOL_AI_PER_IP_LIMIT } from "@/lib/free-tools/ai-limit";
import { EMPTY_SLOTS_TOOL, PRICE_LIST_TOOL, PROFILE_DESCRIPTION_TOOL } from "@/lib/free-tools/catalog";
import { PRICE_LIST_HANDOFF_KEY, PRICE_LIST_HANDOFF_TTL_MS } from "@/lib/free-tools/price-list-handoff";
import { PRIVACY_CONTENT } from "@/lib/legal/content/privacy";
import { SUBPROCESSORS_CONTENT } from "@/lib/legal/content/subprocessors";
import { TERMS_CONTENT } from "@/lib/legal/content/terms";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { parseLegalMarkdown } from "@/lib/legal/markdown";

const HOUR_MS = 60 * 60 * 1000;

/** Fragment dokumentu od nagłówka do następnego nagłówka tego samego albo wyższego poziomu. */
function section(content: string, heading: string, level: "##" | "###"): string {
  const start = content.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const nextMarkers = level === "##" ? ["\n## "] : ["\n## ", "\n### "];
  const ends = nextMarkers
    .map((marker) => content.indexOf(marker, start + heading.length + 1))
    .filter((index) => index > start);
  return content.slice(start, ends.length > 0 ? Math.min(...ends) : undefined);
}

/** „dd.mm.rrrr” z pierwszego wiersza → data UTC. */
function headerDates(content: string): { version: string } {
  const match = /^Wersja: (\d{2})\.(\d{2})\.(\d{4}) · obowiązuje od: (\d{2})\.(\d{2})\.(\d{4})\n/.exec(content);
  expect(match).not.toBeNull();
  const [, vd, vm, vy] = match!;
  return { version: `${vy}-${vm}-${vd}` };
}

describe("wersje dokumentów", () => {
  it("regulamin: wersja w nagłówku zgodna z rejestrem", () => {
    expect(LEGAL_DOCUMENTS.terms.version).toBe(headerDates(TERMS_CONTENT).version);
  });

  it("pkt 19.2: zapowiedź zmiany e-mailem co najmniej 15 dni przed, bez obietnicy informacji w Aplikacji", () => {
    const pkt19 = section(TERMS_CONTENT, "## 19. Zmiany regulaminu", "##");
    expect(pkt19).toContain("O zmianie informujemy e-mailem co najmniej **15 dni** przed");
    expect(pkt19).not.toContain("i w Aplikacji");
  });

  it("polityka prywatności: wersja w nagłówku zgodna z rejestrem", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe(headerDates(PRIVACY_CONTENT).version);
  });
});

describe("regulamin — darmowe narzędzia bez konta", () => {
  const chapter = () => section(TERMS_CONTENT, "### Darmowe narzędzia bez konta", "###");

  it("rozdział jest w pkt 3 i parser widzi go jako nagłówek trzeciego poziomu", () => {
    const pkt3 = section(TERMS_CONTENT, "## 3. Co to jest MyHelper", "##");
    expect(pkt3).toContain("### Darmowe narzędzia bez konta");
    const headings = parseLegalMarkdown(TERMS_CONTENT).filter((block) => block.type === "heading");
    expect(headings.some((h) => h.type === "heading" && h.level === 3 && JSON.stringify(h.content).includes("Darmowe narzędzia bez konta"))).toBe(true);
  });

  it("opisuje wszystkie trzy narzędzia", () => {
    const text = chapter().toLowerCase();
    for (const tool of [PRICE_LIST_TOOL, EMPTY_SLOTS_TOOL, PROFILE_DESCRIPTION_TOOL]) {
      expect(text, tool.name).toContain(tool.name.toLowerCase());
    }
  });

  it("wynik AI to propozycja do sprawdzenia przed publikacją, bez gwarancji efektu", () => {
    const text = chapter();
    expect(text).toContain("**Propozycje z AI są tylko propozycjami.**");
    expect(text).toContain("Sprawdź tekst przed publikacją.");
    expect(text).toContain("Nie gwarantujemy");
  });

  it("limit opisu profilu na połączenie jest ten sam co w kodzie", () => {
    expect(chapter()).toContain(`najwyżej ${FREE_TOOL_AI_PER_IP_LIMIT} razy na dobę z jednego połączenia`);
  });

  it("zakres usługi w pkt 3 obejmuje narzędzia", () => {
    expect(TERMS_CONTENT).toContain("oraz darmowe narzędzia bez konta opisane niżej.");
  });
});

describe("polityka prywatności — darmowe narzędzia bez konta", () => {
  const toolsSection = () => section(PRIVACY_CONTENT, "### Darmowe narzędzia bez konta (odpowiada MyHelper)", "###");

  it("narzędzia przeglądarkowe nic nie wysyłają; opis profilu idzie do Vertex AI w UE bez zapisu", () => {
    const text = toolsSection();
    expect(text).toContain("Wpisanych danych nie wysyłamy do nas i nie zapisujemy.");
    expect(text).toContain("Google Cloud Vertex AI");
    expect(text).toContain("w Unii Europejskiej");
    expect(text).toContain("Wpisanego tekstu ani propozycji nie zapisujemy w bazie ani w logach aplikacji.");
    expect(text).toContain("do 90 dni");
  });

  it("adres IP jako klucz licznika z limitem z kodu", () => {
    expect(toolsSection()).toContain(`najwyżej ${FREE_TOOL_AI_PER_IP_LIMIT} zestawy propozycji na dobę`);
  });

  it("źródło rejestracji z narzędzia zapisujemy dopiero przy założeniu salonu", () => {
    expect(PRICE_LIST_TOOL.ref.startsWith("narzedzie-")).toBe(true);
    expect(toolsSection()).toContain(`(np. \`${PRICE_LIST_TOOL.ref}\`)`);
    expect(PRIVACY_CONTENT).toContain("darmowe narzędzie, z którego właściciel przeszedł do rejestracji");
  });

  it("pkt 8: klucz i ważność zapisu cennika w przeglądarce zgodne z kodem", () => {
    const pkt8 = section(PRIVACY_CONTENT, "## 8. Pliki cookie i pamięć przeglądarki", "##");
    expect(PRICE_LIST_HANDOFF_TTL_MS).toBe(24 * HOUR_MS);
    const item = pkt8.split("\n").find((line) => line.startsWith(`- \`${PRICE_LIST_HANDOFF_KEY}\``));
    expect(item).toBeDefined();
    expect(item).toContain("„Zrób z tego stronę rezerwacji”");
    expect(item).toContain("starszego niż 24 godziny");
  });

  it("pkt 3: podstawa prawna opisu profilu i ochrona przed nadużyciami", () => {
    const pkt3 = section(PRIVACY_CONTENT, "## 3. Po co przetwarzamy dane i na jakiej podstawie", "##");
    expect(pkt3).toContain("| Przygotowanie propozycji w darmowym narzędziu „opis profilu z AI” | art. 6 ust. 1 lit. b");
    expect(pkt3).toContain("zapytań do opisu profilu z AI");
  });

  it("pkt 4: Vertex AI i Upstash wymieniają opis profilu", () => {
    const rows = section(PRIVACY_CONTENT, "## 4. Komu przekazujemy dane", "##").split("\n");
    const vertex = rows.find((row) => row.includes("usługa Vertex AI"));
    const upstash = rows.find((row) => row.startsWith("| Upstash"));
    expect(vertex).toContain("opis profilu w darmowym narzędziu");
    expect(upstash).toContain("korzystającej z opisu profilu z AI");
  });

  it("pkt 6: okres licznika opisu profilu i brak przechowywania tekstu", () => {
    const pkt6 = section(PRIVACY_CONTENT, "## 6. Jak długo przechowujemy dane", "##");
    expect(pkt6).toContain("- **Licznik opisu profilu z AI (adres IP):** 24 godziny od pierwszego zapytania");
    expect(pkt6).toContain("- **Tekst wpisany w opisie profilu z AI:** nie przechowujemy go.");
  });
});

describe("podprocesorzy — opis profilu", () => {
  it("Vertex AI: dane i cel opisu profilu; Upstash: adres IP z opisu profilu", () => {
    const rows = SUBPROCESSORS_CONTENT.split("\n");
    const vertex = rows.find((row) => row.includes("usługa Vertex AI"));
    const upstash = rows.find((row) => row.startsWith("| Upstash"));
    expect(vertex).toContain("opis profilu (darmowe narzędzie bez konta): specjalność salonu, miasto, kilka słów o salonie i wybrany ton");
    expect(vertex).toContain("opis profilu w darmowym narzędziu (dane, za które odpowiada MyHelper)");
    expect(upstash).toContain("korzystającej z opisu profilu z AI");
  });
});
