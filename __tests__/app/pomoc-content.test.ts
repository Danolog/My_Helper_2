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
import { BASIC_EMPLOYEE_LIMIT } from "@/lib/plan-access";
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

describe("pomoc: zakres planów Basic i Pro", () => {
  const PRO_AND_TRIAL = "w planie Pro i w okresie próbnym";
  const feature = (id: string) => content.FEATURES.find((item) => item.id === id);
  const manualItem = (id: string) => helpManual(true).find((item) => item.id === id);
  const faqAnswer = (question: string) => helpFaq(true).find((item) => item.question === question)?.answer ?? "";

  it("wstęp do funkcji mówi, które moduły są w planie Pro", () => {
    expect(content.FEATURES_INTRO).toContain(
      "Magazyn, rabaty i kody rabatowe oraz raporty zaawansowane działają w planie Pro i w okresie próbnym.",
    );
  });

  it.each(["magazyn", "rabaty", "raporty-zaawansowane"])("funkcja %s: opis mówi o planie Pro i okresie próbnym", (id) => {
    expect(feature(id)?.howTo).toContain(PRO_AND_TRIAL);
  });

  it("raporty podstawowe są w obu planach, nie „zawsze”", () => {
    expect(feature("wyniki")?.howTo).toContain("są w obu planach");
    expect(feature("wyniki")?.howTo).not.toContain("zawsze dostępne");
  });

  it(`zespół i pierwsze kroki: limit ${BASIC_EMPLOYEE_LIMIT} osób w Basic, recepcja poza limitem`, () => {
    expect(feature("zespol")?.howTo).toContain(`W planie Basic salon ma najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby przyjmujące klientów`);
    const step = content.START_STEPS.find((item) => item.id === "pracownicy-grafik");
    expect(step?.what).toContain(`W planie Basic dodasz najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby przyjmujące klientów`);
    expect(step?.what).toContain("Recepcja nie liczy się do limitu.");
  });

  it("moduły, raporty i magazyn w instrukcji: etykieta „W planie Pro” i zakres Pro", () => {
    expect(manualItem("moduly")?.tips).toContain(
      "W planie Basic przy „Magazyn”, „Rabaty i kody rabatowe” i „Raporty zaawansowane” zobaczysz „W planie Pro”, a ich przełącznik jest nieaktywny. Moduł włączony w okresie próbnym możesz wyłączyć.",
    );
    expect(manualItem("raporty")?.tips?.join(" ")).toContain("Ten moduł jest w planie Pro i w okresie próbnym.");
    expect(manualItem("magazyn")?.intro).toContain("Magazyn jest w planie Pro i w okresie próbnym.");
  });

  it("najczęstsze pytania: cena, okres próbny i zmiana planu opisują zakres Basic", () => {
    expect(faqAnswer("Ile kosztuje MyHelper?")).toContain(`Basic obejmuje najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby przyjmujące klientów`);
    expect(faqAnswer(TRIAL_QUESTION)).toContain("W okresie próbnym masz funkcje planu Pro bez limitu osób");
    expect(faqAnswer("Jak zmienić plan z Basic na Pro albo z Pro na Basic?")).toContain(
      `Plan Basic kupisz albo włączysz, gdy salon ma najwyżej ${BASIC_EMPLOYEE_LIMIT} aktywne osoby przyjmujące klientów.`,
    );
    const moduleQuestion = helpFaq(true).find((item) => item.question.startsWith("Nie widzę w menu magazynu"));
    expect(moduleQuestion?.answer).toContain("„Dostępne w planie Pro”");
  });

  it("zakup planu: wskazówka o limicie Basic przy płatności", () => {
    expect(manualItem("zakup-planu")?.tips?.join(" ")).toContain(
      `Plan Basic kupisz, gdy salon ma najwyżej ${BASIC_EMPLOYEE_LIMIT} aktywne osoby przyjmujące klientów.`,
    );
  });
});
