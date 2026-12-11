/**
 * Rabat pilotażowy (kupon 50% na pierwsze 6 opłat) — czyste reguły:
 * - prawo do rabatu (`pilotDiscountFor`): salon miał pilotaż, to jego pierwszy
 *   opłacony zakup planu, a zakup jest najpóźniej 30. dnia po faktycznym końcu
 *   pilotażu (dni w strefie salonu); liczone z surowego `pilotEndsAt` wierszy,
 *   nie z `SalonAccess.pilot` (po końcu pilotażu ten jest zawsze false);
 * - zgodność kuponu Stripe z warunkami (`pilotCouponMismatches`);
 * - kwoty po rabacie (jeden helper dla panelu, zaokrąglenie jak w tekstach
 *   prawnych: netto po rabacie, potem brutto z połówką grosza w górę).
 */
import { describe, expect, it } from "vitest";
import {
  PILOT_DISCOUNT_PAYMENTS,
  PILOT_DISCOUNT_PERCENT,
  pilotDiscountGrossGrosze,
  pilotDiscountNetGrosze,
  pilotOfferPricesText,
  pilotDiscountDeadlineText,
  pilotPriceHeadline,
  pilotTrialNoticeText,
} from "@/lib/plan-price";
import { salonDayEnd } from "@/lib/salon-clock";
import { PILOT_COUPON_ID, pilotCouponMismatches } from "@/lib/stripe-pilot-coupon";
import {
  PILOT_DISCOUNT_GRACE_DAYS,
  pilotDiscountFor,
  resolveSalonAccess,
  type PilotDiscountRow,
} from "@/lib/subscription-predicates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Koniec pilotażu jak z trasy administratora: ostatnia milisekunda dnia w Warszawie.
const PILOT_END = salonDayEnd("2027-02-10");
const SET_AT = new Date("2026-12-10T09:00:00.000Z");

function pilotRow(overrides: Partial<PilotDiscountRow> = {}): PilotDiscountRow {
  return { status: "trialing", stripeSubscriptionId: null, pilotSetAt: SET_AT, pilotEndsAt: PILOT_END, ...overrides };
}

