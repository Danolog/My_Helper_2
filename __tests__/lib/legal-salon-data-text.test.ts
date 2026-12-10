/**
 * Polityka prywatności, sekcja 2 („Jakie dane przetwarzamy”): punkt o danych
 * salonu opisuje okno zakładania salonu (kreator 4.0, ekran 1). Nazwa, branża,
 * telefon i adres padają przy zakładaniu salonu; nazwa, branża i telefon są
 * wymagane, adres nie; telefon i adres są publiczne na wizytówce salonu.
 * Wersji dokumentu ten test nie zmienia ani nie ustala — decyduje o niej CRCO.
 *
 * Regulamin, pkt 12.10: rejestracja nie ma już wyboru planu, więc punkt nie
 * może mówić o planie „wybranym przy zakładaniu salonu”.
 */
import { describe, expect, it } from "vitest";
import { PRIVACY_CONTENT, PRIVACY_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/privacy";
import { TERMS_CONTENT } from "@/lib/legal/content/terms";

function section2(): string {
  const start = PRIVACY_CONTENT.indexOf("## 2. Jakie dane przetwarzamy");
  const end = PRIVACY_CONTENT.indexOf("\n## 3.", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return PRIVACY_CONTENT.slice(start, end);
}

function salonDataItem(): string {
  const items = section2()
    .split("\n")
    .filter((line) => line.startsWith("- dane salonu:"));
  expect(items).toHaveLength(1);
  return items[0]!;
}

describe("polityka prywatności — dane salonu podawane przy zakładaniu salonu", () => {
  it("wymienia nazwę, branżę, telefon i adres podawane przy zakładaniu salonu", () => {
    expect(salonDataItem()).toMatch(/^- dane salonu: nazwa, branża, telefon i adres, które właściciel podaje przy zakładaniu salonu\./);
  });

  it("nazwa, branża i telefon wymagane; adres dobrowolny", () => {
    const item = salonDataItem();
    expect(item).toContain("Nazwa, branża i telefon są wymagane");
    expect(item).toContain("Adres jest dobrowolny");
  });

  it("telefon i adres widoczne publicznie na wizytówce salonu", () => {
    expect(salonDataItem()).toMatch(/Telefon, adres i e-mail salonu są widoczne publicznie na wizytówce salonu/);
  });

  it("nie twierdzi już, że branża i telefon padają dopiero w ustawieniach", () => {
    expect(salonDataItem()).not.toMatch(/branża podane w ustawieniach/);
  });

  // Od PR5 obowiązuje wersja płatna (nagłówek sprawdza legal-paid-terms.test.ts);
  // 10.12.2026 zostaje wersją bez płatności.
  it("wersja bez płatności: 10.12.2026 (zdjęcia z wizyt i wiadomości o wolnych terminach)", () => {
    expect(PRIVACY_CONTENT_WITHOUT_PAYMENTS.startsWith("Wersja: 10.12.2026 · obowiązuje od: 10.12.2026\n")).toBe(true);
  });
});

describe("regulamin — pkt 12.10 bez planu wybieranego przy zakładaniu salonu", () => {
  it("okres próbny z funkcjami planu Pro, bez „planu wybranego przy zakładaniu salonu”", () => {
    expect(TERMS_CONTENT).not.toContain("plan wybrany przy zakładaniu salonu");
    expect(TERMS_CONTENT).toContain("10. **Zmiana planu.** W okresie próbnym salon ma funkcje planu Pro");
  });
});
