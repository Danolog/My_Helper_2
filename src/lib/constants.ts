/**
 * Shared business constants.
 *
 * All values that appear in multiple places across the codebase
 * should be defined here to keep them in sync.
 */

// --------------- Pricing ---------------

/**
 * Plany: `priceMonthly` to cena netto w złotych (źródło rachunku),
 * `priceMonthlyGrossGrosze` to cena brutto z 23% VAT w groszach — tyle
 * pobiera Stripe i tyle pokazujemy jako główną kwotę (decyzja 08.12:
 * Basic 60,27 zł, Pro 97,17 zł). Brutto wpisane obok netto, żeby kwota
 * pobierana była widoczna w kodzie; test plan-price.test.ts pilnuje, że
 * równa się grossGrosze(priceMonthly). Interfejs liczy brutto z netto
 * jedną funkcją (src/lib/plan-price.ts).
 */
export const PLANS = {
  basic: {
    slug: "basic" as const,
    name: "Basic",
    priceMonthly: 49,
    priceMonthlyGrossGrosze: 6027,
  },
  pro: {
    slug: "pro" as const,
    name: "Pro",
    priceMonthly: 79,
    priceMonthlyGrossGrosze: 9717,
  },
} as const;

// --------------- Taxes & Fees ---------------

/** Standard Polish VAT rate for services (%) */
export const DEFAULT_VAT_RATE = 23;

/** Default employee commission rate (%) */
export const DEFAULT_COMMISSION_RATE = 50;

/** Default deposit percentage for services (%) */
export const DEFAULT_DEPOSIT_PERCENTAGE = 30;

// --------------- Trial ---------------

/** Free trial period in days */
export const TRIAL_DAYS = 14;

// --------------- Currency & Locale ---------------

export const DEFAULT_CURRENCY = "PLN";
export const DEFAULT_LOCALE = "pl-PL";
