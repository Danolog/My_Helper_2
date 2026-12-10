/**
 * Treść pomocy panelu (`src/app/dashboard/pomoc/content.ts`) w obu wersjach
 * flagi `PAID_TERMS_PUBLISHED`:
 * - wpisy o zakupie planu, fakturze, rezygnacji i zaległej płatności są tylko
 *   w wersji płatnej; przed publikacją w ich miejscu jest okres próbny w pilotażu;
 * - `MANUAL` i `FAQ` to listy dla bieżącej wartości flagi;
 * - pomoc nie obiecuje automatycznych SMS-ów (regulamin pkt 3 i 12.4);
 * - jedyny adres e-mail w treści to `SUPPORT_CONTACT`.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as content from "@/app/dashboard/pomoc/content";
import { FAQ, MANUAL, helpFaq, helpManual } from "@/app/dashboard/pomoc/content";
import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const PAID_MANUAL_IDS = ["zakup-planu"];
const PAID_QUESTIONS = [
  "Ile kosztuje MyHelper?",
  "Jak zrezygnować z subskrypcji?",
  "Gdzie znajdę fakturę za plan?",
  "Płatność za plan się nie udała. Co teraz?",
  "Jak zmienić plan z Basic na Pro albo z Pro na Basic?",
];
const TRIAL_QUESTION = "Ile trwa okres próbny i co będzie po nim?";
const PILOT_SENTENCE = "W czasie pilotażu nie pobieramy opłat.";
const FLAG_VALUES = [false, true] as const;

/** Wszystkie napisy z wartości (rekurencyjnie przez tablice i obiekty). */
function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === "object") return Object.values(value).flatMap(collectStrings);
  return [];
}

/** Cała treść pomocy w danej wersji: stałe modułu i listy z wybraną flagą. */
function allTexts(paidTermsPublished: boolean): string[] {
  return [
    ...collectStrings(Object.values(content).filter((value) => typeof value !== "function")),
    ...collectStrings(helpManual(paidTermsPublished)),
    ...collectStrings(helpFaq(paidTermsPublished)),
  ];
}

describe("pomoc: wersja przed publikacją wersji płatnej", () => {
  const manual = helpManual(false);
  const faq = helpFaq(false);

  it("nie ma instrukcji zakupu planu", () => {
    for (const id of PAID_MANUAL_IDS) expect(manual.map((item) => item.id)).not.toContain(id);
  });

  it("nie ma pytań o cenę, rezygnację, fakturę, zaległą płatność i zmianę planu", () => {
    const questions = faq.map((item) => item.question);
    for (const question of PAID_QUESTIONS) expect(questions).not.toContain(question);
  });

  it("okres próbny opisuje pilotaż: bez opłat, dalszy dostęp przez kontakt", () => {
    const trial = faq.filter((item) => item.question === TRIAL_QUESTION);
    expect(trial).toHaveLength(1);
    expect(trial[0]!.answer).toContain(PILOT_SENTENCE);
    expect(trial[0]!.answer).toContain(SUPPORT_CONTACT);
  });
});

describe("pomoc: wersja po publikacji wersji płatnej", () => {
  const manual = helpManual(true);
  const faq = helpFaq(true);

  it("ma instrukcję zakupu planu z linkiem do subskrypcji", () => {
    const purchase = manual.find((item) => item.id === "zakup-planu");
    expect(purchase?.link?.href).toBe("/dashboard/subscription");
  });

  it("ma pytania o cenę, rezygnację, fakturę, zaległą płatność i zmianę planu", () => {
    const questions = faq.map((item) => item.question);
    for (const question of PAID_QUESTIONS) expect(questions).toContain(question);
  });

  it("okres próbny raz, bez zdania o pilotażu", () => {
    const trial = faq.filter((item) => item.question === TRIAL_QUESTION);
    expect(trial).toHaveLength(1);
    expect(trial[0]!.answer).not.toContain(PILOT_SENTENCE);
  });

  // Wpis bez linku i bez `screen` widzi tylko właściciel; link do subskrypcji
  // też jest tylko dla właściciela. Zespół nie dostaje treści o płatnościach.
  it("wpisy płatne prowadzą do subskrypcji (ekran właściciela)", () => {
    const paid = [
      ...manual.filter((item) => PAID_MANUAL_IDS.includes(item.id)),
      ...faq.filter((item) => PAID_QUESTIONS.includes(item.question)),
    ];
    expect(paid).toHaveLength(PAID_MANUAL_IDS.length + PAID_QUESTIONS.length);
    for (const item of paid) expect(item.link?.href).toBe("/dashboard/subscription");
  });

  it("zachowuje wszystkie wpisy wersji przed publikacją poza okresem próbnym w pilotażu", () => {
    expect(manual.slice(0, helpManual(false).length)).toEqual(helpManual(false));
    const before = helpFaq(false).filter((item) => item.question !== TRIAL_QUESTION);
    expect(faq.slice(0, before.length)).toEqual(before);
  });
});

