/**
 * Test wywołuje safeParse schematów subscriptionCheckoutSchema,
 * downgradeSubscriptionSchema i registerSubscriptionSchema z prawdziwą listą
 * PLANS_ON_SALE z @/lib/plan-catalog (bez atrapy) i sprawdza wynik oraz
 * komunikat błędu. Sprawdza też, że CHECKOUT_PLAN_SLUGS to ta sama tablica
 * co PLANS_ON_SALE.
 *
 * Plan Pro jest w sprzedaży: rejestracja go przyjmuje (okres próbny Pro),
 * a schemat checkoutu też — zakupu odmawia dopiero trasa (409
 * PURCHASE_CLOSED przy zamkniętym zakupie, subscriptions-checkout.test.ts,
 * blok (j)). Slug spoza listy to "gold".
 */
import { describe, it, expect } from "vitest";
import {
  CHECKOUT_PLAN_SLUGS,
  downgradeSubscriptionSchema,
  registerSubscriptionSchema,
  subscriptionCheckoutSchema,
} from "@/lib/api-validation";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";

const NOT_ON_SALE = "gold";
// Wersja regulaminu z pola zgody (trasa porównuje ją z bieżącą; schemat sprawdza tylko kształt).
const TERMS = "2026-12-09";
// Nazwa salonu jest wymagana w registerSubscriptionSchema; testy planu podają poprawną.
const SALON_NAME = "Studio Anny";

describe("schematy planów a PLANS_ON_SALE", () => {
  it("PLANS_ON_SALE zawiera basic i pro", () => {
    expect([...PLANS_ON_SALE]).toEqual(["basic", "pro"]);
  });

  it(`subscriptionCheckoutSchema.safeParse({ planSlug: "${NOT_ON_SALE}" }).success === false`, () => {
    expect(subscriptionCheckoutSchema.safeParse({ planSlug: NOT_ON_SALE, acceptedTermsVersion: TERMS }).success).toBe(false);
  });

  it.each(PLANS_ON_SALE)(
    "subscriptionCheckoutSchema.safeParse({ planSlug: %j, acceptedTermsVersion }).success === true",
    (slug) => {
      expect(subscriptionCheckoutSchema.safeParse({ planSlug: slug, acceptedTermsVersion: TERMS }).success).toBe(true);
    },
  );

  it.each(PLANS_ON_SALE)(
    "subscriptionCheckoutSchema: { planSlug: %j } bez acceptedTermsVersion → success === false (zgoda wymagana)",
    (slug) => {
      expect(subscriptionCheckoutSchema.safeParse({ planSlug: slug }).success).toBe(false);
    },
  );

  it("CHECKOUT_PLAN_SLUGS jest tą samą tablicą co PLANS_ON_SALE (toBe)", () => {
    expect(CHECKOUT_PLAN_SLUGS).toBe(PLANS_ON_SALE);
  });

  it(`komunikat błędu dla planSlug "${NOT_ON_SALE}" (error.issues[0].message) zawiera każdy element PLANS_ON_SALE i nie zawiera "${NOT_ON_SALE}"`, () => {
    const result = subscriptionCheckoutSchema.safeParse({ planSlug: NOT_ON_SALE, acceptedTermsVersion: TERMS });

    expect(result.success).toBe(false);
    const message = result.error!.issues[0]!.message;
    for (const slug of PLANS_ON_SALE) {
      expect(message).toContain(slug);
    }
    expect(message).not.toContain(NOT_ON_SALE);
  });

  it('downgradeSubscriptionSchema.safeParse({ targetPlanSlug: "pro" }).success === true', () => {
    expect(downgradeSubscriptionSchema.safeParse({ targetPlanSlug: "pro" }).success).toBe(true);
  });

  it('registerSubscriptionSchema.safeParse({ planSlug: "pro" }).success === true (okres próbny Pro)', () => {
    expect(registerSubscriptionSchema.safeParse({ planSlug: "pro", salonName: SALON_NAME }).success).toBe(true);
  });

  it(`registerSubscriptionSchema.safeParse({ planSlug: "${NOT_ON_SALE}" }).success === false`, () => {
    expect(registerSubscriptionSchema.safeParse({ planSlug: NOT_ON_SALE, salonName: SALON_NAME }).success).toBe(false);
  });

  it.each(["Pro", " pro", "PRO"])(
    "registerSubscriptionSchema.safeParse({ planSlug: %j }).success === false (dokładne porównanie)",
    (slug) => {
      expect(registerSubscriptionSchema.safeParse({ planSlug: slug, salonName: SALON_NAME }).success).toBe(false);
    },
  );

  it.each(PLANS_ON_SALE)(
    "registerSubscriptionSchema.safeParse({ planSlug: %j }).success === true",
    (slug) => {
      expect(registerSubscriptionSchema.safeParse({ planSlug: slug, salonName: SALON_NAME }).success).toBe(true);
    },
  );

  it(`registerSubscriptionSchema: komunikat błędu dla planSlug "${NOT_ON_SALE}" (error.issues[0].message) zawiera każdy element PLANS_ON_SALE i nie zawiera "${NOT_ON_SALE}"`, () => {
    const result = registerSubscriptionSchema.safeParse({ planSlug: NOT_ON_SALE, salonName: SALON_NAME });

    expect(result.success).toBe(false);
    const message = result.error!.issues[0]!.message;
    for (const slug of PLANS_ON_SALE) {
      expect(message).toContain(slug);
    }
    expect(message).not.toContain(NOT_ON_SALE);
  });

  it('registerSubscriptionSchema.safeParse({ planSlug: "" }).success === false', () => {
    expect(registerSubscriptionSchema.safeParse({ planSlug: "", salonName: SALON_NAME }).success).toBe(false);
  });

  it.each(PLANS_ON_SALE)(
    "registerSubscriptionSchema: email opcjonalny — { planSlug: %j } bez email i z email: success === true",
    (slug) => {
      expect(registerSubscriptionSchema.safeParse({ planSlug: slug, salonName: SALON_NAME }).success).toBe(true);
      expect(registerSubscriptionSchema.safeParse({ planSlug: slug, salonName: SALON_NAME, email: "a@example.com" }).success).toBe(true);
    },
  );

  it.each(PLANS_ON_SALE)(
    "registerSubscriptionSchema: { planSlug: %j } bez salonName → success === false (nazwa wymagana)",
    (slug) => {
      expect(registerSubscriptionSchema.safeParse({ planSlug: slug }).success).toBe(false);
    },
  );
});