describe("pilotDiscountFor — prawo do rabatu", () => {
  it("stałe: 30 dni okna po pilotażu", () => {
    expect(PILOT_DISCOUNT_GRACE_DAYS).toBe(30);
  });

  it("pilotaż trwa, brak opłaconego zakupu → rabat; okno do końca 30. dnia po końcu pilotażu", () => {
    const now = new Date(PILOT_END.getTime() - 5 * DAY);
    expect(pilotDiscountFor([pilotRow()], now)).toEqual({
      eligible: true,
      pilotEndsAt: PILOT_END,
      until: salonDayEnd("2027-03-12"),
    });
  });

  it("30. dzień po końcu pilotażu (okres próbny wygasł, access.pilot = false) → rabat", () => {
    const now = new Date(salonDayEnd("2027-03-12").getTime() - HOUR);
    // Warunek wstępny: dostęp już tylko do odczytu, pole pilot fałszywe (recenzja #875, Ś2).
    expect(
      resolveSalonAccess(
        [{ status: "trialing", planSlug: "basic", trialEndsAt: PILOT_END, currentPeriodStart: null, currentPeriodEnd: null, createdAt: SET_AT, pilotEndsAt: PILOT_END }],
        now,
      ),
    ).toMatchObject({ mode: "read_only", pilot: false });
    expect(pilotDiscountFor([pilotRow()], now).eligible).toBe(true);
  });

  it("ostatnia milisekunda 30. dnia → rabat; pierwsza milisekunda 31. dnia → brak", () => {
    const lastMs = salonDayEnd("2027-03-12");
    expect(pilotDiscountFor([pilotRow()], lastMs).eligible).toBe(true);
    expect(pilotDiscountFor([pilotRow()], new Date(lastMs.getTime() + 1)).eligible).toBe(false);
  });

  it("31. dzień po końcu pilotażu → brak rabatu, data końca pilotażu zostaje w wyniku", () => {
    const now = new Date(salonDayEnd("2027-03-13").getTime() - HOUR);
    expect(pilotDiscountFor([pilotRow()], now)).toEqual({
      eligible: false,
      pilotEndsAt: PILOT_END,
      until: salonDayEnd("2027-03-12"),
    });
  });

  it("pilotaż wyłączony wcześniej: okno od faktycznego końca (chwili wyłączenia), nie od planowanego", () => {
    // Wyłączenie 15.01 o 13:00 czasu polskiego: pilot_ends_at = chwila wyłączenia.
    const disabledAt = new Date("2027-01-15T12:00:00.000Z");
    const row = pilotRow({ pilotEndsAt: disabledAt });
    expect(pilotDiscountFor([row], new Date("2027-02-14T20:00:00.000Z"))).toEqual({
      eligible: true,
      pilotEndsAt: disabledAt,
      until: salonDayEnd("2027-02-14"),
    });
    // Planowany koniec (10.02) dałby rabat jeszcze 20.02 — faktyczny już nie.
    expect(pilotDiscountFor([row], new Date("2027-02-20T10:00:00.000Z")).eligible).toBe(false);
  });

  it("salon bez pilotażu → brak rabatu", () => {
    const now = new Date("2027-01-01T10:00:00.000Z");
    expect(pilotDiscountFor([pilotRow({ pilotSetAt: null, pilotEndsAt: null })], now)).toEqual({
      eligible: false,
      pilotEndsAt: null,
      until: null,
    });
    expect(pilotDiscountFor([], now)).toEqual({ eligible: false, pilotEndsAt: null, until: null });
  });

  it("ślad włączenia bez daty końca (stan niemożliwy przy CHECK-u) → brak rabatu (fail-closed)", () => {
    expect(pilotDiscountFor([pilotRow({ pilotEndsAt: null })], SET_AT).eligible).toBe(false);
  });

  it("data końca bez śladu włączenia → brak rabatu (fail-closed)", () => {
    expect(pilotDiscountFor([pilotRow({ pilotSetAt: null })], SET_AT).eligible).toBe(false);
  });

  it("drugi zakup: wcześniejszy wiersz salonu z prawdziwą subskrypcją Stripe → brak rabatu", () => {
    const now = new Date(PILOT_END.getTime() - 5 * DAY);
    const rows = [pilotRow(), { status: "canceled", stripeSubscriptionId: "sub_1Paid", pilotSetAt: null, pilotEndsAt: null }];
    expect(pilotDiscountFor(rows, now).eligible).toBe(false);
  });

  it("zakup zaktualizował wiersz pilotażu (active → canceled po zwrocie, oznaczenie zostaje) → brak rabatu", () => {
    const now = new Date(PILOT_END.getTime() + 3 * DAY);
    const row = pilotRow({ status: "canceled", stripeSubscriptionId: "sub_1Refunded" });
    expect(pilotDiscountFor([row], now).eligible).toBe(false);
  });

  it("dawna symulacja (sim_*) nie jest opłaconym zakupem → rabat zostaje", () => {
    const now = new Date(PILOT_END.getTime() - DAY);
    const rows = [pilotRow(), { status: "canceled", stripeSubscriptionId: "sim_sub_1", pilotSetAt: null, pilotEndsAt: null }];
    expect(pilotDiscountFor(rows, now).eligible).toBe(true);
  });

  it("ślad pilotażu na starszym wierszu (anulowany trial bez Stripe) liczy się jak na bieżącym", () => {
    const now = new Date(PILOT_END.getTime() + DAY);
    const rows = [
      { status: "trialing", stripeSubscriptionId: null, pilotSetAt: null, pilotEndsAt: null },
      pilotRow({ status: "canceled" }),
    ];
    expect(pilotDiscountFor(rows, now)).toMatchObject({ eligible: true, pilotEndsAt: PILOT_END });
  });

  it("brak pól pilotażu w wierszu (undefined ze starszego odczytu) → brak rabatu", () => {
    const row = { status: "trialing", stripeSubscriptionId: null } as unknown as PilotDiscountRow;
    expect(pilotDiscountFor([row], SET_AT).eligible).toBe(false);
  });
});

describe("pilotCouponMismatches — kupon Stripe zgodny z warunkami pilotażu", () => {
  const VALID = {
    id: PILOT_COUPON_ID,
    valid: true,
    percent_off: 50,
    amount_off: null,
    duration: "repeating" as const,
    duration_in_months: 6,
    applies_to: undefined,
  };

  it("id kuponu w kodzie", () => {
    expect(PILOT_COUPON_ID).toBe("pilot-50-6m");
    expect(PILOT_DISCOUNT_PERCENT).toBe(50);
    expect(PILOT_DISCOUNT_PAYMENTS).toBe(6);
  });

  it("kupon zgodny → pusta lista", () => {
    expect(pilotCouponMismatches(VALID)).toEqual([]);
    expect(pilotCouponMismatches({ ...VALID, applies_to: { products: [] } })).toEqual([]);
  });

  it.each([
    ["nieważny (wykorzystany, po terminie)", { valid: false }, ["invalid"]],
    ["inny procent", { percent_off: 40 }, ["percent"]],
    ["kwotowy", { percent_off: null, amount_off: 2450 }, ["percent", "amount"]],
    ["na zawsze", { duration: "forever" as const, duration_in_months: null }, ["duration"]],
    ["raz", { duration: "once" as const, duration_in_months: null }, ["duration"]],
    ["3 miesiące", { duration_in_months: 3 }, ["duration"]],
    ["zawężony do produktów", { applies_to: { products: ["prod_1"] } }, ["applies_to"]],
  ])("%s → %j", (_name, overrides, reasons) => {
    expect(pilotCouponMismatches({ ...VALID, ...overrides })).toEqual(reasons);
  });
});

