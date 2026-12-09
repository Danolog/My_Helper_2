/**
 * Regulamin (pkt 11.1) i polityka prywatności mówią, gdzie salon akceptuje umowę
 * powierzenia i co zapisujemy. Pierwszą akceptację salon składa przy zakładaniu
 * salonu. Nową wersję akceptuje w panelu: na ekranie importu klientów
 * (POST /api/legal/dpa-acceptance), a przy otwartym zakupie także przy zakupie
 * planu (POST /api/subscriptions/checkout, pole akceptacji umowy). Zakup działa
 * tylko z płatnymi wersjami dokumentów, więc wersja bez płatności o zakupie nie mówi.
 * Wersji dokumentów ten test nie ustala.
 */
import { describe, expect, it } from "vitest";
import { PRIVACY_CONTENT_WITH_PAYMENTS, PRIVACY_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/privacy";
import { TERMS_CONTENT_WITH_PAYMENTS, TERMS_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/terms";

function onlyLine(content: string, prefix: string): string {
  const lines = content.split("\n").filter((line) => line.startsWith(prefix));
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

const TERMS_DPA_ITEM = "1. Salon jest administratorem danych swoich klientów i pracowników.";
const PRIVACY_PROCESSOR_ITEM = "**b) Przetwarzamy dane w imieniu salonu.**";
const PRIVACY_RECORD_ITEM = "- zapis akceptacji regulaminu i umowy powierzenia";

describe("regulamin, pkt 11.1 — gdzie salon akceptuje umowę powierzenia", () => {
  it("bez płatności: przy zakładaniu salonu, nowa wersja na ekranie importu klientów", () => {
    const item = onlyLine(TERMS_CONTENT_WITHOUT_PAYMENTS, TERMS_DPA_ITEM);
    expect(item).toContain("Salon akceptuje ją przy zakładaniu salonu osobnym polem.");
    expect(item).toContain("Nową wersję umowy salon akceptuje w panelu, na ekranie importu klientów.");
    expect(item).toContain("Zapisujemy wersję, datę akceptacji i konto, które ją złożyło.");
    expect(item).not.toContain("zakupie planu");
  });

  it("z płatnościami: nowa wersja także przy zakupie planu", () => {
    const item = onlyLine(TERMS_CONTENT_WITH_PAYMENTS, TERMS_DPA_ITEM);
    expect(item).toContain("Salon akceptuje ją przy zakładaniu salonu osobnym polem.");
    expect(item).toContain(
      "Nową wersję umowy salon akceptuje w panelu, na ekranie importu klientów albo przy zakupie planu."
    );
    expect(item).toContain("Zapisujemy wersję, datę akceptacji i konto, które ją złożyło.");
  });
});

describe("polityka prywatności — akceptacja umowy powierzenia", () => {
  it.each([
    ["bez płatności", PRIVACY_CONTENT_WITHOUT_PAYMENTS],
    ["z płatnościami", PRIVACY_CONTENT_WITH_PAYMENTS],
  ])("%s: pkt 1 b) — przy zakładaniu salonu, nowa wersja w panelu", (_label, content) => {
    const item = onlyLine(content, PRIVACY_PROCESSOR_ITEM);
    expect(item).toContain("Salon akceptuje tę umowę przy zakładaniu salonu, a jej nową wersję w panelu.");
  });

  it("bez płatności: zapis akceptacji obejmuje nową wersję z ekranu importu klientów", () => {
    const item = onlyLine(PRIVACY_CONTENT_WITHOUT_PAYMENTS, PRIVACY_RECORD_ITEM);
    expect(item).toBe(
      "- zapis akceptacji regulaminu i umowy powierzenia przy zakładaniu salonu oraz akceptacji nowej wersji umowy powierzenia w panelu, na ekranie importu klientów (wersja dokumentu, data i konto, które go zaakceptowało);"
    );
  });

  it("z płatnościami: zapis akceptacji obejmuje też nową wersję przyjętą przy zakupie planu", () => {
    const item = onlyLine(PRIVACY_CONTENT_WITH_PAYMENTS, PRIVACY_RECORD_ITEM);
    expect(item).toBe(
      "- zapis akceptacji regulaminu i umowy powierzenia przy zakładaniu salonu oraz akceptacji nowej wersji umowy powierzenia w panelu, na ekranie importu klientów albo przy zakupie planu (wersja dokumentu, data i konto, które go zaakceptowało);"
    );
  });

  it("nie twierdzi, że akceptację zapisujemy tylko przy zakładaniu salonu", () => {
    for (const content of [PRIVACY_CONTENT_WITHOUT_PAYMENTS, PRIVACY_CONTENT_WITH_PAYMENTS]) {
      expect(content).not.toContain("- przy zakładaniu salonu: zapis akceptacji regulaminu i umowy powierzenia");
    }
  });

  it("okres przechowywania obejmuje wszystkie zapisy akceptacji umowy powierzenia", () => {
    expect(PRIVACY_CONTENT_WITHOUT_PAYMENTS).toContain(
      "- **Zapis akceptacji regulaminu i umowy powierzenia:** przez czas trwania umowy i 3 lata od końca roku, w którym umowa się zakończyła."
    );
  });
});
