/**
 * Ekran 3 kreatora 4.0 — czyste funkcje (`wizard-services.ts`) i gotowe
 * listy usług (`service-templates.ts`, spec 1.1 sekcja 5).
 */
import { describe, expect, it } from "vitest";
import { createServiceSchema } from "@/lib/api-validation";
import { PRESELECTED_TEMPLATE_COUNT, SERVICE_TEMPLATES, serviceTemplatesFor } from "@/lib/onboarding/service-templates";
import {
  DURATION_OPTIONS,
  MAX_SELECTED_SERVICES,
  canSelectMore,
  checkServiceRow,
  checkServiceRows,
  createServicePayload,
  emptyServiceRow,
  existingServiceNames,
  isExpandedRow,
  normalizeServiceName,
  parseWizardPrice,
  pendingCount,
  rowsFromTemplates,
  servicesToSend,
  withRowEdit,
  type WizardServiceRow,
} from "@/lib/onboarding/wizard-services";

/** Twarda spacja — separator tysięcy z klawiatur i kopiowania. */
const NBSP = String.fromCharCode(160);

function row(patch: Partial<WizardServiceRow> = {}): WizardServiceRow {
  return { ...emptyServiceRow("r1"), name: "Manicure", price: "100", ...patch };
}

describe("parseWizardPrice", () => {
  it.each([
    ["120,50", 120.5],
    [" 80 ", 80],
    ["1 200", 1200],
    [`1${NBSP}200,99`, 1200.99],
    ["0", 0],
    ["0,5", 0.5],
    ["99999999.99", 99_999_999.99],
  ])("%j → %s", (input, value) => {
    expect(parseWizardPrice(input)).toEqual({ ok: true, value });
  });

  it.each(["", "   "])("%j → pusta", (input) => {
    expect(parseWizardPrice(input)).toEqual({ ok: false, reason: "empty" });
  });

  it.each(["abc", "12a", "-5", "1,2,3", "1.234,50", "10,999", "100000000", "120 zł", ",5"])(
    "%j → błąd przy wierszu",
    (input) => {
      expect(parseWizardPrice(input)).toEqual({ ok: false, reason: "invalid" });
    }
  );
});

describe("normalizeServiceName i existingServiceNames", () => {
  it("bez wielkości liter i spacji na brzegach", () => {
    expect(normalizeServiceName("  Manicure HYBRYDOWY ")).toBe("manicure hybrydowy");
    expect(normalizeServiceName("ŻEL")).toBe("żel");
  });

  it("zbiór nazw z odpowiedzi GET /api/services, pozycje bez nazwy pominięte", () => {
    expect(existingServiceNames([{ name: " Pedicure " }, { name: 5 }, {}])).toEqual(new Set(["pedicure"]));
  });
});

describe("rowsFromTemplates", () => {
  it("pierwsze 4 zaznaczone, ceny puste, czasy z listy", () => {
    const rows = rowsFromTemplates(SERVICE_TEMPLATES.nails ?? []);
    expect(rows).toHaveLength(10);
    expect(rows.filter((r) => r.selected).map((r) => r.name)).toEqual([
      "Manicure hybrydowy",
      "Manicure klasyczny",
      "Uzupełnienie żelu",
      "Pedicure hybrydowy",
    ]);
    expect(rows.every((r) => r.price === "" && !r.saved)).toBe(true);
    expect(rows[4]).toMatchObject({ name: "Przedłużanie paznokci żelem", duration: 150, selected: false });
  });

  it("salon z usługami: pozycja, którą ma, oznaczona jako zapisana; nic nie jest wstępnie zaznaczone", () => {
    const rows = rowsFromTemplates(SERVICE_TEMPLATES.nails ?? [], new Set(["manicure klasyczny"]));
    expect(rows[1]).toMatchObject({ saved: true });
    expect(rows.filter((r) => r.selected)).toEqual([]);
    expect(pendingCount(rows)).toBe(0);
  });

  it("salon z usługami spoza listy: bez wstępnego zaznaczenia, żadna pozycja nie jest zapisana", () => {
    const rows = rowsFromTemplates(SERVICE_TEMPLATES.nails ?? [], new Set(["henna brwi"]));
    expect(rows.every((r) => !r.selected && !r.saved && !r.own)).toBe(true);
    expect(PRESELECTED_TEMPLATE_COUNT).toBe(4);
  });
});

