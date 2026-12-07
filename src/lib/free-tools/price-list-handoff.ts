/**
 * Przeniesienie usług z generatora cennika do kreatora salonu (ekran
 * „Co oferujesz?”). Generator działa bez konta, a rejestracja przechodzi
 * przez potwierdzenie e-maila, często w nowej karcie — dlatego zapis
 * w `localStorage` tej przeglądarki (`sessionStorage` znika z kartą, a 40
 * usług nie zmieści się rozsądnie w adresie).
 *
 * Zasady zapisu:
 * - tylko po kliknięciu „Zrób z tego stronę rezerwacji” (bez kliknięcia
 *   generator nadal niczego nie zapisuje);
 * - same usługi (nazwa, cena, czas) — bez nazwy salonu i bez źródła
 *   rejestracji (`ref` jedzie tylko w adresie, `registration-params.ts`);
 * - ważny 24 h, kasowany po imporcie albo odrzuceniu w kreatorze; zapis
 *   przeterminowany, w innej wersji albo uszkodzony jest kasowany przy
 *   odczycie.
 *
 * Mapowanie na wiersze kreatora jest czyste (bez przeglądarki): czas
 * z generatora (5–600 min, dowolny) → siatka kreatora (15–300 co 15),
 * cena (liczba) → tekst, który kreator normalizuje przy zapisie.
 */
import { z } from "zod";
import { PRICE_LIST_LIMITS, type PriceList } from "@/lib/free-tools/price-list";
import {
  DEFAULT_SERVICE_DURATION,
  DURATION_STEP_MINUTES,
  MAX_DURATION_MINUTES,
  type ImportDurationChange,
  type ImportedService,
} from "@/lib/onboarding/wizard-services";

/** Klucz w `localStorage`. */
export const PRICE_LIST_HANDOFF_KEY = "mh_price_list_import";

/** Wersja schematu zapisu; inna wersja = zapis odrzucony i skasowany. */
export const PRICE_LIST_HANDOFF_VERSION = 1;

/** Ważność zapisu: 24 h od kliknięcia w generatorze. */
export const PRICE_LIST_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;

/** Usługa w zapisie — dokładnie to, co pokazał podgląd generatora. */
export interface HandoffService {
  name: string;
  price: number;
  /** Minuty; `null` — w cenniku bez czasu. */
  duration: number | null;
}

const handoffServiceSchema = z.object({
  name: z.string().trim().min(1).max(PRICE_LIST_LIMITS.serviceNameMax),
  price: z.number().finite().min(PRICE_LIST_LIMITS.price.min).max(PRICE_LIST_LIMITS.price.max),
  duration: z.number().int().min(PRICE_LIST_LIMITS.duration.min).max(PRICE_LIST_LIMITS.duration.max).nullable(),
});

const handoffSchema = z.object({
  v: z.literal(PRICE_LIST_HANDOFF_VERSION),
  savedAt: z.number().int().nonnegative(),
  services: z.array(handoffServiceSchema).min(1).max(PRICE_LIST_LIMITS.maxServices),
});

/** Część `Storage`, której używamy — w testach wystarczy prosty obiekt. */
export type HandoffStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** `localStorage` albo `null` (serwer, tryb bez zapisu, zablokowane przez przeglądarkę). */
export function browserHandoffStorage(): HandoffStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Safari z zablokowanymi danymi witryn rzuca już przy odczycie `localStorage`.
    return null;
  }
}

/**
 * Zapis usług z cennika. `false`, gdy przeglądarka nie pozwala zapisać
 * (brak miejsca, tryb prywatny) — generator mówi wtedy, że przeniesienie
 * się nie uda, zamiast prowadzić do pustego kreatora.
 */
export function savePriceListHandoff(
  priceList: Pick<PriceList, "services">,
  storage: HandoffStorage | null = browserHandoffStorage(),
  now: number = Date.now()
): boolean {
  if (!storage) return false;
  const record = {
    v: PRICE_LIST_HANDOFF_VERSION,
    savedAt: now,
    services: priceList.services.map(({ name, price, duration }) => ({ name, price, duration })),
  };
  if (!handoffSchema.safeParse(record).success) return false;
  try {
    storage.setItem(PRICE_LIST_HANDOFF_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** Kasuje zapis (po imporcie, po odrzuceniu, po zapisie nieważnym). */
export function clearPriceListHandoff(storage: HandoffStorage | null = browserHandoffStorage()): void {
  try {
    storage?.removeItem(PRICE_LIST_HANDOFF_KEY);
  } catch {
    // Nic do zrobienia: zapis i tak wygaśnie po 24 h przy następnym odczycie.
  }
}

/**
 * Usługi z zapisu albo `null`. Zapis przeterminowany (starszy niż 24 h,
 * także z datą z przyszłości), w innej wersji, uszkodzony albo
 * niezgodny ze schematem jest kasowany — dane z przeglądarki traktujemy
 * jak niezaufane.
 */
export function readPriceListHandoff(
  storage: HandoffStorage | null = browserHandoffStorage(),
  now: number = Date.now()
): HandoffService[] | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(PRICE_LIST_HANDOFF_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearPriceListHandoff(storage);
    return null;
  }
  const result = handoffSchema.safeParse(parsed);
  const age = result.success ? now - result.data.savedAt : Number.NaN;
  if (!result.success || !(age >= 0 && age <= PRICE_LIST_HANDOFF_TTL_MS)) {
    clearPriceListHandoff(storage);
    return null;
  }
  return result.data.services.map(({ name, price, duration }) => ({ name: name.trim(), price, duration }));
}

export interface WizardDuration {
  /** Minuty z listy kreatora (15–300 co 15). */
  duration: number;
  /** Brak — czas przeszedł bez zmian. */
  change?: ImportDurationChange;
}

/**
 * Czas z generatora → czas z listy kreatora. Zaokrąglenie w górę (wizyta
 * nie może się skrócić w kalendarzu), potem obcięcie do najdłuższej
 * pozycji listy.
 */
export function toWizardDuration(minutes: number | null): WizardDuration {
  if (minutes === null) return { duration: DEFAULT_SERVICE_DURATION, change: "missing" };
  const rounded = Math.max(DURATION_STEP_MINUTES, Math.ceil(minutes / DURATION_STEP_MINUTES) * DURATION_STEP_MINUTES);
  if (rounded > MAX_DURATION_MINUTES) return { duration: MAX_DURATION_MINUTES, change: "capped" };
  return rounded === minutes ? { duration: rounded } : { duration: rounded, change: "rounded" };
}

/**
 * Cena z generatora (liczba) → tekst pola ceny w kreatorze: „120”,
 * „99,50”. Grosze z `toFixed(2)`, żeby 0,1 + 0,2 nie dało ogona cyfr.
 */
export function toWizardPrice(price: number): string {
  const [whole = "0", fraction = "00"] = price.toFixed(2).split(".");
  return fraction === "00" ? whole : `${whole},${fraction}`;
}

/** Usługi z zapisu → usługi w jednostkach kreatora (`rowsFromImport`). */
export function toImportedServices(services: readonly HandoffService[]): ImportedService[] {
  return services.map(({ name, price, duration }) => {
    const mapped = toWizardDuration(duration);
    return {
      name,
      price: toWizardPrice(price),
      duration: mapped.duration,
      ...(mapped.change ? { importNote: { change: mapped.change, from: duration } } : {}),
    };
  });
}
