/**
 * Rejestr bonów (PR bony 2b): stan rejestru, parametry zapytania, podpis bonu, eksport CSV/XLSX
 * bez kodów (CSV injection, BOM, kwoty w złotych), podpowiedź VAT przy realizacji, pozycja rejestru
 * z rozjazdem salda. Czyste funkcje; zapytania sprawdza vouchers-registry.pg (CI). Dane fikcyjne.
 */
import { describe, expect, it, vi } from "vitest";
import { toRegistryItem } from "@/lib/server/voucher-registry";
import { voucherRegistryQuerySchema, voucherReference, voucherRegistryState } from "@/lib/vouchers/registry";
import {
  csvCell,
  grToPln,
  VOUCHER_EXPORT_HEADERS,
  voucherExportFilename,
  voucherExportRows,
  voucherRegistryCsv,
  type VoucherExportItem,
} from "@/lib/vouchers/registry-export";
import { VOUCHER_REDEEM_VAT_HINTS } from "@/lib/vouchers/sale-texts";

// Moduł serwera rejestru importuje logger i bramę bazy; test woła tylko czystą funkcję wiersza.
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));

const ID = "1a2b3c4d-0000-4000-8000-000000000001";

const item = (over: Partial<VoucherExportItem> = {}): VoucherExportItem => ({
  reference: voucherReference(ID),
  title: "Bon 200 zł",
  kind: "amount",
  serviceName: null,
  state: "partially_used",
  vatKind: "multi_purpose",
  vatRate: "23",
  netValueGr: 16260,
  initialValueGr: 20000,
  balanceGr: 12000,
  redeemedGr: 8000,
  redemptionCount: 1,
  balanceMismatch: false,
  buyerName: "Anna",
  buyerEmail: "anna@example.invalid",
  recipientName: "Ola",
  orderedAt: new Date("2026-12-07T09:05:00Z"),
  paymentMarkedAt: new Date("2026-12-07T10:00:00Z"),
  validUntil: new Date("2027-12-07T10:00:00Z"),
  lastRedeemedAt: "2026-12-08T11:30:00.000Z",
  ...over,
});

describe("voucherRegistryState", () => {
  const base = { status: "active" as const, validNow: true, balanceGr: 20000, initialValueGr: 20000 };
  it("aktywny z pełnym saldem → active; z częściowym → partially_used", () => {
    expect(voucherRegistryState(base)).toBe("active");
    expect(voucherRegistryState({ ...base, balanceGr: 1 })).toBe("partially_used");
  });
  it("aktywny po dacie ważności (albo bez daty) → expired, także częściowo wykorzystany", () => {
    expect(voucherRegistryState({ ...base, validNow: false })).toBe("expired");
    expect(voucherRegistryState({ ...base, validNow: null, balanceGr: 5 })).toBe("expired");
  });
  it("pozostałe stany bez zmian", () => {
    for (const status of ["pending_payment", "used", "expired", "cancelled"] as const) {
      expect(voucherRegistryState({ ...base, status, balanceGr: 0 })).toBe(status);
    }
  });
});

describe("voucherRegistryQuerySchema", () => {
  it("domyślnie wszystkie i JSON", () => {
    expect(voucherRegistryQuerySchema.parse({})).toEqual({ state: "all", format: "json" });
  });
  it("przyjmuje każdy stan i format", () => {
    expect(voucherRegistryQuerySchema.parse({ state: "partially_used", format: "xlsx" })).toEqual({
      state: "partially_used",
      format: "xlsx",
    });
  });
  it("odrzuca nieznany stan, format i nieznany klucz", () => {
    expect(voucherRegistryQuerySchema.safeParse({ state: "sold" }).success).toBe(false);
    expect(voucherRegistryQuerySchema.safeParse({ format: "pdf" }).success).toBe(false);
    expect(voucherRegistryQuerySchema.safeParse({ code: "ABCD" }).success).toBe(false);
  });
});

describe("voucherReference", () => {
  it("podpis z id bonu jak w tytule przelewu, bez słowa „Bon”", () => {
    expect(voucherReference(ID)).toBe("MH-1A2B3C");
  });
});