describe("wiersz salonu (emptyServiceRow, withRowEdit, isExpandedRow)", () => {
  it("pusty wiersz: domyślnie zaznaczony; niezaznaczony nie liczy się do zapisu, ale jest rozwinięty", () => {
    expect(emptyServiceRow("a")).toMatchObject({ selected: true, own: true, name: "", price: "" });
    const blank = emptyServiceRow("b", false);
    expect(pendingCount([blank])).toBe(0);
    expect(checkServiceRow(blank)).toEqual({});
    expect(isExpandedRow(blank)).toBe(true);
  });

  it("pozycja listy niezaznaczona albo zapisana — zwinięta; wiersz salonu zapisany — zwinięty", () => {
    const [first] = rowsFromTemplates(SERVICE_TEMPLATES.nails ?? [], new Set(["inna"]));
    expect(first && isExpandedRow(first)).toBe(false);
    expect(isExpandedRow({ ...emptyServiceRow("c"), saved: true })).toBe(false);
  });

  it("pierwszy wpis w pustym niezaznaczonym wierszu zaznacza go (nazwa albo cena)", () => {
    expect(withRowEdit(emptyServiceRow("a", false), { name: "H" }, true).selected).toBe(true);
    expect(withRowEdit(emptyServiceRow("a", false), { price: "5" }, true).selected).toBe(true);
  });

  it("bez zaznaczenia: same spacje, limit osiągnięty, pozycja listy, wiersz odznaczony po wpisaniu", () => {
    expect(withRowEdit(emptyServiceRow("a", false), { name: "  " }, true).selected).toBe(false);
    expect(withRowEdit(emptyServiceRow("a", false), { name: "H" }, false).selected).toBe(false);
    const [template] = rowsFromTemplates(SERVICE_TEMPLATES.nails ?? [], new Set(["inna"]));
    expect(template && withRowEdit({ ...template, name: "" }, { name: "X" }, true).selected).toBe(false);
    const typedThenUnchecked = { ...emptyServiceRow("a", false), name: "Henna" };
    expect(withRowEdit(typedThenUnchecked, { price: "50" }, true).selected).toBe(false);
  });

  it("nowa cena kasuje potwierdzenie 0 zł; zmiana nazwy nie", () => {
    const confirmed = { ...row({ price: "0" }), zeroConfirmed: true };
    expect(withRowEdit(confirmed, { price: "0,00" }, true).zeroConfirmed).toBe(false);
    expect(withRowEdit(confirmed, { name: "Konsultacja" }, true).zeroConfirmed).toBe(true);
  });
});