describe("pomoc: listy dla bieżącej flagi", () => {
  it("MANUAL i FAQ odpowiadają PAID_TERMS_PUBLISHED", () => {
    expect(MANUAL).toEqual(helpManual(PAID_TERMS_PUBLISHED));
    expect(FAQ).toEqual(helpFaq(PAID_TERMS_PUBLISHED));
  });

  it("domyślna wartość parametru to PAID_TERMS_PUBLISHED", () => {
    expect(helpManual()).toEqual(helpManual(PAID_TERMS_PUBLISHED));
    expect(helpFaq()).toEqual(helpFaq(PAID_TERMS_PUBLISHED));
  });

  it.each(FLAG_VALUES)("flaga %s: pytania i identyfikatory instrukcji się nie powtarzają", (flag) => {
    const questions = helpFaq(flag).map((item) => item.question);
    const ids = helpManual(flag).map((item) => item.id);
    expect(new Set(questions).size).toBe(questions.length);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("pomoc: SMS zgodnie z regulaminem", () => {
  it.each(FLAG_VALUES)("flaga %s: brak pytania o automatyczne SMS-y bez polskich liter", (flag) => {
    const questions = helpFaq(flag).map((item) => item.question);
    expect(questions.some((question) => /bez polskich liter/i.test(question))).toBe(false);
  });

  it.each(FLAG_VALUES)("flaga %s: nigdzie nie piszemy, że salony mogą włączyć automatyczne SMS-y", (flag) => {
    const offending = allTexts(flag).filter((text) => /wybran\w* salon/i.test(text));
    expect(offending).toEqual([]);
  });

  it("pytanie o automatyczną wysyłkę odpowiada „Na razie nie”", () => {
    const item = helpFaq(false).find((entry) => entry.question.startsWith("Czy SMS-y mogą wychodzić automatycznie"));
    expect(item?.answer.startsWith("Na razie nie.")).toBe(true);
  });
});

describe("pomoc: rezerwacja z wizytówki Google Maps", () => {
  const entry = helpManual(false).find((item) => item.id === "rezerwacja-z-google-maps");

  it("instrukcja prowadzi do strony z linkiem do rezerwacji i jest w obu wersjach flagi", () => {
    expect(entry?.link?.href).toBe("/dashboard/settings/booking-link");
    expect(helpManual(true).find((item) => item.id === "rezerwacja-z-google-maps")).toEqual(entry);
  });

  it("zaczyna od skopiowania linku w MyHelper i kończy zapisem w Google", () => {
    expect(entry?.steps[0]).toContain("„Kopiuj”");
    expect(entry?.steps.some((step) => step.includes("„Dodaj link”") && step.includes("„Zapisz”"))).toBe(true);
  });

  it("nie obiecuje integracji z Google: MyHelper nie jest partnerem rezerwacji", () => {
    const texts = collectStrings(entry);
    expect(texts.some((text) => text.includes("MyHelper nie jest takim partnerem"))).toBe(true);
    expect(texts.some((text) => /integracj|synchroniz/i.test(text))).toBe(false);
  });
});

describe("pomoc: adresy e-mail", () => {
  const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

  it.each(FLAG_VALUES)("flaga %s: jedyny adres e-mail w treści to SUPPORT_CONTACT", (flag) => {
    const emails = allTexts(flag).flatMap((text) => text.match(EMAIL) ?? []);
    expect(emails.length).toBeGreaterThan(0);
    expect([...new Set(emails)]).toEqual([SUPPORT_CONTACT]);
  });

  it("content.ts nie zawiera adresu e-mail wpisanego na sztywno", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../src/app/dashboard/pomoc/content.ts"), "utf8");
    expect(source.match(EMAIL) ?? []).toEqual([]);
  });
});
