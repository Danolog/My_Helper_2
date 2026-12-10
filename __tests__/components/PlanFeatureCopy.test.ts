/**
 * Teksty karty „Dostępne w planie Pro” nie obiecują więcej, niż produkt robi:
 * kod rabatowy przyjmuje tylko rezerwacja z panelu (rezerwacja online klientki
 * kodów nie ma), a limit osób dotyczy osób przyjmujących klientów (recepcja
 * poza limitem) — to samo sformułowanie w panelu i w odmowach serwera.
 */
import { describe, expect, it } from "vitest";
import { PLAN_FEATURE_COPY } from "@/components/subscription/plan-feature-gate";
import { EMPLOYEE_LIMIT_REACHED_MESSAGE, employeeLimitExceededForPlanMessage } from "@/lib/plan-access";

describe("teksty funkcji planu Pro", () => {
  it("rabaty: kody rabatowe przy rezerwacji w panelu", () => {
    expect(PLAN_FEATURE_COPY.promotions.description).toBe(
      "Rabat procentowy lub kwotowy i kody rabatowe przy rezerwacji w panelu."
    );
  });

  it("odmowy limitu osób mówią o osobach przyjmujących klientów, nie o pracownikach", () => {
    for (const text of [EMPLOYEE_LIMIT_REACHED_MESSAGE, employeeLimitExceededForPlanMessage(3)]) {
      expect(text).toContain("osoby przyjmujące klientów");
      expect(text).not.toMatch(/\bpracownik(a|ów|ami)?\b/);
    }
  });
});