describe("kwoty po rabacie pilotażowym (jeden helper; teksty Ryana §3)", () => {
  it("Basic 49 netto → 24,50 netto → 30,14 brutto; Pro 79 → 39,50 → 48,59", () => {
    expect(pilotDiscountNetGrosze("49.00")).toBe(2450);
    expect(pilotDiscountGrossGrosze("49.00")).toBe(3014);
    expect(pilotDiscountNetGrosze(79)).toBe(3950);
    expect(pilotDiscountGrossGrosze(79)).toBe(4859);
  });

  it("połówka grosza netto zaokrąglana w górę (cena nieparzysta w groszach)", () => {
    expect(pilotDiscountNetGrosze("0.03")).toBe(2);
    expect(pilotDiscountNetGrosze("0.02")).toBe(1);
  });

  it("nieprawidłowa cena rzuca wyjątek jak netGrosze", () => {
    expect(() => pilotDiscountGrossGrosze("abc")).toThrow();
  });

  it("okno zakupu (§3.2) — dosłownie", () => {
    expect(pilotPriceHeadline("49.00")).toBe(
      "30,14 zł/miesiąc brutto (24,50 zł netto + 23% VAT) przez pierwsze 6 miesięcznych opłat, z rabatem pilotażowym 50%. Od 7. opłaty: 60,27 zł/miesiąc brutto (49 zł netto + 23% VAT).",
    );
    expect(pilotPriceHeadline("79.00")).toBe(
      "48,59 zł/miesiąc brutto (39,50 zł netto + 23% VAT) przez pierwsze 6 miesięcznych opłat, z rabatem pilotażowym 50%. Od 7. opłaty: 97,17 zł/miesiąc brutto (79 zł netto + 23% VAT).",
    );
  });

  it("karta planu w czasie pilotażu (§3.1) — dosłownie", () => {
    expect(pilotOfferPricesText()).toBe(
      "Pierwsze 6 miesięcznych opłat jest o 50% niższe: Basic 24,50 zł*, Pro 39,50 zł* miesięcznie, potem 49 zł* albo 79 zł*.",
    );
    expect(pilotTrialNoticeText("10 lutego 2027", true)).toBe(
      "Pilotaż: do 10 lutego 2027 masz bezpłatnie plan Pro z pełnym AI. Potem wybierasz plan Basic albo Pro. Pierwsze 6 miesięcznych opłat jest o 50% niższe: Basic 24,50 zł*, Pro 39,50 zł* miesięcznie, potem 49 zł* albo 79 zł*. Jeśli do 10 lutego 2027 nie kupisz planu, panel przejdzie w tryb tylko do odczytu, a dane zostaną.",
    );
  });
});

describe("teksty pilotażu zależne od stanu", () => {
  it("bez pełnego AI zdanie karty nie obiecuje AI", () => {
    expect(pilotTrialNoticeText("10 lutego 2027", false)).toBe(
      "Pilotaż: do 10 lutego 2027 masz bezpłatnie plan Pro. Potem wybierasz plan Basic albo Pro. Pierwsze 6 miesięcznych opłat jest o 50% niższe: Basic 24,50 zł*, Pro 39,50 zł* miesięcznie, potem 49 zł* albo 79 zł*. Jeśli do 10 lutego 2027 nie kupisz planu, panel przejdzie w tryb tylko do odczytu, a dane zostaną.",
    );
  });

  it("termin rabatu w oknie zakupu", () => {
    expect(pilotDiscountDeadlineText("12 marca 2027")).toBe("Rabat 50% przysługuje przy zakupie planu do 12 marca 2027.");
  });
});

describe("pilotDiscountFor — okno przez zmianę czasu", () => {
  it("koniec pilotażu 01.03.2027 → okno do końca 31.03.2027 w Warszawie (po zmianie na czas letni 28.03)", () => {
    const end = salonDayEnd("2027-03-01");
    const result = pilotDiscountFor([pilotRow({ pilotEndsAt: end })], end);
    // 31.03 w Warszawie to CEST (UTC+2): ostatnia milisekunda = 21:59:59.999 UTC.
    expect(result.until).toEqual(new Date("2027-03-31T21:59:59.999Z"));
    expect(pilotDiscountFor([pilotRow({ pilotEndsAt: end })], new Date("2027-03-31T21:59:59.999Z")).eligible).toBe(true);
    expect(pilotDiscountFor([pilotRow({ pilotEndsAt: end })], new Date("2027-03-31T22:00:00.000Z")).eligible).toBe(false);
  });
});
