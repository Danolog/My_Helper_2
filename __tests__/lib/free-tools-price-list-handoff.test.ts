/**
 * Przeniesienie usług z generatora cennika do kreatora
 * (`price-list-handoff.ts`): zapis i odczyt w przeglądarce (TTL 24 h,
 * wersja schematu, uszkodzony zapis, limit 40 usług) i czyste mapowanie
 * czasu i ceny na wiersze kreatora.
 */
import { describe, expect, it, vi } from "vitest";
import { PRICE_LIST_LIMITS } from "@/lib/free-tools/price-list";
import {
  PRICE_LIST_HANDOFF_KEY,
  PRICE_LIST_HANDOFF_TTL_MS,
  PRICE_LIST_HANDOFF_VERSION,
  clearPriceListHandoff,
  readPriceListHandoff,
  savePriceListHandoff,
  toImportedServices,
  toWizardDuration,
  toWizardPrice,
  type HandoffStorage,
} from "@/lib/free-tools/price-list-handoff";
import {
  DEFAULT_SERVICE_DURATION,
  DURATION_OPTIONS,
  emptyServiceRow,
  parseWizardPrice,
  rowsFromImport,
  withRowEdit,
} from "@/lib/onboarding/wizard-services";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

/** Pamięć w stylu `localStorage` (tylko trzy metody, których moduł używa). */
function memoryStorage(initial: Record<string, string> = {}): HandoffStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

function record(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: PRICE_LIST_HANDOFF_VERSION,
    savedAt: NOW,
    services: [{ name: "Strzyżenie", price: 120, duration: 60 }],
    ...patch,
  });
}

const services = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `Usługa ${i + 1}`, price: 50 + i, duration: 30 }));

