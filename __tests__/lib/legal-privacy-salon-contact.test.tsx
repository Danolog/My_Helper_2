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
import { checkLegalAcceptance, requiredLegalVersions } from "@/lib/legal/acceptance";
import {
  SUBPROCESSORS_CONTENT_WITH_PAYMENTS,
  SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS,
} from "@/lib/legal/content/subprocessors";
import {
  LEGAL_DOCUMENT_KEYS,
  LEGAL_DOCUMENTS,
  PAID_DOCS_VERSION,
  PRIVACY_VERSION_WITH_PAYMENTS,
  type LegalDocuments,
} from "@/lib/legal/documents";
import { parseLegalMarkdown, type LegalBlock, type LegalInline } from "@/lib/legal/markdown";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const ANCHOR = "kontakt-z-salonami";
const WORKSPACE_TABLE_NAME =
  "Google Workspace (Google Cloud Poland sp. z o.o., Warszawa; dane przetwarza też Google LLC, USA)";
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

  it("tabela celów i podstaw ma 7 wierszy po 2 kolumny", () => {
    const table = parseLegalMarkdown(salonContactSection(PRIVACY_CONTENT)).find((block) => block.type === "table");
    expect(table?.type).toBe("table");
    if (table?.type !== "table") return;
    expect(table.header.map(plain)).toEqual(["Cel", "Podstawa (RODO)"]);
    expect(table.rows).toHaveLength(7);
    expect(table.rows.every((row) => row.length === 2)).toBe(true);
  });

  it("dostawca poczty to Google Workspace, bez znacznika do uzupełnienia", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(section).toContain(
      `- **Google Workspace (Google Cloud Poland sp. z o.o., Warszawa)**: dostawca naszej poczty e-mail. Z tej skrzynki wysyłamy wiadomości do salonów i w niej odbieramy wiadomości na ${SUPPORT_CONTACT}. Google dostaje adres e-mail salonu i treść korespondencji. Dane mogą być przetwarzane także poza Europejskim Obszarem Gospodarczym, w tym w USA, przez Google LLC; podstawą przekazania jest decyzja Komisji Europejskiej o odpowiednim stopniu ochrony (EU-US Data Privacy Framework) i standardowe klauzule umowne.`,
    );
    expect(section).toContain("Przekazanie danych do USA (Resend, Upstash, Google Workspace) opisujemy w pkt 5.");
    expect(section).not.toContain("Dostawca naszej poczty e-mail");
    expect(section).not.toContain("[D4");
    expect(section).not.toContain("DO UZUPEŁNIENIA");
  });

  it("adres kontaktowy pochodzi z SUPPORT_CONTACT (6 miejsc w sekcji)", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(section.split(SUPPORT_CONTACT)).toHaveLength(7);
    expect(section).toContain(`albo napisać na **${SUPPORT_CONTACT}**.`);
  });

  it.each([
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ])("%s: pierwszy kontakt jednym z czterech sposobów, e-mail i telefon bez wcześniejszej zgody (wersja 2)", (_name, content) => {
    const section = salonContactSection(content);
    expect(section).toContain("Z salonem kontaktujemy się po raz pierwszy **jednym** z czterech sposobów:\n");
    expect(section).toContain("- **e-mail** na adres, który salon sam opublikował jako kontakt do salonu. Tę pierwszą wiadomość wysyłamy **bez Twojej wcześniejszej zgody**.");
    expect(section).toContain("- **telefon** na numer, który salon sam opublikował jako kontakt do salonu, także **bez Twojej wcześniejszej zgody**, w dni robocze między 10:00 a 17:00.");
    expect(section).toContain("- **Operator telekomunikacyjny**, przez którego dzwonimy: numer telefonu salonu i dane połączenia.");
    expect(section).toContain("Ten skrócony wpis (lista „nie ponawiać”) usuwamy po 12 miesiącach od pierwszego kontaktu.");
    expect(section).toContain("Potwierdzenie sprzeciwu wysyłamy najpóźniej w ciągu 7 dni.");
    expect(section).not.toContain("trzy sposoby");
    expect(section).not.toContain("tylko po Twojej zgodzie");
    expect(section).not.toContain("Wersja 2");
  });

  it("polityka ma nową datę 11.12.2026, regulamin zostaje w wersji 09.12.2026 (bez 409 przy zakupie)", () => {
    expect(LEGAL_DOCUMENTS.terms.version).toBe(PAID_DOCS_VERSION);
    expect(PAID_DOCS_VERSION).toBe("2026-12-09");
    expect(PRIVACY_VERSION_WITH_PAYMENTS).toBe("2026-12-11");
    expect(LEGAL_DOCUMENTS.privacy.version).toBe(PRIVACY_VERSION_WITH_PAYMENTS);
    expect(PRIVACY_CONTENT_WITH_PAYMENTS.startsWith("Wersja: 11.12.2026 · obowiązuje od: 11.12.2026\n")).toBe(true);
    expect(PRIVACY_CONTENT).toContain(
      "Zmiany z 11.12.2026: w części „Kontakt z salonami” opisujemy pilotaż MyHelper zamiast bezpłatnych testów, poprawiliśmy nazwę spółki, z którą mamy umowę na Google Workspace, i uzupełniliśmy opis wiadomości w naszej poczcie (pkt 4 i 5).",
    );
  });
});

