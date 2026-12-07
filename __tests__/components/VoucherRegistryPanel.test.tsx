/**
 * Rejestr bonów w panelu właścicielki (PR bony 2b): lista ze stanem rejestru, filtr po stanie
 * (zapytanie z ?state=), eksport CSV/XLSX (plik z API, bez kodu w adresie), oznaczenie rozjazdu
 * salda, szczegóły bonu z historią zdarzeń i wykorzystań. Sieć: atrapa fetch. Dane fikcyjne.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { voucherEventDetail } from "@/components/vouchers/voucher-details";
import {
  VoucherRegistryPanel,
  voucherBuyerText,
  voucherSellerText,
  type VoucherRegistryView,
} from "@/components/vouchers/voucher-registry-panel";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const ID = "1a2b3c4d-6666-4666-8666-666666666666";
const ID2 = "2b3c4d5e-6666-4666-8666-666666666666";

const view = (over: Partial<VoucherRegistryView> = {}): VoucherRegistryView => ({
  id: ID,
  reference: "MH-1A2B3C",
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
  buyerEmailIsSalon: false,
  saleChannel: "online",
  seller: null,
  recipientName: "Ola",
  orderedAt: "2026-12-07T09:00:00.000Z",
  paymentMarkedAt: "2026-12-07T10:00:00.000Z",
  validUntil: "2027-12-07T10:00:00.000Z",
  lastRedeemedAt: "2026-12-08T11:30:00.000Z",
  ...over,
});

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => new Blob(["x"]) }) as Response;

const DETAILS = {
  voucher: view(),
  events: [
    { kind: "issued", previousValue: null, newValue: "pending_payment", actorKind: "buyer", createdAt: "2026-12-07T09:00:00.000Z" },
    { kind: "payment_marked", previousValue: "pending_payment", newValue: "2027-12-07T10:00:00.000Z", actorKind: "staff", createdAt: "2026-12-07T10:00:00.000Z" },
    { kind: "redeemed", previousValue: "20000", newValue: "12000", actorKind: "staff", createdAt: "2026-12-08T11:30:00.000Z" },
  ],
  redemptions: [
    { id: "r-1", amountGr: 8000, redeemedAt: "2026-12-08T11:30:00.000Z", appointment: { id: "a-1", startTime: "2026-12-08T11:00:00.000Z", status: "cancelled" } },
  ],
};

function mockFetch(items: VoucherRegistryView[] = [view()], truncated = false) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/vouchers/registry")) {
      const params = new URL(url, "http://localhost").searchParams;
      if (params.get("format")) return jsonResponse(200, {});
      return jsonResponse(200, { success: true, data: { items, truncated } });
    }
    if (url === `/api/vouchers/${ID}`) return jsonResponse(200, { success: true, data: DETAILS });
    return jsonResponse(404, { success: false });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const urls = (f: ReturnType<typeof mockFetch>) => f.mock.calls.map((c) => String(c[0]));
const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  window.URL.createObjectURL = vi.fn(() => "blob:x");
  window.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VoucherRegistryPanel", () => {
  it("lista: stan rejestru, saldo z wartości, podpis zamiast kodu, kupująca i obdarowana", async () => {
    const f = mockFetch([view(), view({ id: ID2, reference: "MH-2B3C4D", state: "used", balanceGr: 0 })]);
    render(<VoucherRegistryPanel />);
    const row = await screen.findByTestId(`voucher-registry-row-${ID}`);
    expect(norm(row.textContent)).toContain("Częściowo wykorzystany");
    expect(norm(row.textContent)).toContain("Saldo 120,00 zł z 200,00 zł");
    expect(norm(row.textContent)).toContain("MH-1A2B3C");
    expect(norm(row.textContent)).toContain("Osoba kupująca: Anna (anna@example.invalid), dla: Ola");
    expect(norm(screen.getByTestId(`voucher-registry-row-${ID2}`).textContent)).toContain("Wykorzystany");
    expect(urls(f)[0]).toBe("/api/vouchers/registry?state=all");
  });

  it("filtr: zmiana stanu pobiera rejestr z ?state=", async () => {
    const f = mockFetch();
    render(<VoucherRegistryPanel />);
    await screen.findByTestId(`voucher-registry-row-${ID}`);
    fireEvent.change(screen.getByLabelText("Stan bonu"), { target: { value: "expired" } });
    await waitFor(() => expect(urls(f)).toContain("/api/vouchers/registry?state=expired"));
    const options = within(screen.getByLabelText("Stan bonu")).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual([
      "Wszystkie",
      "Oczekuje na wpłatę",
      "Aktywny",
      "Częściowo wykorzystany",
      "Wykorzystany",
      "Przeterminowany",
      "Anulowany",
    ]);
  });

  it("pusty stan i błąd pobrania", async () => {
    mockFetch([]);
    const { unmount } = render(<VoucherRegistryPanel />);
    expect(await screen.findByText("Brak bonów w tym stanie.")).toBeInTheDocument();
    unmount();
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(500, { success: false })));
    render(<VoucherRegistryPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się pobrać rejestru bonów.");
  });

  it("rozjazd salda: znacznik przy bonie i ostrzeżenie nad listą; truncated: informacja o eksporcie", async () => {
    mockFetch([view({ balanceMismatch: true })], true);
    render(<VoucherRegistryPanel />);
    expect(await screen.findByText("Saldo do sprawdzenia")).toBeInTheDocument();
    expect(screen.getByTestId("voucher-registry-mismatch")).toHaveTextContent("niezgodnym z sumą wykorzystań: 1");
    expect(screen.getByText("Pokazano najnowsze bony. Pełną listę zawiera eksport.")).toBeInTheDocument();
  });

  it("eksport CSV i Excel: plik z API z bieżącym filtrem, komunikat; błąd → toast", async () => {
    const f = mockFetch();
    render(<VoucherRegistryPanel />);
    await screen.findByTestId(`voucher-registry-row-${ID}`);
    fireEvent.click(screen.getByRole("button", { name: "CSV" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rejestr wyeksportowany do CSV"));
    expect(urls(f)).toContain("/api/vouchers/registry?state=all&format=csv");
    fireEvent.click(screen.getByRole("button", { name: "Excel" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rejestr wyeksportowany do Excel"));
    expect(urls(f)).toContain("/api/vouchers/registry?state=all&format=xlsx");

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(403, { success: false })));
    fireEvent.click(screen.getByRole("button", { name: "CSV" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się wyeksportować rejestru"));
  });

  it("szczegóły: historia zdarzeń i wykorzystań z wizytą (odwołaną); zwinięcie", async () => {
    const f = mockFetch();
    render(<VoucherRegistryPanel />);
    await screen.findByTestId(`voucher-registry-row-${ID}`);
    fireEvent.click(screen.getByRole("button", { name: "Szczegóły i historia" }));
    const panel = await screen.findByTestId(`voucher-details-${ID}`);
    expect(urls(f)).toContain(`/api/vouchers/${ID}`);
    const text = norm(panel.textContent);
    expect(text).toContain("Saldo: 120,00 zł (wykorzystano 80,00 zł)");
    expect(text).toContain("Wykorzystania (1)");
    expect(text).toContain("(wizyta odwołana)");
    expect(text).toContain("Zamówienie bonu");
    expect(text).toContain("saldo 200,00 zł → 120,00 zł");
    expect(text).toContain("osoba kupująca");
    fireEvent.click(screen.getByRole("button", { name: "Ukryj szczegóły" }));
    expect(screen.queryByTestId(`voucher-details-${ID}`)).toBeNull();
  });

  it("zamówienie online: oznaczenie kanału, e-mail osoby kupującej widoczny, bez osoby sprzedającej", async () => {
    mockFetch([view()]);
    render(<VoucherRegistryPanel />);
    const row = await screen.findByTestId(`voucher-registry-row-${ID}`);
    expect(screen.getByTestId(`voucher-registry-channel-${ID}`)).toHaveTextContent("Zamówienie online");
    expect(norm(row.textContent)).toContain("anna@example.invalid");
    expect(norm(row.textContent)).not.toContain("Osoba sprzedająca");
  });

  it("sprzedaż w salonie bez danych: bez e-maila salonu, samo „Sprzedaż w salonie”; osoba sprzedająca bez id konta", async () => {
    const SELLER_ID = "user-deleted-123456";
    mockFetch([
      view({
        saleChannel: "in_salon",
        buyerName: "Sprzedaż w salonie",
        buyerEmail: "salon@example.invalid",
        buyerEmailIsSalon: true,
        recipientName: null,
        seller: { userId: SELLER_ID, name: null, isOwner: false },
      }),
    ]);
    render(<VoucherRegistryPanel />);
    const row = await screen.findByTestId(`voucher-registry-row-${ID}`);
    const text = norm(row.textContent);
    expect(screen.getByTestId(`voucher-registry-channel-${ID}`)).toHaveTextContent("Sprzedany w salonie");
    expect(text).not.toContain("salon@example.invalid");
    expect(text).not.toContain("Osoba kupująca");
    expect(text).toContain("Sprzedaż w salonie");
    expect(text).toContain("Osoba sprzedająca: konto usunięte albo bez karty w zespole");
    expect(text).not.toContain(SELLER_ID);
  });

  it("sprzedaż w salonie z imieniem: imię bez e-maila salonu; szczegóły: źródło i osoba sprzedająca", async () => {
    const f = mockFetch();
    const inSalon = view({
      saleChannel: "in_salon",
      buyerName: "Jan",
      buyerEmail: "salon@example.invalid",
      buyerEmailIsSalon: true,
      seller: { userId: "user-owner", name: null, isOwner: true },
    });
    f.mockImplementation(async (url: string) =>
      url === `/api/vouchers/${ID}`
        ? jsonResponse(200, { success: true, data: { ...DETAILS, voucher: inSalon } })
        : jsonResponse(200, { success: true, data: { items: [inSalon], truncated: false } })
    );
    render(<VoucherRegistryPanel />);
    const row = await screen.findByTestId(`voucher-registry-row-${ID}`);
    expect(norm(row.textContent)).toContain("Osoba kupująca: Jan, dla: Ola");
    expect(norm(row.textContent)).not.toContain("salon@example.invalid");
    expect(norm(row.textContent)).toContain("Osoba sprzedająca: konto właściciela");
    fireEvent.click(screen.getByRole("button", { name: "Szczegóły i historia" }));
    const panel = norm((await screen.findByTestId(`voucher-details-${ID}`)).textContent);
    expect(panel).toContain("Źródło: Sprzedany w salonie");
    expect(panel).toContain("Osoba sprzedająca: konto właściciela");
    expect(panel).not.toContain("salon@example.invalid");
    expect(panel).not.toContain("user-owner");
  });

  it("szczegóły zamówienia online: źródło bez osoby sprzedającej", async () => {
    mockFetch();
    render(<VoucherRegistryPanel />);
    await screen.findByTestId(`voucher-registry-row-${ID}`);
    fireEvent.click(screen.getByRole("button", { name: "Szczegóły i historia" }));
    const panel = norm((await screen.findByTestId(`voucher-details-${ID}`)).textContent);
    expect(panel).toContain("Źródło: Zamówienie online");
    expect(panel).not.toContain("Osoba sprzedająca");
  });

  it("szczegóły: błąd pobrania", async () => {
    mockFetch([view({ id: ID2 })]);
    render(<VoucherRegistryPanel />);
    await screen.findByTestId(`voucher-registry-row-${ID2}`);
    fireEvent.click(screen.getByRole("button", { name: "Szczegóły i historia" }));
    expect(await screen.findByText("Nie udało się pobrać szczegółów bonu.")).toBeInTheDocument();
  });
});

describe("voucherSellerText i voucherBuyerText", () => {
  it("osoba sprzedająca: nazwa z karty, konto właściciela, konto bez karty; nigdy id konta", () => {
    expect(voucherSellerText(null)).toBe("");
    expect(voucherSellerText({ userId: "u-1", name: "Ewa Nowak", isOwner: false })).toBe("Ewa Nowak");
    expect(voucherSellerText({ userId: "u-2", name: "Ewa Nowak", isOwner: true })).toBe("Ewa Nowak (konto właściciela)");
    expect(voucherSellerText({ userId: "u-3", name: null, isOwner: true })).toBe("konto właściciela");
    const unknown = voucherSellerText({ userId: "u-4-secret", name: null, isOwner: false });
    expect(unknown).toBe("konto usunięte albo bez karty w zespole");
    expect(unknown).not.toContain("u-4-secret");
  });

  it("osoba kupująca: e-mail online widoczny, e-mail salonu ukryty", () => {
    expect(voucherBuyerText({ buyerName: "Anna", buyerEmail: "a@example.invalid", buyerEmailIsSalon: false })).toBe(
      "Osoba kupująca: Anna (a@example.invalid)"
    );
    expect(voucherBuyerText({ buyerName: "Sprzedaż w salonie", buyerEmail: "s@example.invalid", buyerEmailIsSalon: true })).toBe(
      "Sprzedaż w salonie"
    );
    expect(voucherBuyerText({ buyerName: "Jan", buyerEmail: "s@example.invalid", buyerEmailIsSalon: true })).toBe("Osoba kupująca: Jan");
  });
});

describe("voucherEventDetail", () => {
  it("przedłużenie, korekta VAT, wykorzystanie; zdarzenia bez wartości → pusty opis", () => {
    expect(voucherEventDetail({ kind: "validity_extended", previousValue: "2027-01-01T10:00:00.000Z", newValue: "2027-06-01T10:00:00.000Z" })).toBe(
      "z 1 stycznia 2027 na 1 czerwca 2027"
    );
    expect(voucherEventDetail({ kind: "vat_kind_corrected", previousValue: "multi_purpose", newValue: "single_purpose" })).toBe(
      "z różnego przeznaczenia na jednego przeznaczenia"
    );
    expect(norm(voucherEventDetail({ kind: "redeemed", previousValue: "abc", newValue: "0" }))).toBe("saldo → 0,00 zł");
    expect(voucherEventDetail({ kind: "code_sent", previousValue: null, newValue: null })).toBe("");
  });
});
