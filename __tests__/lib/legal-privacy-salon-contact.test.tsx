/**
 * Polityka prywatności: sekcja „Kontakt z salonami” (pozyskanie salonów do bety) z kotwicą
 * `#kontakt-z-salonami`, żeby link /privacy#kontakt-z-salonami (list, ulotka, strona /beta)
 * prowadził prosto do niej. Kotwicę daje składnia `{#id}` na końcu nagłówka.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LegalContent } from "@/components/legal/legal-content";
import { LEGAL_CONTENT } from "@/lib/legal/content";
import {
  PRIVACY_CONTENT,
  PRIVACY_CONTENT_WITH_PAYMENTS,
  PRIVACY_CONTENT_WITHOUT_PAYMENTS,
} from "@/lib/legal/content/privacy";
import { LEGAL_DOCUMENT_KEYS, LEGAL_DOCUMENTS, PAID_DOCS_VERSION } from "@/lib/legal/documents";
import { parseLegalMarkdown, type LegalBlock, type LegalInline } from "@/lib/legal/markdown";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const ANCHOR = "kontakt-z-salonami";
const HEADING = `## Kontakt z salonami {#${ANCHOR}}`;

type Heading = Extract<LegalBlock, { type: "heading" }>;

function plain(nodes: readonly LegalInline[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text" || node.type === "code") return node.text;
      if (node.type === "strong" || node.type === "link") return plain(node.children);
      return "";
    })
    .join("");
}

function headings(source: string): Heading[] {
  return parseLegalMarkdown(source).filter((block): block is Heading => block.type === "heading");
}

/** Treść sekcji od jej nagłówka do końca dokumentu albo do następnego nagłówka `## `. */
function salonContactSection(source: string): string {
  const start = source.indexOf(HEADING);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n## ", start + HEADING.length);
  return source.slice(start, end === -1 ? undefined : end);
}

describe("parseLegalMarkdown: kotwica nagłówka", () => {
  it("`{#id}` na końcu nagłówka daje id i znika z tekstu", () => {
    expect(parseLegalMarkdown("## Tytuł sekcji {#tytul-sekcji}")).toEqual([
      { type: "heading", level: 2, content: [{ type: "text", text: "Tytuł sekcji" }], id: "tytul-sekcji" },
    ]);
    expect(parseLegalMarkdown("### Podtytuł {#pod-2}")[0]).toMatchObject({ level: 3, id: "pod-2" });
  });

  it("nagłówek bez kotwicy nie ma id", () => {
    const [block] = parseLegalMarkdown("## 1. Kto odpowiada za Twoje dane");
    expect(block).toEqual({
      type: "heading",
      level: 2,
      content: [{ type: "text", text: "1. Kto odpowiada za Twoje dane" }],
    });
    expect(block !== undefined && "id" in block).toBe(false);
  });

  it("niepoprawna kotwica (wielkie litery, spacja, znaki spoza a-z0-9-) zostaje tekstem", () => {
    for (const source of ["## A {#Duże}", "## A {#dwa slowa}", "## A {#x_y}", "## A {#-x}", "## A {#}", "## A {#a} b"]) {
      const [block] = headings(source);
      expect(block?.id, source).toBeUndefined();
      expect(plain(block?.content ?? []), source).toBe(source.slice(3));
    }
  });

  it("w opublikowanych dokumentach żaden nagłówek nie pokazuje surowego `{#`", () => {
    for (const key of LEGAL_DOCUMENT_KEYS) {
      for (const heading of headings(LEGAL_CONTENT[key])) {
        expect(plain(heading.content), key).not.toContain("{#");
      }
    }
  });
});

describe("Polityka prywatności: sekcja „Kontakt z salonami”", () => {
  it.each([
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ])("%s: dokładnie jeden nagłówek z kotwicą #kontakt-z-salonami", (_name, content) => {
    const anchored = headings(content).filter((heading) => heading.id === ANCHOR);
    expect(anchored).toHaveLength(1);
    expect(anchored[0]?.level).toBe(2);
    expect(plain(anchored[0]?.content ?? [])).toBe("Kontakt z salonami");
  });

  it("strona /privacy renderuje nagłówek z id, do którego prowadzi link", () => {
    expect(LEGAL_DOCUMENTS.privacy.href).toBe("/privacy");
    const { container } = render(<LegalContent blocks={parseLegalMarkdown(PRIVACY_CONTENT)} />);
    const target = container.querySelector(`#${ANCHOR}`);
    expect(target?.tagName).toBe("H2");
    expect(target?.textContent).toBe("Kontakt z salonami");
    expect(container.querySelectorAll("[id]")).toHaveLength(1);
  });

  it("sekcja jest na końcu polityki, po pkt 10, i ma swoje podsekcje", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(PRIVACY_CONTENT.indexOf(HEADING)).toBeGreaterThan(PRIVACY_CONTENT.indexOf("## 10. Kontakt i zmiany polityki"));
    expect(PRIVACY_CONTENT.endsWith(section)).toBe(true);
    for (const sub of [
      "### Skąd mamy dane salonu",
      "### Jakie dane zapisujemy",
      "### Po co przetwarzamy dane i na jakiej podstawie",
      "### Komu przekazujemy dane",
      "### Jak długo przechowujemy dane",
      "### Twoje prawa",
    ]) {
      expect(section, sub).toContain(`\n${sub}\n`);
    }
  });

  it("tabela celów i podstaw ma 6 wierszy po 2 kolumny", () => {
    const table = parseLegalMarkdown(salonContactSection(PRIVACY_CONTENT)).find((block) => block.type === "table");
    expect(table?.type).toBe("table");
    if (table?.type !== "table") return;
    expect(table.header.map(plain)).toEqual(["Cel", "Podstawa (RODO)"]);
    expect(table.rows).toHaveLength(6);
    expect(table.rows.every((row) => row.length === 2)).toBe(true);
  });

  it("dostawca poczty to Google Workspace, bez znacznika do uzupełnienia", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(section).toContain("- **Dostawca naszej poczty e-mail**: Google Workspace (Google). Dostaje adres e-mail salonu i treść korespondencji.");
    expect(section).not.toContain("[D4");
    expect(section).not.toContain("DO UZUPEŁNIENIA");
  });

  it("adres kontaktowy pochodzi z SUPPORT_CONTACT (5 miejsc w sekcji)", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(section.split(SUPPORT_CONTACT)).toHaveLength(6);
    expect(section).toContain(`albo napisać na **${SUPPORT_CONTACT}**.`);
  });

  it("nowa sekcja nie zmienia wersji polityki (bez ponownej akceptacji i bez 409 przy zakupie)", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe(PAID_DOCS_VERSION);
    expect(PAID_DOCS_VERSION).toBe("2026-12-09");
    expect(PRIVACY_CONTENT_WITH_PAYMENTS.startsWith("Wersja: 09.12.2026 · obowiązuje od: 09.12.2026\n")).toBe(true);
  });
});
