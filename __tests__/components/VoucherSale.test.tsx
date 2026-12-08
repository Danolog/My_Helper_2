/**
 * Sprzedaż bonów w interfejsie (PR bony 1b-ii): formularz zamówienia (dane sprzedawcy i zdanie
 * o stronie umowy przed zamówieniem, wartość brutto bez VAT dla bonu różnego przeznaczenia,
 * zgoda, wynik z danymi BLIK, salon demo i brak sprzedaży), link „Kup bon”, panel zamówień
 * (zdanie fiskalne, „Wpłata otrzymana”, anulowanie i przedłużenie tylko dla właściciela) i numer
 * BLIK bonów. Sieć: atrapa fetch (odczyty) i mutationFetch (zapisy). Dane fikcyjne.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuyVoucherLink } from "@/components/vouchers/buy-voucher-link";
import { VoucherBlikSettings } from "@/components/vouchers/voucher-blik-settings";
import { VoucherOrderForm } from "@/components/vouchers/voucher-order-form";
import { endOfDayIso, PDF_SELLER_DATA_MISSING_MESSAGE, VoucherOrdersPanel } from "@/components/vouchers/voucher-orders-panel";
import { VOUCHER_FISCAL_SENTENCE, voucherSellerSentence } from "@/lib/vouchers/sale-texts";

const h = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  // undefined = prawdziwa wartość BLIK_PRIVACY_POLICY_HREF; napis/null = podmiana w teście.
  policyHref: undefined as string | null | undefined,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: h.mutationFetch }));
vi.mock("@/lib/blik-consent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/blik-consent")>();
  return {
    ...actual,
    get BLIK_PRIVACY_POLICY_HREF() {
      return h.policyHref === undefined ? actual.BLIK_PRIVACY_POLICY_HREF : h.policyHref;
    },
  };
});

const SALON = "33333333-3333-4333-8333-333333333333";
const DEF = "44444444-4444-4444-8444-444444444444";
const V1 = "aa11bb22-0000-4000-8000-000000000001";
const V2 = "cc33dd44-0000-4000-8000-000000000002";
const SELLER = {
  name: "Salon Ala",
  legalName: "Anna Testowa Salon Ala",
  address: "ul. Testowa 1, 00-001 Warszawa",
  nip: "1234563218",
  email: "salon@example.invalid",
  phone: "+48 500 600 700",
  privacyNoticeUrl: "https://example.invalid/rodo",
};
const OFFER_ITEM = { id: DEF, name: "Bon 200 zł", kind: "amount", serviceName: null, grossGr: 20000, vatKind: "multi_purpose", validityMonths: 12 };

const jsonResponse = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const stubFetch = (status: number, body: unknown) => {
  const f = vi.fn(async () => jsonResponse(status, body));
  vi.stubGlobal("fetch", f);
  return f;
};
const offer = (data: unknown) => stubFetch(200, { success: true, data });
const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  h.policyHref = undefined;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VoucherOrderForm", () => {
  it("przed zamówieniem: sprzedawca, zdanie o stronie umowy, informacje i link do klauzuli; wartość bez VAT", async () => {
    offer({ available: true, seller: SELLER, definitions: [OFFER_ITEM] });
    render(<VoucherOrderForm salonId={SALON} />);
    const seller = await screen.findByTestId("voucher-seller");
    expect(norm(seller.textContent)).toContain(voucherSellerSentence("Anna Testowa Salon Ala"));
    expect(norm(seller.textContent)).not.toContain(voucherSellerSentence("Salon Ala"));
    expect(norm(seller.textContent)).toContain("NIP: 1234563218");
    const info = screen.getByTestId("voucher-pre-contract");
    expect(norm(info.textContent)).toContain("14 dni");
    expect(norm(info.textContent)).toContain("72 godzin");
    expect(within(info).getByRole("link", { name: "Jak salon przetwarza Twoje dane" })).toHaveAttribute("href", SELLER.privacyNoticeUrl);
    expect(norm(screen.getByTestId("voucher-order-form").textContent)).not.toContain("VAT");
  });

  it("bon jednego przeznaczenia: dopisek o VAT", async () => {
    offer({ available: true, seller: SELLER, definitions: [{ ...OFFER_ITEM, vatKind: "single_purpose" }] });
    render(<VoucherOrderForm salonId={SALON} />);
    await screen.findByTestId("voucher-order-form");
    expect(screen.getAllByText(/Cena zawiera VAT\./).length).toBeGreaterThan(0);
  });

  it("bez zgody: komunikat, bez wysyłki", async () => {
    offer({ available: true, seller: SELLER, definitions: [OFFER_ITEM] });
    render(<VoucherOrderForm salonId={SALON} />);
    await screen.findByTestId("voucher-order-form");
    fireEvent.click(screen.getByRole("button", { name: /Zamawiam/ }));
    expect(await screen.findByTestId("voucher-order-error")).toHaveTextContent("Potwierdź");
    expect(h.mutationFetch).not.toHaveBeenCalled();
  });

  it("zamówienie: POST przez mutationFetch, potem dane przelewu BLIK", async () => {
    offer({ available: true, seller: SELLER, definitions: [OFFER_ITEM] });
    h.mutationFetch.mockResolvedValue(
      jsonResponse(201, {
        success: true,
        data: { title: "Bon 200 zł", amountGr: 20000, vatKind: "multi_purpose", blik: { phone: "+48500600700", recipient: "Salon Ala", title: "Bon MH-AA11BB" }, emailSent: true },
      })
    );
    render(<VoucherOrderForm salonId={SALON} />);
    await screen.findByTestId("voucher-order-form");
    fireEvent.change(screen.getByLabelText("Twoje imię i nazwisko"), { target: { value: "Anna Kowalska" } });
    fireEvent.change(screen.getByLabelText("Twój e-mail"), { target: { value: "anna@example.invalid" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Zamawiam/ }));

    const blik = await screen.findByTestId("voucher-blik");
    expect(norm(blik.textContent)).toContain("+48500600700");
    expect(norm(blik.textContent)).toContain("Bon MH-AA11BB");
    const [url, init] = h.mutationFetch.mock.calls[0]!;
    expect(url).toBe(`/api/salons/${SALON}/vouchers`);
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ definitionId: DEF, buyerName: "Anna Kowalska", acceptTerms: true });
  });

  it("odmowa serwera: pierwszy komunikat pola albo błąd", async () => {
    offer({ available: true, seller: SELLER, definitions: [OFFER_ITEM] });
    h.mutationFetch.mockResolvedValue(jsonResponse(429, { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." }));
    render(<VoucherOrderForm salonId={SALON} />);
    await screen.findByTestId("voucher-order-form");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Zamawiam/ }));
    expect(await screen.findByTestId("voucher-order-error")).toHaveTextContent("Zbyt wiele żądań");
  });

  it("salon demo i salon bez sprzedaży: komunikat zamiast formularza", async () => {
    offer({ available: false, reason: "DEMO_SALON" });
    const { unmount } = render(<VoucherOrderForm salonId={SALON} />);
    expect(await screen.findByTestId("voucher-sale-unavailable")).toHaveTextContent("demonstracyjny");
    unmount();
    offer({ available: false, reason: "VOUCHER_SALE_UNAVAILABLE" });
    render(<VoucherOrderForm salonId={SALON} />);
    expect(await screen.findByTestId("voucher-sale-unavailable")).toHaveTextContent("Zapytaj o bon w salonie");
    expect(screen.queryByTestId("voucher-order-form")).toBeNull();
  });

  it("błąd wczytania oferty", async () => {
    stubFetch(500, { success: false });
    render(<VoucherOrderForm salonId={SALON} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się pobrać oferty bonów");
  });
});

describe("BuyVoucherLink", () => {
  it("link tylko przy dostępnej ofercie z bonami", async () => {
    offer({ available: true, seller: SELLER, definitions: [OFFER_ITEM] });
    render(<BuyVoucherLink salonId={SALON} />);
    expect(await screen.findByTestId("salon-buy-voucher")).toHaveAttribute("href", `/salons/${SALON}/vouchers`);
  });

  it.each([
    ["niedostępna", { success: true, data: { available: false, reason: "DEMO_SALON" } }, 200],
    ["bez bonów", { success: true, data: { available: true, seller: SELLER, definitions: [] } }, 200],
    ["błąd", { success: false }, 500],
  ])("bez linku: %s", async (_n, body, status) => {
    const f = stubFetch(status, body);
    const { container } = render(<BuyVoucherLink salonId={SALON} />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector("[data-testid=salon-buy-voucher]")).toBeNull();
  });
});

describe("VoucherOrdersPanel", () => {
  const item = (id: string, status: string, over: Record<string, unknown> = {}) => ({
    id,
    title: "Bon 200 zł",
    status,
    vatKind: "multi_purpose",
    vatRate: "23",
    netValueGr: 16260,
    initialValueGr: 20000,
    balanceGr: 20000,
    buyerName: "Anna",
    buyerEmail: "anna@example.invalid",
    recipientName: null,
    orderedAt: "2026-12-07T10:00:00.000Z",
    paymentMarkedAt: status === "pending_payment" ? null : "2026-12-07T12:00:00.000Z",
    validUntil: status === "pending_payment" ? null : "2027-12-07T12:00:00.000Z",
    pdfSent: status === "pending_payment" ? null : true,
    ...over,
  });

  it("zdanie fiskalne; oczekujące z tytułem przelewu i „Wpłata otrzymana”; netto/VAT/brutto", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment"), item(V2, "active")] });
    render(<VoucherOrdersPanel />);
    expect(screen.getByTestId("voucher-fiscal-sentence")).toHaveTextContent(VOUCHER_FISCAL_SENTENCE);
    const pending = await screen.findByTestId(`voucher-row-${V1}`);
    expect(norm(pending.textContent)).toContain("Bon MH-AA11BB");
    expect(norm(pending.textContent)).toContain("brutto 200,00 zł");
    expect(within(pending).getByRole("button", { name: "Wpłata otrzymana" })).toBeInTheDocument();
    const active = screen.getByTestId(`voucher-row-${V2}`);
    expect(within(active).queryByRole("button", { name: "Wpłata otrzymana" })).toBeNull();
    expect(within(active).getByRole("button", { name: "Przedłuż" })).toBeDisabled();
  });

  it("„Wpłata otrzymana”: POST mark_paid, toast i odświeżenie listy", async () => {
    const f = stubFetch(200, { success: true, data: [item(V1, "pending_payment")] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { status: "active", emailSent: true } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wpłata otrzymana" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Wpłata oznaczona, bon wysłany"));
    expect(h.mutationFetch).toHaveBeenCalledWith(`/api/vouchers/${V1}`, expect.objectContaining({ body: JSON.stringify({ action: "mark_paid" }) }));
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("anulowanie po potwierdzeniu; odmowa serwera → toast z komunikatem", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active")] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    h.mutationFetch.mockResolvedValue(jsonResponse(409, { success: false, error: "Anulować można tylko bon oczekujący na wpłatę albo aktywny." }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Anuluj" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Anulować można tylko bon oczekujący na wpłatę albo aktywny."));
    expect(h.mutationFetch).toHaveBeenCalledWith(`/api/vouchers/${V2}`, expect.objectContaining({ body: JSON.stringify({ action: "cancel", expectedStatus: "active" }) }));
  });

  it("anulowanie zamówienia oczekującego: stan z listy w żądaniu", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment")] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { status: "cancelled" } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Anuluj" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bon anulowany"));
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ action: "cancel", expectedStatus: "pending_payment" });
  });

  it("„Wpłata otrzymana”, e-mail nie wyszedł → ostrzeżenie z „Wyślij bon ponownie”", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment")] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { status: "active", emailSent: false } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wpłata otrzymana" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    const warning = String(vi.mocked(toast.warning).mock.calls[0]![0]);
    expect(warning).toContain("Wyślij bon ponownie");
    // Bez sprzecznego „bon wysłany” (zalecenie Leo i Ethana, PR #742).
    expect(warning.startsWith("Wpłata oznaczona. ")).toBe(true);
    expect(warning).not.toContain("bon wysłany");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("„Wpłata otrzymana”, brak danych sprzedawcy → przyczyna i link do Dane salonu, bez odesłania do adresu kupującej", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment")] });
    h.mutationFetch.mockResolvedValue(
      jsonResponse(200, { success: true, data: { status: "active", emailSent: false, emailSkipReason: "seller_data_missing" } })
    );
    render(<VoucherOrdersPanel />);
    expect(screen.queryByTestId("voucher-seller-data-missing")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Wpłata otrzymana" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    const warning = String(vi.mocked(toast.warning).mock.calls[0]![0]);
    expect(warning).toBe(`Wpłata oznaczona. ${PDF_SELLER_DATA_MISSING_MESSAGE}`);
    expect(warning).not.toContain("adres osoby kupującej");
    const alert = await screen.findByTestId("voucher-seller-data-missing");
    expect(alert).toHaveTextContent("pełnej nazwy firmy");
    expect(within(alert).getByRole("link", { name: "Przejdź do Dane salonu" })).toHaveAttribute("href", "/dashboard/settings/salon#salon-legal-name");
  });

  it("ponowna wysyłka: brak danych sprzedawcy → przyczyna; udana wysyłka później chowa komunikat", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active", { pdfSent: false })] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(200, { success: true, data: { emailSent: false, emailSkipReason: "seller_data_missing" } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wyślij bon ponownie" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(PDF_SELLER_DATA_MISSING_MESSAGE));
    expect(await screen.findByTestId("voucher-seller-data-missing")).toBeInTheDocument();
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(200, { success: true, data: { emailSent: true } }));
    fireEvent.click(await screen.findByRole("button", { name: "Wyślij bon ponownie" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bon wysłany ponownie"));
    await waitFor(() => expect(screen.queryByTestId("voucher-seller-data-missing")).toBeNull());
  });

  it("e-mail nie wyszedł z innej przyczyny → dotychczasowy tekst, bez komunikatu o danych sprzedawcy", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment")] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { status: "active", emailSent: false, emailSkipReason: "recipient_limit" } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wpłata otrzymana" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(String(vi.mocked(toast.warning).mock.calls[0]![0])).toContain("Sprawdź adres osoby kupującej");
    expect(screen.queryByTestId("voucher-seller-data-missing")).toBeNull();
  });

  it("ponowna wysyłka, e-mail nie wyszedł → samo ostrzeżenie, bez „Bon wysłany ponownie”", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active")] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { emailSent: false } }));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wyślij bon ponownie" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(String(vi.mocked(toast.warning).mock.calls[0]![0])).not.toContain("wysłany ponownie");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("bon niewysłany: komunikat i ponowna wysyłka po potwierdzeniu; bez potwierdzenia bez żądania", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active", { pdfSent: false })] });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { emailSent: true } }));
    render(<VoucherOrdersPanel />);
    expect(await screen.findByTestId(`voucher-pdf-not-sent-${V2}`)).toHaveTextContent("Bon nie został wysłany osobie kupującej.");
    fireEvent.click(screen.getByRole("button", { name: "Wyślij bon ponownie" }));
    expect(h.mutationFetch).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Wyślij bon ponownie" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bon wysłany ponownie"));
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ action: "resend" });
  });

  it("bon wysłany: informacja, bez komunikatu o braku wysyłki; oczekujący bez ponownej wysyłki", async () => {
    stubFetch(200, { success: true, data: [item(V1, "pending_payment"), item(V2, "active")] });
    render(<VoucherOrdersPanel />);
    const active = await screen.findByTestId(`voucher-row-${V2}`);
    expect(active).toHaveTextContent("Bon wysłany e-mailem.");
    expect(screen.queryByTestId(`voucher-pdf-not-sent-${V2}`)).toBeNull();
    const pending = screen.getByTestId(`voucher-row-${V1}`);
    expect(within(pending).queryByRole("button", { name: "Wyślij bon ponownie" })).toBeNull();
  });

  it("anulowanie bez potwierdzenia: bez żądania", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active")] });
    vi.stubGlobal("confirm", vi.fn(() => false));
    render(<VoucherOrdersPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Anuluj" }));
    expect(h.mutationFetch).not.toHaveBeenCalled();
  });

  it("przedłużenie: data → koniec dnia w Polsce", async () => {
    stubFetch(200, { success: true, data: [item(V2, "active")] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: {} }));
    render(<VoucherOrdersPanel />);
    fireEvent.change(await screen.findByLabelText("Nowa data ważności"), { target: { value: "2028-06-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Przedłuż" }));
    await waitFor(() => expect(h.mutationFetch).toHaveBeenCalled());
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ action: "extend", validUntil: "2028-06-01T21:59:59.000Z" });
  });

  it("pusta lista i błąd wczytania", async () => {
    stubFetch(200, { success: true, data: [] });
    const { unmount } = render(<VoucherOrdersPanel />);
    expect(await screen.findByText("Brak zamówień czekających na wpłatę.")).toBeInTheDocument();
    unmount();
    stubFetch(500, { success: false });
    render(<VoucherOrdersPanel />);
    expect(await screen.findByText("Nie udało się pobrać bonów.")).toBeInTheDocument();
  });

  it("endOfDayIso: czas letni i zimowy, zły format", () => {
    expect(endOfDayIso("2028-06-01")).toBe("2028-06-01T21:59:59.000Z");
    expect(endOfDayIso("2028-01-15")).toBe("2028-01-15T22:59:59.000Z");
    expect(endOfDayIso("")).toBeNull();
    expect(endOfDayIso("2028-13-45")).toBeNull();
  });
});

const SALE_PATH = `/salons/${SALON}/vouchers`;
const SALE_ON = { enabled: true, blockedBy: null, missing: [], sellerFields: [], salePath: SALE_PATH };
const SALE_OFF = {
  enabled: false,
  blockedBy: null,
  missing: ["blik", "privacy_notice", "active_offer", "seller_data"],
  sellerFields: ["address", "nip"],
  salePath: SALE_PATH,
};
const settingsData = (over: Record<string, unknown> = {}) => ({
  success: true,
  data: { blikPhone: "+48500600700", consentCurrent: true, saveAvailable: true, sale: SALE_ON, ...over },
});

describe("VoucherBlikSettings", () => {
  it("polityka nieopublikowana: komunikat, pola wyłączone", async () => {
    stubFetch(200, { success: true, data: { blikPhone: null, blikConsentAt: null, blikConsentVersion: null, consentCurrent: false, saveAvailable: false, sale: SALE_OFF } });
    render(<VoucherBlikSettings />);
    expect(await screen.findByTestId("voucher-blik-closed")).toBeInTheDocument();
    expect(screen.getByLabelText("Numer telefonu BLIK")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Zapisz numer" })).toBeDisabled();
  });

  it("zapis numeru z potwierdzeniem i wersją; toast bez numeru", async () => {
    stubFetch(200, { success: true, data: { blikPhone: null, consentCurrent: false, saveAvailable: true, sale: SALE_OFF } });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { blikPhone: "+48500600700", consentCurrent: true, saveAvailable: true, sale: SALE_ON } }));
    render(<VoucherBlikSettings />);
    fireEvent.change(await screen.findByLabelText("Numer telefonu BLIK"), { target: { value: "+48500600700" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Zapisz numer" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Numer BLIK do bonów zapisany."));
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ blikPhone: "+48500600700", consent: true, consentVersion: "2026-12-07" });
    expect(await screen.findByText("Sprzedaż bonów online jest włączona.")).toBeInTheDocument();
  });

  it("409 stara wersja potwierdzenia: komunikat o odświeżeniu", async () => {
    stubFetch(200, { success: true, data: { blikPhone: null, consentCurrent: false, saveAvailable: true, sale: SALE_OFF } });
    h.mutationFetch.mockResolvedValue(jsonResponse(409, { success: false, code: "BLIK_CONSENT_VERSION_STALE" }));
    render(<VoucherBlikSettings />);
    fireEvent.change(await screen.findByLabelText("Numer telefonu BLIK"), { target: { value: "+48500600700" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Zapisz numer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Odśwież stronę");
  });

  it("adres polityki ustawiony: link do polityki pod zdaniami potwierdzenia", async () => {
    h.policyHref = "/privacy";
    stubFetch(200, { success: true, data: { blikPhone: null, consentCurrent: false, saveAvailable: true, sale: SALE_OFF } });
    render(<VoucherBlikSettings />);
    const link = await screen.findByRole("link", { name: "Polityka prywatności" });
    expect(link).toHaveAttribute("href", "/privacy");
    const card = screen.getByTestId("voucher-blik-settings");
    const list = card.querySelector("ul");
    expect(list).not.toBeNull();
    // Link stoi za listą zdań potwierdzenia, przed polem numeru.
    expect(list!.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(screen.getByLabelText("Numer telefonu BLIK")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("adres polityki null: bez linku do polityki, zdania potwierdzenia widoczne", async () => {
    h.policyHref = null;
    stubFetch(200, { success: true, data: { blikPhone: null, consentCurrent: false, saveAvailable: false, sale: SALE_OFF } });
    render(<VoucherBlikSettings />);
    expect(await screen.findByTestId("voucher-blik-closed")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Polityka prywatności" })).not.toBeInTheDocument();
    expect(screen.getByText(/Zobaczy go każda osoba, która złoży zamówienie bonu/)).toBeInTheDocument();
  });

  it("błąd wczytania: bez linku do polityki", async () => {
    h.policyHref = "/privacy";
    stubFetch(500, { success: false });
    render(<VoucherBlikSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się pobrać ustawień sprzedaży bonów.");
    expect(screen.queryByRole("link", { name: "Polityka prywatności" })).not.toBeInTheDocument();
  });

  it("błąd wczytania", async () => {
    stubFetch(500, { success: false });
    render(<VoucherBlikSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się pobrać ustawień sprzedaży bonów.");
  });
});

describe("VoucherBlikSettings: lista warunków sprzedaży online", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["blik", "Przejdź do numeru BLIK", "#voucher-blik-phone"],
    ["privacy_notice", "Uzupełnij w Dane salonu", "/dashboard/settings/salon#salon-privacy-notice-url"],
    ["active_offer", "Przejdź do oferty bonów", "#oferta-bonow"],
    ["seller_data", "Uzupełnij w Dane salonu", "/dashboard/settings/salon"],
  ])("brak %s: pozycja z linkiem do uzupełnienia, bez „włączona” i bez linku Kup bon", async (key, linkText, href) => {
    stubFetch(200, settingsData({ sale: { ...SALE_ON, enabled: false, missing: [key], sellerFields: key === "seller_data" ? ["nip"] : [] } }));
    render(<VoucherBlikSettings />);
    const item = await screen.findByTestId(`voucher-sale-req-${key}`);
    expect(item).toHaveAttribute("data-done", "false");
    expect(within(item).getByRole("link", { name: linkText })).toHaveAttribute("href", href);
    expect(screen.getByTestId("voucher-sale-status")).toHaveTextContent("Sprzedaż bonów online jest wyłączona.");
    expect(screen.queryByText("Sprzedaż bonów online jest włączona.")).not.toBeInTheDocument();
    expect(screen.queryByTestId("voucher-sale-link")).not.toBeInTheDocument();
    // Pozostałe warunki odhaczone, bez linków.
    for (const other of ["blik", "privacy_notice", "active_offer", "seller_data"].filter((k) => k !== key)) {
      const done = screen.getByTestId(`voucher-sale-req-${other}`);
      expect(done).toHaveAttribute("data-done", "true");
      expect(within(done).queryByRole("link")).not.toBeInTheDocument();
    }
  });

  it("dane sprzedawcy: brakujące pola wypisane", async () => {
    stubFetch(200, settingsData({ sale: SALE_OFF }));
    render(<VoucherBlikSettings />);
    expect(await screen.findByTestId("voucher-sale-req-seller_data")).toHaveTextContent("Brakuje: adres, NIP.");
  });

  it("brak pełnej nazwy firmy: baner z linkiem do pola w Dane salonu i pozycja na liście", async () => {
    stubFetch(200, settingsData({ sale: { ...SALE_ON, enabled: false, missing: ["seller_data"], sellerFields: ["legalName"] } }));
    render(<VoucherBlikSettings />);
    const banner = await screen.findByTestId("voucher-legal-name-banner");
    expect(banner).toHaveTextContent("Uzupełnij pełną nazwę firmy, aby wznowić sprzedaż bonów.");
    expect(within(banner).getByRole("link", { name: "Uzupełnij w Dane salonu" })).toHaveAttribute(
      "href",
      "/dashboard/settings/salon#salon-legal-name"
    );
    expect(screen.getByTestId("voucher-sale-req-seller_data")).toHaveTextContent("Brakuje: pełna nazwa firmy.");
    expect(screen.queryByTestId("voucher-sale-link")).not.toBeInTheDocument();
  });

  it("inne braki danych sprzedawcy albo komplet: bez banera nazwy firmy", async () => {
    stubFetch(200, settingsData({ sale: SALE_OFF }));
    const { unmount } = render(<VoucherBlikSettings />);
    await screen.findByTestId("voucher-sale-checklist");
    expect(screen.queryByTestId("voucher-legal-name-banner")).not.toBeInTheDocument();
    unmount();
    stubFetch(200, settingsData());
    render(<VoucherBlikSettings />);
    await screen.findByTestId("voucher-sale-checklist");
    expect(screen.queryByTestId("voucher-legal-name-banner")).not.toBeInTheDocument();
  });

  it("numer zapisany, ale potwierdzony w starej wersji: prośba o ponowne potwierdzenie", async () => {
    stubFetch(200, settingsData({ consentCurrent: false, sale: { ...SALE_ON, enabled: false, missing: ["blik"] } }));
    render(<VoucherBlikSettings />);
    expect(await screen.findByTestId("voucher-sale-req-blik")).toHaveTextContent("Potwierdź numer ponownie.");
  });

  it("komplet: „włączona”, link Kup bon z adresem publicznym i kopiowanie", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    stubFetch(200, settingsData());
    render(<VoucherBlikSettings />);
    expect(await screen.findByTestId("voucher-sale-status")).toHaveTextContent("Sprzedaż bonów online jest włączona.");
    const url = `https://app.example.invalid${SALE_PATH}`;
    expect(screen.getByLabelText("Link „Kup bon” do udostępnienia")).toHaveValue(url);
    fireEvent.click(screen.getByRole("button", { name: "Kopiuj" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
    expect(toast.success).toHaveBeenCalledWith("Skopiowano");
    for (const key of ["blik", "privacy_notice", "active_offer", "seller_data"]) {
      expect(screen.getByTestId(`voucher-sale-req-${key}`)).toHaveAttribute("data-done", "true");
    }
  });

  it("kopiowanie bez schowka: komunikat o ręcznym skopiowaniu", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    stubFetch(200, settingsData());
    render(<VoucherBlikSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Kopiuj" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się skopiować. Link jest zaznaczony, skopiuj go ręcznie."));
  });

  it("brak adresu publicznego: komunikat zamiast linku", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    stubFetch(200, settingsData());
    render(<VoucherBlikSettings />);
    expect(await screen.findByText(/Link do wizytówki jest teraz niedostępny/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kopiuj" })).not.toBeInTheDocument();
  });

  it("tryb tylko do odczytu: blokada z linkiem do subskrypcji, bez „włączona”", async () => {
    stubFetch(200, settingsData({ sale: { ...SALE_ON, enabled: false, blockedBy: "read_only" } }));
    render(<VoucherBlikSettings />);
    const blocked = await screen.findByTestId("voucher-sale-blocked");
    expect(blocked).toHaveTextContent("dostęp tylko do odczytu");
    expect(within(blocked).getByRole("link", { name: "Przejdź do subskrypcji" })).toHaveAttribute("href", "/dashboard/subscription");
    expect(screen.queryByTestId("voucher-sale-link")).not.toBeInTheDocument();
  });
});