/** Fragment od nagłówka do następnego nagłówka `## `. */
function numberedSection(source: string, heading: string): string {
  const start = source.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = source.indexOf("\n## ", start + heading.length + 1);
  return source.slice(start, end === -1 ? undefined : end);
}

describe("Polityka prywatności i podprocesorzy: Google Workspace (poczta e-mail)", () => {
  it.each([
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ])("%s: pkt 4 ma wiersz Google Workspace przed odbiorcami numeru BLIK", (_name, content) => {
    const pkt4 = numberedSection(content, "## 4. Komu przekazujemy dane");
    const row = pkt4.split("\n").find((line) => line.startsWith(`| ${WORKSPACE_TABLE_NAME} |`));
    expect(row).toBe(
      `| ${WORKSPACE_TABLE_NAME} | centra danych Google, także poza EOG, w tym w USA | adres e-mail nadawcy, treść wiadomości i załączniki przesłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy | poczta e-mail MyHelper: odpowiedzi na wiadomości, wnioski dotyczące danych osobowych, kontakt z salonami w sprawie pilotażu |`,
    );
    expect(pkt4.indexOf(`| ${WORKSPACE_TABLE_NAME} |`)).toBeGreaterThan(pkt4.indexOf("| Upstash, Inc. |"));
    expect(pkt4.indexOf(`| ${WORKSPACE_TABLE_NAME} |`)).toBeLessThan(pkt4.indexOf("| **Każda osoba rezerwująca wizytę z zadatkiem"));
  });

  it.each([
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ])("%s: pkt 5 ma Google LLC na liście transferów i podstawę DPF z SCC", (_name, content) => {
    const pkt5 = numberedSection(content, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    expect(pkt5).toContain(`- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy`);
    expect(pkt5).toContain(
      "Podstawą przekazania danych do Google LLC jest ta sama decyzja o **EU-U.S. Data Privacy Framework**. Google LLC jest na oficjalnej liście programu, a umowa z Google zawiera dodatkowo standardowe klauzule umowne.",
    );
    const firstParagraph = pkt5.split("\n\n")[1] ?? "";
    expect(firstParagraph).toContain("przetwarzają dane w EOG");
    expect(firstParagraph).not.toContain("Google Workspace");
  });

  it("pkt 5 bez płatności: Upstash, potem Google Workspace jako ostatni punkt listy", () => {
    const pkt5 = numberedSection(PRIVACY_CONTENT_WITHOUT_PAYMENTS, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    expect(pkt5).toContain(
      `w tym przez spółkę w USA (np. przy wsparciu technicznym);\n- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy.\n\n`,
    );
  });

  it("pkt 5 z płatnościami: kolejność Resend, Upstash, Google Workspace, Stripe, Fakturownia", () => {
    const pkt5 = numberedSection(PRIVACY_CONTENT_WITH_PAYMENTS, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    const order = ["- **Resend", "- **Upstash, Inc.**", "- **Google Workspace (Google LLC)**", "- **Stripe, Inc.**", "- **podwykonawcy Fakturowni**"].map((item) =>
      pkt5.indexOf(item),
    );
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(pkt5).toContain("nasze odpowiedzi i wiadomości, które sami wysyłamy;\n- **Stripe, Inc.**");
    expect(pkt5).toContain("dane z faktur za plan.\n\n");
    expect(pkt5).toContain(
      "włączone do umowy powierzenia z Upstash. Podstawą przekazania danych do Stripe, Inc. i do podwykonawców Fakturowni w USA jest ta sama decyzja",
    );
  });

  it.each([
    ["bez płatności", SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", SUBPROCESSORS_CONTENT_WITH_PAYMENTS],
  ])("%s: lista podprocesorów ma wiersz Google Workspace po Upstash i datę 11.12.2026", (_name, content) => {
    expect(content.startsWith("Stan na: 11.12.2026\n")).toBe(true);
    const rows = content.split("\n");
    const google = rows.findIndex((row) => row.startsWith(`| ${WORKSPACE_TABLE_NAME} |`));
    const upstash = rows.findIndex((row) => row.startsWith("| Upstash, Inc. |"));
    expect(google).toBe(upstash + 1);
    expect(rows[google]).toContain("EU-U.S. Data Privacy Framework (decyzja Komisji (UE) 2023/1795)");
    expect(rows[google]).toContain("dodatkowo standardowe klauzule umowne w umowie z Google");
    expect(rows[google]).toContain(SUPPORT_CONTACT);
    expect(content).toContain(
      "Upstash, Inc. i Google Workspace przetwarzają wyłącznie dane, za które odpowiada MyHelper jako administrator (ochrona przed nadużyciami, poczta e-mail), dlatego nie ma ich w załączniku A.",
    );
  });

  it("wariant płatny podprocesorów: zdanie o Stripe i Fakturowni po zdaniu o Upstash i Google Workspace", () => {
    expect(SUBPROCESSORS_CONTENT_WITH_PAYMENTS).toContain(
      "dlatego nie ma ich w załączniku A. Tak samo Stripe i Fakturownia:",
    );
  });
});

describe("Zakup planu nie zależy od wersji polityki prywatności", () => {
  const withPrivacyVersion = (version: string | null): LegalDocuments => ({
    ...LEGAL_DOCUMENTS,
    privacy: { ...LEGAL_DOCUMENTS.privacy, version },
  });

  it("wymagane wersje to tylko regulamin i DPA, bez polityki", () => {
    expect(requiredLegalVersions()).toEqual({ terms: PAID_DOCS_VERSION, dpa: LEGAL_DOCUMENTS.dpa.version });
    expect(requiredLegalVersions(true, LEGAL_DOCUMENTS)).not.toHaveProperty("privacy");
  });

  it.each(["2026-12-09", "2099-01-01", null])("polityka w wersji %s nie zmienia wymaganych wersji (brak 409)", (version) => {
    expect(requiredLegalVersions(true, withPrivacyVersion(version))).toEqual(requiredLegalVersions(true, LEGAL_DOCUMENTS));
  });

  it("akceptacja bieżących wersji regulaminu i DPA przechodzi przy innej wersji polityki", () => {
    const required = requiredLegalVersions(true, withPrivacyVersion("2099-01-01"));
    const check = checkLegalAcceptance(
      { termsVersion: PAID_DOCS_VERSION, dpaVersion: LEGAL_DOCUMENTS.dpa.version ?? undefined, acceptanceSource: "create_salon" },
      required,
    );
    expect(check.ok).toBe(true);
  });

  it("zmiana wersji regulaminu nadal daje odmowę (kontrola błędu)", () => {
    const required = requiredLegalVersions(true, {
      ...LEGAL_DOCUMENTS,
      terms: { ...LEGAL_DOCUMENTS.terms, version: "2099-01-01" },
    });
    const check = checkLegalAcceptance(
      { termsVersion: PAID_DOCS_VERSION, dpaVersion: LEGAL_DOCUMENTS.dpa.version ?? undefined, acceptanceSource: "create_salon" },
      required,
    );
    expect(check.ok).toBe(false);
  });
});

describe("Kontakt z salonami — poprawki Ryana (runda 3)", () => {
  for (const [name, content] of [
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ] as const) {
    it(`${name}: sekcja wskazuje rolę administratora i jednolitą nazwę Google`, () => {
      const section = content.slice(content.indexOf(HEADING));
      expect(section).toContain(
        "Wiadomości e-mail wysyła i dzwoni wyłącznie administrator (pkt 1) osobiście, ręcznie,"
      );
      expect(section).not.toContain("Gradzik");
      expect(content).not.toContain("Google Ireland");
    });
  }
});
