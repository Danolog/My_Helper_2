/**
 * Umowa powierzenia (§ 11 ust. 6) i regulamin (pkt 11.8): salon odpowiada za
 * prawdziwość danych kontaktowych klientów i za zgody zbierane przez personel,
 * w tym zgody na zdjęcia. Bez tego zdania akceptacja ryzyka podrobienia zgody
 * na zdjęcie wizyty nie ma podstawy (warunek przed włączeniem flagi zdjęć).
 */
import { describe, expect, it } from "vitest";
import { DPA_CONTENT } from "@/lib/legal/content/dpa";
import { PRIVACY_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/privacy";
import { TERMS_CONTENT, TERMS_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/terms";
import {
  LEGAL_DOCUMENTS,
  PAID_DOCS_VERSION,
  PRIVACY_VERSION_WITH_PAYMENTS,
  PRIVACY_VERSION_WITHOUT_PAYMENTS,
  TERMS_VERSION_WITHOUT_PAYMENTS,
} from "@/lib/legal/documents";

const RESPONSIBILITY =
  "Salon odpowiada za prawdziwość danych kontaktowych klientów wpisanych do kartoteki oraz za zgody klientów, w tym zgody na zdjęcia, zbierane przez jego personel.";

function section(content: string, heading: string, nextHeadingPrefix: string): string {
  const start = content.indexOf(heading);
  const end = content.indexOf(nextHeadingPrefix, start + heading.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return content.slice(start, end);
}

describe("odpowiedzialność salonu za dane kontaktowe i zgody na zdjęcia", () => {
  it("umowa powierzenia, § 11 ust. 6", () => {
    const s11 = section(DPA_CONTENT, "## § 11. Obowiązki Salonu", "\n## § 12.");
    expect(s11).toContain(`6. ${RESPONSIBILITY} Prośba o zgodę wysłana na adres, który nie należy do klienta, narusza Regulamin.`);
  });

  it("regulamin, pkt 11.8", () => {
    const p11 = section(TERMS_CONTENT, "## 11. Obowiązki salonu", "\n## 12.");
    expect(p11).toContain(`8. ${RESPONSIBILITY} Prośba o zgodę wysłana na adres, który nie należy do klienta, narusza regulamin.`);
  });

  // Od PR5 obowiązuje wersja płatna regulaminu i polityki (PAID_DOCS_VERSION,
  // nagłówki sprawdza legal-paid-terms.test.ts). Zdanie 11.8 wprowadziła wersja
  // 10.12.2026, która zostaje wersją bez płatności (wycofanie przełącznika).
  it("wersja 10.12.2026 w umowie powierzenia i w regulaminie bez płatności; obowiązuje wersja płatna", () => {
    const header = "Wersja: 10.12.2026 · obowiązuje od: 10.12.2026\n";
    expect(DPA_CONTENT.startsWith(header)).toBe(true);
    expect(TERMS_CONTENT_WITHOUT_PAYMENTS.startsWith(header)).toBe(true);
    expect(LEGAL_DOCUMENTS.dpa.version).toBe("2026-12-10");
    expect(TERMS_VERSION_WITHOUT_PAYMENTS).toBe("2026-12-10");
    expect(LEGAL_DOCUMENTS.terms.version).toBe(PAID_DOCS_VERSION);
    expect(TERMS_CONTENT_WITHOUT_PAYMENTS).toContain(`8. ${RESPONSIBILITY}`);
  });

  // Polityka dostała wersję 11.12.2026 (pilotaż, Google Cloud Poland); zdania o zdjęciach zostały.
  it("polityka prywatności: wersja bez płatności 11.12.2026 (zdjęcia z wizyt i wiadomości o wolnych terminach), obowiązuje wersja płatna", () => {
    expect(PRIVACY_VERSION_WITHOUT_PAYMENTS).toBe("2026-12-11");
    expect(PRIVACY_CONTENT_WITHOUT_PAYMENTS.startsWith("Wersja: 11.12.2026 · obowiązuje od: 11.12.2026\n")).toBe(true);
    expect(LEGAL_DOCUMENTS.privacy.version).toBe(PRIVACY_VERSION_WITH_PAYMENTS);
  });
});
