/**
 * Polityka prywatności, wersja 11.12.2026: sekcja „Kontakt z salonami” mówi o pilotażu
 * (tak jak zgoda zbierana na stronie /beta), nie o bezpłatnych testach; Google Workspace
 * ma nazwę spółki, z którą mamy umowę (Google Cloud Poland sp. z o.o.), a przekazanie do USA
 * zostaje przy Google LLC; poczta obejmuje też wiadomości, które sami wysyłamy.
 * Polityka ma własną stałą wersji: zakup planu sprawdza tylko wersję regulaminu i umowy powierzenia.
 * Regulamin płatny ma od #874 tę samą datę (11.12.2026), ale z własnej stałej.
 */
import { describe, expect, it } from "vitest";
import { checkLegalAcceptance, requiredLegalVersions } from "@/lib/legal/acceptance";
import { checkoutTermsConsent } from "@/lib/legal/checkout-consent";
import {
  PRIVACY_CONTENT,
  PRIVACY_CONTENT_WITH_PAYMENTS,
  PRIVACY_CONTENT_WITHOUT_PAYMENTS,
} from "@/lib/legal/content/privacy";
import {
  SUBPROCESSORS_CONTENT_WITH_PAYMENTS,
  SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS,
} from "@/lib/legal/content/subprocessors";
import {
  LEGAL_DOCUMENTS,
  PAID_DOCS_VERSION,
  PRIVACY_VERSION_WITH_PAYMENTS,
  PRIVACY_VERSION_WITHOUT_PAYMENTS,
} from "@/lib/legal/documents";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const VARIANTS = [
  ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
  ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
] as const;

const SUBPROCESSOR_VARIANTS = [
  ["bez płatności", SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS],
  ["z płatnościami", SUBPROCESSORS_CONTENT_WITH_PAYMENTS],
] as const;

const WORKSPACE_TABLE_NAME =
  "Google Workspace (Google Cloud Poland sp. z o.o., Warszawa; dane przetwarza też Google LLC, USA)";

/** Sekcja „Kontakt z salonami” do końca dokumentu (jest ostatnią częścią polityki). */
function salonContactSection(content: string): string {
  const start = content.indexOf("## Kontakt z salonami");
  expect(start).toBeGreaterThan(-1);
  return content.slice(start);
}

function numberedSection(content: string, heading: string): string {
  const start = content.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = content.indexOf("\n## ", start + heading.length + 1);
  return content.slice(start, end === -1 ? undefined : end);
}

describe("polityka prywatności: wersja 11.12.2026, zgoda przy zakupie liczy tylko regulamin i umowę powierzenia", () => {
  it.each(VARIANTS)("%s: nagłówek z nową datą", (_name, content) => {
    expect(content.startsWith("Wersja: 11.12.2026 · obowiązuje od: 11.12.2026\n")).toBe(true);
  });

  it("stałe wersji polityki i rejestr", () => {
    expect(PRIVACY_VERSION_WITH_PAYMENTS).toBe("2026-12-11");
    expect(PRIVACY_VERSION_WITHOUT_PAYMENTS).toBe("2026-12-11");
    expect(LEGAL_DOCUMENTS.privacy.version).toBe("2026-12-11");
  });

  it("regulamin w wersji 11.12.2026 (#874): zgoda przy zakupie i wymagane wersje z regulaminu", () => {
    expect(PAID_DOCS_VERSION).toBe("2026-12-11");
    expect(LEGAL_DOCUMENTS.terms.version).toBe(PAID_DOCS_VERSION);
    expect(checkoutTermsConsent()?.version).toBe(PAID_DOCS_VERSION);
    expect(requiredLegalVersions()).toEqual({ terms: PAID_DOCS_VERSION, dpa: LEGAL_DOCUMENTS.dpa.version });
    const check = checkLegalAcceptance(
      { termsVersion: PAID_DOCS_VERSION, dpaVersion: LEGAL_DOCUMENTS.dpa.version ?? undefined, acceptanceSource: "create_salon" },
      requiredLegalVersions(),
    );
    expect(check.ok).toBe(true);
  });

  it("zgoda z poprzednią wersją regulaminu (09.12.2026) dostaje odmowę (kontrola błędu)", () => {
    const check = checkLegalAcceptance(
      { termsVersion: "2026-12-09", dpaVersion: LEGAL_DOCUMENTS.dpa.version ?? undefined, acceptanceSource: "create_salon" },
      requiredLegalVersions(),
    );
    expect(check.ok).toBe(false);
  });

  it("pkt 10 opisuje zmiany z 11.12.2026, zdanie o BLIK zostaje", () => {
    expect(PRIVACY_CONTENT).toContain(
      "Zmiany z 11.12.2026: w części „Kontakt z salonami” opisujemy pilotaż MyHelper zamiast bezpłatnych testów, poprawiliśmy nazwę spółki, z którą mamy umowę na Google Workspace, i uzupełniliśmy opis wiadomości w naszej poczcie (pkt 4 i 5). Zmiana zasad pokazywania numeru BLIK wymaga ponownego potwierdzenia przez właściciela.",
    );
    expect(PRIVACY_CONTENT).not.toContain("Zmiany z 10.12.2026");
  });
});

