/**
 * Cena planu: netGrosze, grossGrosze, planPriceText i planGrossText przyjmują
 * cenę netto planu w złotych — napis (np. "49.00") albo liczbę (np. 49);
 * vatSplitFromGross i formatZl przyjmują kwotę w groszach. Rachunek idzie na groszach jako
 * liczbach całkowitych: kwota netto powstaje z części całkowitej
 * i ułamkowej napisu. Brutto i netto z podziału brutto to Math.floor
 * z ilorazu, w którego liczniku dodana jest połowa dzielnika (w podziale
 * brutto licznik i dzielnik są podwojone), więc połówka grosza jest
 * zaokrąglana w górę.
 */
import { DEFAULT_VAT_RATE, PLANS } from "@/lib/constants";

const NET_PRICE_PATTERN = /^\d+(\.\d{1,2})?$/;

function assertGrosze(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name}: oczekiwano nieujemnej liczby całkowitej groszy, otrzymano ${value}`);
  }
}

function assertRate(rate: number): void {
  if (!Number.isInteger(rate) || rate < 0 || rate > 100) {
    throw new Error(`Stawka VAT musi być liczbą całkowitą od 0 do 100, otrzymano ${rate}`);
  }
}

/** Cena netto w złotych → grosze, np. "49.00" → 4900, 49 → 4900, "49.5" → 4950. */
export function netGrosze(price: string | number): number {
  const text = String(price).trim();
  if (!NET_PRICE_PATTERN.test(text)) {
    throw new Error(`Nieprawidłowa cena netto: "${String(price)}"`);
  }
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (result > Number.MAX_SAFE_INTEGER) {
    throw new Error(`Cena netto poza zakresem: "${String(price)}"`);
  }
  return result;
}

/** Cena brutto w groszach, np. "49.00" przy 23% → 6027. */
export function grossGrosze(
  price: string | number,
  rate: number = DEFAULT_VAT_RATE
): number {
  assertRate(rate);
  return Math.floor((netGrosze(price) * (100 + rate) + 50) / 100);
}

/** Podział kwoty brutto w groszach na netto i VAT, np. 6027 przy 23% → { net: 4900, vat: 1127 }. */
export function vatSplitFromGross(
  grossGr: number,
  rate: number = DEFAULT_VAT_RATE
): { net: number; vat: number } {
  assertGrosze(grossGr, "Kwota brutto");
  assertRate(rate);
  const net = Math.floor(
    (grossGr * 200 + (100 + rate)) / (2 * (100 + rate))
  );
  return { net, vat: grossGr - net };
}

/** Grosze → tekst kwoty: 4900 → "49 zł", 6027 → "60,27 zł", 5 → "0,05 zł". */
export function formatZl(grosze: number): string {
  assertGrosze(grosze, "Kwota");
  const zl = Math.floor(grosze / 100);
  const gr = grosze % 100;
  if (gr === 0) {
    return `${zl} zł`;
  }
  return `${zl},${String(gr).padStart(2, "0")} zł`;
}

/** Tekst ceny netto, np. "49 zł netto + 23% VAT". */
export function planPriceText(
  price: string | number,
  rate: number = DEFAULT_VAT_RATE
): string {
  assertRate(rate);
  return `${formatZl(netGrosze(price))} netto + ${rate}% VAT`;
}

/**
 * Przypis w oknie zakupu z kwotami brutto (PlanPriceHeadline). Cennik i karty
 * planów pokazują ceny netto i mają przypis PRICE_NET_FOOTNOTE.
 */
export const PRICE_VAT_FOOTNOTE = `Ceny brutto, zawierają ${DEFAULT_VAT_RATE}% VAT.`;

/**
 * Przypis małym drukiem na dole cennika i karty planu: ceny z gwiazdką są
 * netto (decyzja 08.12). Każde miejsce z PlanNetPriceHeadline pokazuje ten
 * przypis (pilnuje marketing-truth.test.ts).
 */
export const PRICE_NET_FOOTNOTE = `* Ceny netto. Do ceny doliczamy ${DEFAULT_VAT_RATE}% VAT.`;

/**
 * Cena netto planu z gwiazdką odsyłającą do PRICE_NET_FOOTNOTE, np. "49 zł*"
 * dla "49.00". Woła ją tylko komponent PlanNetPriceHeadline, który stoi
 * zawsze obok przypisu (pilnuje marketing-truth.test.ts).
 */
export function planNetStarText(price: string | number): string {
  return `${formatZl(netGrosze(price))}*`;
}

/**
 * Cena miesięczna brutto bez dopisku, np. "60,27 zł/miesiąc" dla "49.00".
 * Woła ją tylko komponent PlanPriceHeadline
 * (src/components/subscription/plan-price-headline.tsx), który dokłada
 * „brutto (49 zł netto + 23% VAT)”. Gdzie indziej byłaby ceną bez rozbicia
 * na netto i VAT (pilnuje marketing-truth.test.ts).
 */
export function planPriceMonthly(price: string | number): string {
  return `${formatZl(grossGrosze(price))}/miesiąc`;
}

/** Dopisek przy cenie miesięcznej, np. "brutto (49 zł netto + 23% VAT)". */
export function planPriceBreakdown(price: string | number): string {
  return `brutto (${planPriceText(price)})`;
}

/**
 * Pełny tekst ceny planu, np. "60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)".
 * Taki sam tekst widać w PlanPriceHeadline.
 */
export function planPriceHeadline(price: string | number): string {
  return `${planPriceMonthly(price)} ${planPriceBreakdown(price)}`;
}

/**
 * Różnica cen netto dwóch planów w kształcie ceny planu, np. ("79.00", "49.00")
 * → "30.00". Liczona na groszach, więc bez błędów ułamków. Zwraca null, gdy
 * `higher` jest tańszy od `lower` — okno zmiany planu nie pokazuje wtedy
 * różnicy zamiast ujemnej kwoty. Nieprawidłowa cena rzuca wyjątek jak netGrosze.
 */
export function planPriceDifference(
  higher: string | number,
  lower: string | number
): string | null {
  const diff = netGrosze(higher) - netGrosze(lower);
  if (diff < 0) {
    return null;
  }
  return (diff / 100).toFixed(2);
}

/** Cena netto w tekście ciągłym, np. "49 zł netto". */
export function planNetText(price: string | number): string {
  return `${formatZl(netGrosze(price))} netto`;
}

/** Tekst ceny brutto, np. "60,27 zł brutto". */
export function planGrossText(
  price: string | number,
  rate: number = DEFAULT_VAT_RATE
): string {
  return `${formatZl(grossGrosze(price, rate))} brutto`;
}

/**
 * Cena brutto z rozbiciem w tekście ciągłym (opis strony, manifest),
 * np. "60,27 zł brutto (49 zł netto + 23% VAT)" — ten sam format co karta
 * odnowienia subskrypcji.
 */
export function planGrossWithNetText(price: string | number): string {
  return `${planGrossText(price)} (${planPriceText(price)})`;
}

/**
 * Cena netto planu do pokazania w interfejsie, w kształcie kolumny
 * `subscription_plans.price_monthly` (napis z dwoma miejscami po przecinku).
 * Dla planów z `PLANS` zawsze cena z kodu — `stored` jest ignorowane, bo
 * wiersz założony wcześniej przez `ensurePlansExist()` (`ON CONFLICT DO
 * NOTHING`) zachowuje cenę z chwili założenia. Plan o nieznanym slugu
 * zachowuje cenę z bazy. Ten sam wzorzec co `featuresFor()`.
 *
 * Tylko do wyświetlania: trasy płatności nadal czytają cenę z bazy.
 *
 * `Object.hasOwn`, nie `in`: operator `in` uznaje też nazwy odziedziczone
 * (`"constructor"`, `"toString"`) za znane plany.
 */
export function priceFor(slug: string, stored: string): string {
  if (Object.hasOwn(PLANS, slug)) {
    return PLANS[slug as keyof typeof PLANS].priceMonthly.toFixed(2);
  }
  return stored;
}