describe("zapis i odczyt", () => {
  it("zapisuje same usługi pod stałym kluczem i odczytuje je z powrotem", () => {
    const storage = memoryStorage();
    expect(
      savePriceListHandoff(
        { services: [{ name: "Manicure", price: 99.5, duration: 50 }, { name: "Henna", price: 30, duration: null }] },
        storage,
        NOW
      )
    ).toBe(true);
    const saved = JSON.parse(storage.data.get(PRICE_LIST_HANDOFF_KEY) ?? "null") as Record<string, unknown>;
    // Bez nazwy salonu i bez źródła rejestracji (`ref` jedzie tylko w adresie).
    expect(Object.keys(saved).sort()).toEqual(["savedAt", "services", "v"]);
    expect(JSON.stringify(saved)).not.toContain("ref");
    expect(readPriceListHandoff(storage, NOW + 1000)).toEqual([
      { name: "Manicure", price: 99.5, duration: 50 },
      { name: "Henna", price: 30, duration: null },
    ]);
  });

  it("40 usług (limit generatora) przechodzi w całości", () => {
    const storage = memoryStorage();
    expect(savePriceListHandoff({ services: services(PRICE_LIST_LIMITS.maxServices) }, storage, NOW)).toBe(true);
    expect(readPriceListHandoff(storage, NOW)).toHaveLength(40);
  });

  it("41 usług: zapis odrzucony, odczyt zapisu z 41 usługami kasuje go", () => {
    const storage = memoryStorage();
    expect(savePriceListHandoff({ services: services(41) }, storage, NOW)).toBe(false);
    expect(storage.data.size).toBe(0);
    storage.data.set(PRICE_LIST_HANDOFF_KEY, record({ services: services(41) }));
    expect(readPriceListHandoff(storage, NOW)).toBeNull();
    expect(storage.data.has(PRICE_LIST_HANDOFF_KEY)).toBe(false);
  });

  it("brak zapisu: null, bez zmian w pamięci", () => {
    const storage = memoryStorage({ inny: "x" });
    expect(readPriceListHandoff(storage, NOW)).toBeNull();
    expect(storage.data.get("inny")).toBe("x");
  });

  it("przeglądarka bez pamięci (null): zapis false, odczyt null", () => {
    expect(savePriceListHandoff({ services: services(1) }, null, NOW)).toBe(false);
    expect(readPriceListHandoff(null, NOW)).toBeNull();
    expect(() => clearPriceListHandoff(null)).not.toThrow();
  });

  it("brak miejsca albo tryb prywatny (setItem rzuca): false", () => {
    const storage = memoryStorage();
    storage.setItem = vi.fn(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(savePriceListHandoff({ services: services(2) }, storage, NOW)).toBe(false);
  });

  it("getItem rzuca: null bez wyjątku", () => {
    const storage = memoryStorage();
    storage.getItem = () => {
      throw new Error("SecurityError");
    };
    expect(readPriceListHandoff(storage, NOW)).toBeNull();
  });

  it("clearPriceListHandoff usuwa tylko swój klucz", () => {
    const storage = memoryStorage({ [PRICE_LIST_HANDOFF_KEY]: record(), inny: "x" });
    clearPriceListHandoff(storage);
    expect([...storage.data.keys()]).toEqual(["inny"]);
  });
});

describe("TTL 24 h", () => {
  it("dokładnie 24 h po zapisie: jeszcze ważny", () => {
    const storage = memoryStorage({ [PRICE_LIST_HANDOFF_KEY]: record() });
    expect(readPriceListHandoff(storage, NOW + PRICE_LIST_HANDOFF_TTL_MS)).toHaveLength(1);
  });

  it("24 h i 1 ms: null i zapis skasowany", () => {
    const storage = memoryStorage({ [PRICE_LIST_HANDOFF_KEY]: record() });
    expect(readPriceListHandoff(storage, NOW + PRICE_LIST_HANDOFF_TTL_MS + 1)).toBeNull();
    expect(storage.data.has(PRICE_LIST_HANDOFF_KEY)).toBe(false);
  });

  it("data zapisu z przyszłości (przestawiony zegar): odrzucony i skasowany", () => {
    const storage = memoryStorage({ [PRICE_LIST_HANDOFF_KEY]: record({ savedAt: NOW + 60_000 }) });
    expect(readPriceListHandoff(storage, NOW)).toBeNull();
    expect(storage.data.has(PRICE_LIST_HANDOFF_KEY)).toBe(false);
  });
});

describe("zapis nieważny jest kasowany", () => {
  it.each([
    ["inna wersja", record({ v: PRICE_LIST_HANDOFF_VERSION + 1 })],
    ["bez wersji", JSON.stringify({ savedAt: NOW, services: [{ name: "A", price: 1, duration: null }] })],
    ["uszkodzony JSON", "{\"v\":1,"],
    ["nie obiekt", "\"tekst\""],
    ["pusta lista usług", record({ services: [] })],
    ["ujemna cena", record({ services: [{ name: "A", price: -1, duration: 30 }] })],
    ["cena ponad limit", record({ services: [{ name: "A", price: 100_001, duration: 30 }] })],
    ["czas niecałkowity", record({ services: [{ name: "A", price: 1, duration: 30.5 }] })],
    ["czas ponad 600", record({ services: [{ name: "A", price: 1, duration: 601 }] })],
    ["pusta nazwa", record({ services: [{ name: "   ", price: 1, duration: 30 }] })],
    ["nazwa za długa", record({ services: [{ name: "x".repeat(81), price: 1, duration: 30 }] })],
    ["cena tekstem", record({ services: [{ name: "A", price: "120", duration: 30 }] })],
  ])("%s", (_label, raw) => {
    const storage = memoryStorage({ [PRICE_LIST_HANDOFF_KEY]: raw });
    expect(readPriceListHandoff(storage, NOW)).toBeNull();
    expect(storage.data.has(PRICE_LIST_HANDOFF_KEY)).toBe(false);
  });
});

describe("mapowanie czasu: w górę do 15 min, najwyżej 300", () => {
  it.each([
    [5, 15, "rounded"],
    [14, 15, "rounded"],
    [15, 15, undefined],
    [16, 30, "rounded"],
    [50, 60, "rounded"],
    [60, 60, undefined],
    [285, 285, undefined],
    [299, 300, "rounded"],
    [300, 300, undefined],
    [301, 300, "capped"],
    [600, 300, "capped"],
  ] as const)("%s min → %s min (%s)", (from, to, change) => {
    expect(toWizardDuration(from)).toEqual(change ? { duration: to, change } : { duration: to });
    expect(DURATION_OPTIONS).toContain(to);
  });

  it("bez czasu w cenniku → czas domyślny kreatora, oznaczony", () => {
    expect(toWizardDuration(null)).toEqual({ duration: DEFAULT_SERVICE_DURATION, change: "missing" });
  });
});

describe("mapowanie ceny", () => {
  it.each([
    [120, "120"],
    [99.5, "99,50"],
    [0.29, "0,29"],
    [0, "0"],
    [100_000, "100000"],
    [0.1 + 0.2, "0,30"],
  ])("%s → „%s” i z powrotem przez parseWizardPrice", (price, text) => {
    expect(toWizardPrice(price)).toBe(text);
    const parsed = parseWizardPrice(text);
    expect(parsed).toEqual({ ok: true, value: Math.round(price * 100) / 100 });
  });
});

describe("wiersze kreatora z cennika", () => {
  it("toImportedServices: informacja tylko przy zmienionym czasie", () => {
    expect(
      toImportedServices([
        { name: "A", price: 120, duration: 60 },
        { name: "B", price: 99.5, duration: 50 },
        { name: "C", price: 10, duration: null },
        { name: "D", price: 10, duration: 480 },
      ])
    ).toEqual([
      { name: "A", price: "120", duration: 60 },
      { name: "B", price: "99,50", duration: 60, importNote: { change: "rounded", from: 50 } },
      { name: "C", price: "10", duration: 60, importNote: { change: "missing", from: null } },
      { name: "D", price: "10", duration: 300, importNote: { change: "capped", from: 480 } },
    ]);
  });

  it("rowsFromImport: zaznaczone do zatwierdzenia, nazwy salonu jako zapisane", () => {
    const rows = rowsFromImport(
      [
        { name: "Manicure", price: "80", duration: 45 },
        { name: "Henna", price: "30", duration: 15, importNote: { change: "rounded", from: 10 } },
      ],
      new Set(["henna"])
    );
    expect(rows).toEqual([
      { key: "import-0", name: "Manicure", duration: 45, price: "80", selected: true, zeroConfirmed: false, saved: false, own: true },
      {
        key: "import-1",
        name: "Henna",
        duration: 15,
        price: "30",
        selected: false,
        zeroConfirmed: false,
        saved: true,
        own: true,
        importNote: { change: "rounded", from: 10 },
      },
    ]);
  });

  it("rowsFromImport: najwyżej 40 wierszy", () => {
    const many = Array.from({ length: 45 }, (_, i) => ({ name: `U${i}`, price: "1", duration: 30 }));
    expect(rowsFromImport(many)).toHaveLength(40);
  });

  it("zmiana czasu przez salon zdejmuje informację; zmiana ceny jej nie rusza", () => {
    const [row] = rowsFromImport([{ name: "A", price: "1", duration: 60, importNote: { change: "missing", from: null } }]);
    expect(withRowEdit(row!, { price: "2" }, true).importNote).toEqual({ change: "missing", from: null });
    expect(withRowEdit(row!, { duration: 45 }, true)).not.toHaveProperty("importNote");
    expect(emptyServiceRow("x")).not.toHaveProperty("importNote");
  });
});