describe("polityka prywatności: pilotaż zamiast bezpłatnych testów", () => {
  it.each(VARIANTS)("%s: sekcja „Kontakt z salonami” nie mówi o testach", (_name, content) => {
    expect(salonContactSection(content)).not.toMatch(/test/i);
  });

  it.each(VARIANTS)("%s: brak starych brzmień w całej polityce", (_name, content) => {
    for (const old of [
      "bezpłatnych testach",
      "bezpłatnych testach aplikacji",
      "kontakt z salonami w sprawie testów",
      "salonów do testów",
      "zapisać się do testów",
      "Zaproszenie do testów",
      "udziału w testach",
      "wiadomości o testach",
      "w sprawie testów",
    ]) {
      expect(content, old).not.toContain(old);
    }
  });

  it.each(VARIANTS)("%s: nowe zdania o pilotażu", (_name, content) => {
    const section = salonContactSection(content);
    for (const sentence of [
      "a którym proponujemy udział w pilotażu MyHelper, czyli etapie wprowadzania aplikacji na rynek. Warunki pilotażu podajemy w zaproszeniu.",
      "Zaproszenie do pilotażu ze szczegółami i linkiem do rejestracji",
      "**W bazie salonów do pilotażu:**",
      "czy pilotaż może się salonowi przydać.",
      "skąd przepisujemy je do bazy salonów do pilotażu.",
      "zaproponujemy pilotaż.",
      `możesz w każdej chwili sam zgłosić salon do pilotażu na stronie /beta albo napisać na **${SUPPORT_CONTACT}**.`,
      "| Wybór salonów do pilotażu,",
      "| Jednorazowa propozycja udziału w pilotażu",
      "| Zaproszenie do pilotażu ze szczegółami i dalsze wiadomości o pilotażu wysyłane e-mailem |",
      "| Odpowiedzi na Twoje wiadomości w sprawie pilotażu |",
      "nie dobierzemy salonów do pilotażu. Proponujemy pilotaż jeden raz,",
      "- Bazę salonów do pilotażu i przebieg kontaktu",
      "adres e-mail i wiadomości o pilotażu do wycofania zgody albo do końca pilotażu,",
      "do końca wysyłki wiadomości o pilotażu,",
      "**Salon, który założył konto i bierze udział w pilotażu:**",
      "Wpis w bazie salonów do pilotażu usuwamy",
      "do propozycji udziału w pilotażu.",
      "nie napiszemy ponownie w sprawie pilotażu.",
    ]) {
      expect(section, sentence).toContain(sentence);
    }
  });

  it("warunki handlowe pilotażu nie trafiają do polityki", () => {
    const section = salonContactSection(PRIVACY_CONTENT);
    expect(section).not.toContain("50%");
    expect(section).not.toMatch(/2 miesiące|dwa miesiące/);
  });
});

describe("polityka prywatności: Google Workspace i wiadomości, które sami wysyłamy", () => {
  it.each(VARIANTS)("%s: pkt 4, wiersz Google Workspace z Google Cloud Poland i pilotażem", (_name, content) => {
    const pkt4 = numberedSection(content, "## 4. Komu przekazujemy dane");
    const row = pkt4.split("\n").find((line) => line.startsWith("| Google Workspace ("));
    expect(row).toBe(
      `| ${WORKSPACE_TABLE_NAME} | centra danych Google, także poza EOG, w tym w USA | adres e-mail nadawcy, treść wiadomości i załączniki przesłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy | poczta e-mail MyHelper: odpowiedzi na wiadomości, wnioski dotyczące danych osobowych, kontakt z salonami w sprawie pilotażu |`,
    );
    expect(pkt4).not.toContain("| Google Workspace (Google) |");
    expect(pkt4).not.toContain("nasze odpowiedzi |");
  });

  it("pkt 5 bez płatności: Google LLC przy przekazaniu do USA, nowe brzmienie", () => {
    const pkt5 = numberedSection(PRIVACY_CONTENT_WITHOUT_PAYMENTS, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    expect(pkt5).toContain(
      `- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy.\n\n`,
    );
    expect(pkt5).not.toContain(`wiadomości wysłane na ${SUPPORT_CONTACT} i nasze odpowiedzi`);
    expect(pkt5).not.toContain("Google Cloud Poland");
  });

  it("pkt 5 z płatnościami: ta sama pozycja, potem Stripe i Fakturownia", () => {
    const pkt5 = numberedSection(PRIVACY_CONTENT_WITH_PAYMENTS, "## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy");
    expect(pkt5).toContain(
      `- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy;\n- **Stripe, Inc.**: dane płatności za plan salonu;\n`,
    );
    expect(pkt5).not.toContain(`wiadomości wysłane na ${SUPPORT_CONTACT} i nasze odpowiedzi`);
    expect(pkt5).toContain("Podstawą przekazania danych do Google LLC jest ta sama decyzja o **EU-U.S. Data Privacy Framework**.");
  });

  it.each(VARIANTS)("%s: sekcja salonów wskazuje Google Cloud Poland jako dostawcę poczty", (_name, content) => {
    const section = salonContactSection(content);
    expect(section).toContain(
      `- **Google Workspace (Google Cloud Poland sp. z o.o., Warszawa)**: dostawca naszej poczty e-mail. Z tej skrzynki wysyłamy wiadomości do salonów i w niej odbieramy wiadomości na ${SUPPORT_CONTACT}. Google dostaje adres e-mail salonu i treść korespondencji. Dane mogą być przetwarzane także poza Europejskim Obszarem Gospodarczym, w tym w USA, przez Google LLC;`,
    );
    expect(section).not.toContain("**Google Workspace (Google)**");
  });

  it.each(SUBPROCESSOR_VARIANTS)("%s: wykaz podprocesorów z tą samą nazwą i datą 11.12.2026", (_name, content) => {
    expect(content.startsWith("Stan na: 11.12.2026\n")).toBe(true);
    expect(content).toContain(`\n| ${WORKSPACE_TABLE_NAME} | centra danych Google, także poza EOG, w tym w USA |`);
    expect(content).not.toContain("| Google Workspace (Google LLC) |");
  });
});