describe("walidacja wiersza", () => {
  it("poprawny wiersz — bez błędów", () => {
    expect(checkServiceRow(row())).toEqual({});
  });

  it("niezaznaczony albo zapisany — bez błędów, nawet bez ceny", () => {
    expect(checkServiceRow(row({ price: "", selected: false }))).toEqual({});
    expect(checkServiceRow(row({ price: "", saved: true }))).toEqual({});
  });

  it("brak ceny → required; zła cena → invalid; pusta nazwa → required", () => {
    expect(checkServiceRow(row({ price: "" }))).toEqual({ price: "required" });
    expect(checkServiceRow(row({ price: "abc" }))).toEqual({ price: "invalid" });
    expect(checkServiceRow(row({ name: "   " }))).toEqual({ name: "required" });
  });

  it("0 zł wymaga potwierdzenia", () => {
    expect(checkServiceRow(row({ price: "0" }))).toEqual({ price: "zeroUnconfirmed" });
    expect(checkServiceRow(row({ price: "0,00", zeroConfirmed: true }))).toEqual({});
  });

  it("checkServiceRows: licznik braków ceny osobno od pozostałych błędów", () => {
    const result = checkServiceRows([
      row({ key: "a", price: "" }),
      row({ key: "b", price: "" }),
      row({ key: "c", price: "x" }),
      row({ key: "d", name: "" }),
      row({ key: "e", price: "0" }),
      row({ key: "f" }),
      row({ key: "g", price: "", selected: false }),
    ]);
    expect(result.missingPrice).toBe(2);
    expect(result.otherErrors).toBe(3);
    expect(result.pending).toBe(6);
    expect([...result.problems.keys()]).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("limit zaznaczonych", () => {
  const many = (count: number, patch: Partial<WizardServiceRow> = {}) =>
    Array.from({ length: count }, (_, i) => row({ key: `k${i}`, name: `Usługa ${i}`, ...patch }));

  it(`do ${MAX_SELECTED_SERVICES} — można dodać kolejny; ${MAX_SELECTED_SERVICES} — już nie`, () => {
    expect(MAX_SELECTED_SERVICES).toBe(40);
    expect(canSelectMore(many(MAX_SELECTED_SERVICES - 1))).toBe(true);
    expect(canSelectMore(many(MAX_SELECTED_SERVICES))).toBe(false);
  });

  it("zapisane i niezaznaczone nie wliczają się do limitu", () => {
    expect(canSelectMore([...many(MAX_SELECTED_SERVICES - 1), ...many(5, { saved: true })])).toBe(true);
    expect(canSelectMore([...many(MAX_SELECTED_SERVICES - 1), ...many(5, { selected: false })])).toBe(true);
  });
});

describe("servicesToSend — duplikaty", () => {
  it("pomija nazwy, które salon już ma (wielkość liter, spacje na brzegach)", () => {
    const rows = [
      row({ key: "a", name: "Manicure hybrydowy" }),
      row({ key: "b", name: "  PEDICURE " }),
      row({ key: "c", name: "Zdobienie" }),
    ];
    const result = servicesToSend(rows, new Set(["pedicure", "manicure hybrydowy"]));
    expect(result.send.map((r) => r.key)).toEqual(["c"]);
    expect(result.duplicates).toEqual(["a", "b"]);
  });

  it("powtórzona nazwa w jednym zapisie: idzie tylko pierwszy wiersz", () => {
    const result = servicesToSend([row({ key: "a", name: "Henna" }), row({ key: "b", name: " henna" })], new Set());
    expect(result.send.map((r) => r.key)).toEqual(["a"]);
    expect(result.duplicates).toEqual(["b"]);
  });

  it("zapis częściowy: ponowienie wysyła tylko brakujące (zapisane oznaczone saved)", () => {
    const rows = [
      row({ key: "a", name: "A", saved: true }),
      row({ key: "b", name: "B", saved: true }),
      row({ key: "c", name: "C" }),
      row({ key: "d", name: "D", selected: false }),
    ];
    // Salon po pierwszym przebiegu ma już A i B.
    const result = servicesToSend(rows, new Set(["a", "b"]));
    expect(result.send.map((r) => r.key)).toEqual(["c"]);
    expect(result.duplicates).toEqual([]);
  });
});

describe("createServicePayload", () => {
  it("cena znormalizowana, nazwa przycięta, bez employeeIds", () => {
    expect(createServicePayload("salon-1", row({ name: " Manicure ", price: "120,50", duration: 45 }))).toEqual({
      salonId: "salon-1",
      name: "Manicure",
      basePrice: 120.5,
      baseDuration: 45,
    });
  });

  it("zła cena → wyjątek (wiersz musi przejść walidację)", () => {
    expect(() => createServicePayload("salon-1", row({ price: "abc" }))).toThrow();
  });
});

describe("gotowe listy (sekcja 5)", () => {
  it("cztery branże z listą, Barber bez „Strzyżenie ojciec i syn”", () => {
    expect(Object.keys(SERVICE_TEMPLATES).sort()).toEqual(["barbershop", "beauty_salon", "hair_salon", "nails"]);
    expect(SERVICE_TEMPLATES.barbershop?.map((t) => t.name)).not.toContain("Strzyżenie ojciec i syn");
    expect(SERVICE_TEMPLATES.barbershop).toHaveLength(7);
  });

  it.each([null, undefined, "spa", "medical"] as const)("%s → brak listy (droga „Ręcznie”)", (industry) => {
    expect(serviceTemplatesFor(industry)).toBeNull();
  });

  it("czasy list są na liście wyboru czasu (15–300 co 15)", () => {
    expect(DURATION_OPTIONS[0]).toBe(15);
    expect(DURATION_OPTIONS.at(-1)).toBe(300);
    for (const templates of Object.values(SERVICE_TEMPLATES)) {
      for (const template of templates ?? []) expect(DURATION_OPTIONS).toContain(template.duration);
    }
  });

  const allTemplates = Object.entries(SERVICE_TEMPLATES).flatMap(([industry, templates]) =>
    (templates ?? []).map((t) => [industry, t.name, t.duration] as const)
  );

  it.each(allTemplates)("%s: „%s” przechodzi createServiceSchema po wpisaniu ceny", (_industry, name, duration) => {
    const payload = createServicePayload(
      "11111111-1111-4111-8111-111111111111",
      row({ name, duration, price: "120,50" })
    );
    const parsed = createServiceSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.basePrice).toBe(120.5);
  });
});
