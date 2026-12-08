/**
 * Zakup planu i płatne wersje dokumentów włączane razem.
 *
 * `isPlanPurchaseOpen()` nie czyta zmiennych środowiska: wynik liczy z
 * przełącznika `PLAN_PURCHASE_SWITCH` i z `PAID_TERMS_PUBLISHED`. Test pada,
 * gdy jedna z flag zostanie włączona bez drugiej.
 */
import { describe, expect, it } from "vitest";
import { PLAN_PURCHASE_SWITCH, isPlanPurchaseOpen, planPurchaseOpenFor } from "@/lib/features";
import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";

describe("zakup planu a płatne wersje dokumentów", () => {
  it("przełącznik zakupu i PAID_TERMS_PUBLISHED mają tę samą wartość", () => {
    expect(
      PLAN_PURCHASE_SWITCH,
      "zakup otwarty bez płatnych dokumentów albo płatne dokumenty bez otwartego zakupu: przełącz obie flagi w jednym PR",
    ).toBe(PAID_TERMS_PUBLISHED);
  });

  it("isPlanPurchaseOpen() jest otwarte dokładnie wtedy, gdy płatne dokumenty są opublikowane", () => {
    expect(isPlanPurchaseOpen()).toBe(PAID_TERMS_PUBLISHED);
  });

  it("dziś zakup zamknięty i dokumenty w wersji bez płatności", () => {
    expect(isPlanPurchaseOpen()).toBe(false);
    expect(PAID_TERMS_PUBLISHED).toBe(false);
  });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ])("przełącznik %s, płatne dokumenty %s → zakup otwarty %s", (purchaseSwitch, paid, open) => {
    expect(planPurchaseOpenFor(purchaseSwitch, paid)).toBe(open);
  });
});