describe("eksport rejestru", () => {
  it("grToPln: grosze jako złote z dwoma miejscami", () => {
    expect(grToPln(12345)).toBe(123.45);
    expect(grToPln(5)).toBe(0.05);
    expect(grToPln(0)).toBe(0);
    expect(grToPln(20000000)).toBe(200000);
  });

  it("wiersz: podpis, stan po polsku, kwoty w złotych, daty w czasie polskim, zgodność salda", () => {
    const [row] = voucherExportRows([item()]);
    expect(row).toHaveLength(VOUCHER_EXPORT_HEADERS.length);
    expect(row).toEqual([
      "MH-1A2B3C",
      "Bon 200 zł",
      "na kwotę",
      "",
      "Częściowo wykorzystany",
      "różnego przeznaczenia",
      "23%",
      162.6,
      200,
      80,
      120,
      1,
      "tak",
      "Anna",
      "anna@example.invalid",
      "Ola",
      "2026-12-07 10:05",
      "2026-12-07 11:00",
      "2027-12-07 11:00",
      "2026-12-08 12:30",
    ]);
    expect(voucherExportRows([item({ balanceMismatch: true, paymentMarkedAt: null, lastRedeemedAt: null })])[0]).toEqual(
      expect.arrayContaining(["NIE, sprawdź bon"])
    );
  });

  it("bez kodu i skrótu kodu: nagłówki i wiersze nie mają kolumny kodu", () => {
    const csv = voucherRegistryCsv([item()]);
    expect(VOUCHER_EXPORT_HEADERS.join(",").toLowerCase()).not.toMatch(/kod|hash|skrót/);
    expect(csv).not.toMatch(/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/);
    // Ani identyfikatora z pełnym uuid (tylko podpis).
    expect(csv).not.toContain(ID);
  });

  it("CSV: BOM, nagłówek, cudzysłowy przy przecinku i cudzysłowie, nowa linia w cudzysłowie", () => {
    const csv = voucherRegistryCsv([item({ buyerName: 'Anna "Ania", Kowalska', recipientName: "Ola\nNowak" })]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split("\n");
    expect(lines[0]).toBe(VOUCHER_EXPORT_HEADERS.join(","));
    expect(csv).toContain('"Anna ""Ania"", Kowalska"');
    expect(csv).toContain('"Ola\nNowak"');
  });

  it.each(["=HYPERLINK(\"x\")", "+48 500", "-1+1", "@SUM(A1)", "\tx", "\rx"])(
    "CSV injection: %j dostaje apostrof na początku",
    (value) => {
      expect(csvCell(value).replace(/^"/, "").startsWith("'")).toBe(true);
    }
  );

  it("csvCell: liczba bez zmian, zwykły tekst bez cudzysłowów", () => {
    expect(csvCell(123.45)).toBe("123.45");
    expect(csvCell("Anna")).toBe("Anna");
  });

  it("nazwa pliku: stan filtra i dzień w czasie polskim, bez danych salonu", () => {
    const now = new Date("2026-12-31T23:30:00Z");
    expect(voucherExportFilename("all", "csv", now)).toBe("rejestr-bonow-wszystkie-2027-01-01.csv");
    expect(voucherExportFilename("partially_used", "xlsx", now)).toBe("rejestr-bonow-partially-used-2027-01-01.xlsx");
  });
});

describe("toRegistryItem (detektor rozjazdu salda)", () => {
  const row = {
    id: ID,
    title: "Bon na strzyżenie",
    kind: "service",
    serviceName: "Strzyżenie",
    state: "partially_used",
    vatKind: "single_purpose",
    vatRate: "8",
    netValueGr: 10000,
    initialValueGr: 10800,
    balanceGr: 800,
    redeemedGr: "10000",
    redemptionCount: "1",
    buyerName: "Anna",
    buyerEmail: "anna@example.invalid",
    recipientName: null,
    orderedAt: new Date("2026-12-07T09:00:00Z"),
    paymentMarkedAt: null,
    validUntil: null,
    lastRedeemedAt: "2026-12-08 11:30:00+00",
  };

  it("saldo = wartość − suma wykorzystań → bez rozjazdu; liczby z napisów sterownika", () => {
    const v = toRegistryItem(row);
    expect(v).toMatchObject({ reference: "MH-1A2B3C", redeemedGr: 10000, redemptionCount: 1, balanceMismatch: false, serviceName: "Strzyżenie" });
    expect(v.lastRedeemedAt).toEqual(new Date("2026-12-08T11:30:00Z"));
    expect(v).not.toHaveProperty("codeHash");
  });

  it("samotny wiersz wykorzystania (suma większa niż spadek salda) → balanceMismatch", () => {
    expect(toRegistryItem({ ...row, redeemedGr: 10500 }).balanceMismatch).toBe(true);
    expect(toRegistryItem({ ...row, balanceGr: 10800, redeemedGr: 0, state: "active" }).balanceMismatch).toBe(false);
  });

  it("bon na kwotę: bez nazwy usługi", () => {
    expect(toRegistryItem({ ...row, kind: "amount" }).serviceName).toBeNull();
  });
});

describe("VOUCHER_REDEEM_VAT_HINTS", () => {
  it("różne zdanie dla każdego rodzaju; oba z zastrzeżeniem o księgowej", () => {
    expect(VOUCHER_REDEEM_VAT_HINTS.multi_purpose).toContain("rejestrujesz na kasie fiskalnej teraz");
    expect(VOUCHER_REDEEM_VAT_HINTS.single_purpose).toContain("rozliczony przy sprzedaży");
    for (const text of Object.values(VOUCHER_REDEEM_VAT_HINTS)) expect(text).toContain("zapytaj księgową");
  });
});
