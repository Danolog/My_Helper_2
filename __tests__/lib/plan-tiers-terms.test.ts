/**
 * Zakres planów według wielkości salonu i regulamin płatny włączane razem.
 *
 * `PLAN_TIERS_ENFORCED` (src/lib/plan-access.ts) przełącza bramki planu Basic
 * (limit osób przyjmujących klientów, magazyn, rabaty, raporty zaawansowane).
 * Regulamin płatny opisuje ten zakres w pkt 12.5. Test pada, gdy jedno zostanie
 * włączone bez drugiego: obiecywalibyśmy wtedy coś innego, niż dajemy
 * (wzór: plan-purchase-paid-terms.test.ts).
 */
import { describe, expect, it } from "vitest";
import { TERMS_CONTENT_WITH_PAYMENTS } from "@/lib/legal/content/terms";
import { BASIC_EMPLOYEE_LIMIT, PLAN_TIERS_ENFORCED } from "@/lib/plan-access";

/** Zdanie pkt 12.5 o limicie Basic; liczba z tej samej stałej co bramka serwera. */
const BASIC_LIMIT_SENTENCE = `dla najwyżej ${BASIC_EMPLOYEE_LIMIT} osób przyjmujących klientów`;
/** Zdanie kontrolne pkt 12.5: recepcja nie wchodzi do limitu (tak liczy bramka). */
const RECEPTION_SENTENCE = "Recepcja nie liczy się do limitu.";

function termsDescribeBasicLimit(terms: string): boolean {
  return terms.includes(BASIC_LIMIT_SENTENCE) && terms.includes(RECEPTION_SENTENCE);
}

describe("zakres planów a regulamin płatny", () => {
  it("PLAN_TIERS_ENFORCED jest włączony wtedy i tylko wtedy, gdy regulamin płatny opisuje limit Basic", () => {
    expect(
      termsDescribeBasicLimit(TERMS_CONTENT_WITH_PAYMENTS),
      "przełącznik planów i regulamin rozjechane: przełącz je w jednym PR",
    ).toBe(PLAN_TIERS_ENFORCED);
  });

  it("regulamin płatny ma oba zdania o limicie albo żadnego", () => {
    expect(TERMS_CONTENT_WITH_PAYMENTS.includes(BASIC_LIMIT_SENTENCE)).toBe(
      TERMS_CONTENT_WITH_PAYMENTS.includes(RECEPTION_SENTENCE),
    );
  });

  // Celowy wyzwalacz (przełączenie planów): zaczerwieni się, gdy ktoś wyłączy
  // plany albo zdejmie ich opis z regulaminu. Wycofanie = świadoma zmiana tego
  // testu w pełnym procesie, przełącznik i regulamin naraz.
  it("plany włączone i opisane w regulaminie płatnym", () => {
    expect(PLAN_TIERS_ENFORCED).toBe(true);
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain(BASIC_LIMIT_SENTENCE);
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain(RECEPTION_SENTENCE);
  });

  it("regulamin płatny: moduły Pro poza planem Basic i zakres Pro w okresie próbnym", () => {
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain(
      "obejmuje funkcje z pkt 3 poza magazynem, rabatami i kodami rabatowymi oraz raportami zaawansowanymi",
    );
    expect(TERMS_CONTENT_WITH_PAYMENTS).toContain("W okresie próbnym salon ma funkcje planu Pro bez limitu osób przyjmujących klientów");
    expect(TERMS_CONTENT_WITH_PAYMENTS).not.toContain("Okres próbny salon zaczyna na planie Basic.");
  });
});
