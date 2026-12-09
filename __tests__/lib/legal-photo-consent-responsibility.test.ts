/**
 * Umowa powierzenia (§ 11 ust. 6) i regulamin (pkt 11.8): salon odpowiada za
 * prawdziwość danych kontaktowych klientów i za zgody zbierane przez personel,
 * w tym zgody na zdjęcia. Bez tego zdania akceptacja ryzyka podrobienia zgody
 * na zdjęcie wizyty nie ma podstawy (warunek przed włączeniem flagi zdjęć).
 */
import { describe, expect, it } from "vitest";
import { DPA_CONTENT } from "@/lib/legal/content/dpa";
import { TERMS_CONTENT } from "@/lib/legal/content/terms";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";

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

  it("wersja 10.12.2026 w treści i w rejestrze dokumentów", () => {
    const header = "Wersja: 10.12.2026 · obowiązuje od: 10.12.2026\n";
    expect(DPA_CONTENT.startsWith(header)).toBe(true);
    expect(TERMS_CONTENT.startsWith(header)).toBe(true);
    expect(LEGAL_DOCUMENTS.dpa.version).toBe("2026-12-10");
    expect(LEGAL_DOCUMENTS.terms.version).toBe("2026-12-10");
  });

  it("polityka prywatności w tej samej wersji (zdjęcia z wizyt i wiadomości o wolnych terminach)", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe("2026-12-10");
  });
});
