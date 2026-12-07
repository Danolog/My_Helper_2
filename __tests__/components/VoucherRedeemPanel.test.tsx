/**
 * Realizacja bonu w panelu (PR bony, część 2): sprawdzenie kodu (saldo, ważność, stan), odmowy,
 * odjęcie kwoty (bon na kwotę z polem kwoty, bon na usługę w całości), powiązanie z dzisiejszą
 * wizytą, wyczyszczenie kodu po wykorzystaniu. Sieć: atrapa fetch (wizyty) i mutationFetch
 * (POST /api/vouchers/redeem). Dane fikcyjne.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoucherRedeemPanel, type VoucherRedeemView } from "@/components/vouchers/voucher-redeem-panel";

const h = vi.hoisted(() => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: h.mutationFetch }));

const CODE = "ABCD-EFGH-JKLM-NPQR";
const APPOINTMENT = "77777777-7777-4777-8777-777777777777";

const VOUCHER: VoucherRedeemView = {
  id: "66666666-6666-4666-8666-666666666666",
  title: "Bon 200 zł",
  kind: "amount",
  vatKind: "multi_purpose",
  serviceName: null,
  status: "active",
  initialValueGr: 20000,
  balanceGr: 15000,
  validUntil: "2027-12-07T10:00:00.000Z",
  recipientName: "Ola",
};

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const checkOk = (voucher: VoucherRedeemView, refusal: string | null = null, message: string | null = null) =>
  jsonResponse(200, { success: true, data: { voucher, redeemable: refusal === null, refusal, message } });

const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ");
const sentBodies = () => h.mutationFetch.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string));

function mockAppointments(data: unknown[] = []) {
  const fetchMock = vi.fn(async () => jsonResponse(200, { success: true, data }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function check(code = CODE) {
  fireEvent.change(screen.getByLabelText("Kod bonu"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "Sprawdź bon" }));
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VoucherRedeemPanel", () => {
  it("sprawdzenie: kod tylko w ciele POST, saldo, ważność, obdarowana; podpowiedź kwoty = saldo", async () => {
    const fetchMock = mockAppointments();
    h.mutationFetch.mockResolvedValueOnce(checkOk(VOUCHER));
    render(<VoucherRedeemPanel />);
    await check();

    const result = await screen.findByTestId("voucher-redeem-result");
    expect(norm(result.textContent)).toContain("Saldo: 150,00 zł z 200,00 zł");
    expect(norm(result.textContent)).toContain("Dla: Ola");
    expect(norm(result.textContent)).toContain("Ważny do:");
    // Bon różnego przeznaczenia: podpowiedź o kasie fiskalnej przy wykorzystaniu (Ryan, #744).
    expect(screen.getByTestId("voucher-redeem-vat-hint")).toHaveTextContent("Usługę rejestrujesz na kasie fiskalnej teraz");
    expect(screen.getByLabelText("Kwota do odjęcia (zł)")).toHaveValue("150,00");
    expect(h.mutationFetch).toHaveBeenCalledWith("/api/vouchers/redeem", expect.objectContaining({ method: "POST" }));
    expect(sentBodies()[0]).toEqual({ action: "check", code: CODE });
    // Kod nie trafia do adresu żadnego żądania.
    for (const call of [...h.mutationFetch.mock.calls, ...fetchMock.mock.calls]) {
      expect(String(call[0])).not.toContain("ABCD");
    }
  });

  it("odjęcie części salda przy wizycie: kwota w groszach, wizyta, komunikat z resztą, kod wyczyszczony", async () => {
    mockAppointments([
      { id: APPOINTMENT, startTime: "2026-12-07T09:00:00.000Z", status: "scheduled", client: { firstName: "Ewa", lastName: "Nowak" }, service: { name: "Strzyżenie" } },
      { id: "cancelled-1", startTime: "2026-12-07T10:00:00.000Z", status: "cancelled", client: null, service: null },
    ]);
    h.mutationFetch
      .mockResolvedValueOnce(checkOk(VOUCHER))
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: { voucher: { ...VOUCHER, balanceGr: 7000 }, amountGr: 8000 } }));
    render(<VoucherRedeemPanel />);
    await check();
    await screen.findByTestId("voucher-redeem-result");

    const select = screen.getByLabelText("Wizyta (opcjonalnie)");
    await waitFor(() => expect(screen.getByRole("option", { name: /Ewa Nowak · Strzyżenie/ })).toBeInTheDocument());
    expect(screen.queryByRole("option", { name: /Klient · Wizyta/ })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: APPOINTMENT } });
    fireEvent.change(screen.getByLabelText("Kwota do odjęcia (zł)"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: /Odejmij 80,00/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Zostało 70,00")));
    expect(sentBodies()[1]).toEqual({ action: "redeem", code: CODE, amountGr: 8000, appointmentId: APPOINTMENT });
    expect(screen.getByLabelText("Kod bonu")).toHaveValue("");
    expect(screen.queryByTestId("voucher-redeem-result")).not.toBeInTheDocument();
  });

  it("kwota ponad saldo albo zła: przycisk wyłączony i podpowiedź", async () => {
    mockAppointments();
    h.mutationFetch.mockResolvedValueOnce(checkOk(VOUCHER));
    render(<VoucherRedeemPanel />);
    await check();
    await screen.findByTestId("voucher-redeem-result");
    for (const value of ["150,01", "abc", "0"]) {
      fireEvent.change(screen.getByLabelText("Kwota do odjęcia (zł)"), { target: { value } });
      expect(screen.getByRole("button", { name: /Odejmij/ })).toBeDisabled();
      expect(screen.getByText(/Podaj kwotę od 0,01 zł do 150,00 zł/)).toBeInTheDocument();
    }
  });

  it("bon na usługę: bez pola kwoty, odejmuje całe saldo; ostatnie wykorzystanie → komunikat o całości", async () => {
    mockAppointments();
    const service = { ...VOUCHER, kind: "service" as const, vatKind: "single_purpose" as const, serviceName: "Masaż", balanceGr: 20000 };
    h.mutationFetch
      .mockResolvedValueOnce(checkOk(service))
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: { voucher: { ...service, balanceGr: 0, status: "used" }, amountGr: 20000 } }));
    render(<VoucherRedeemPanel />);
    await check();
    expect(await screen.findByText("Usługa: Masaż")).toBeInTheDocument();
    expect(screen.queryByLabelText("Kwota do odjęcia (zł)")).not.toBeInTheDocument();
    // Bon jednego przeznaczenia: VAT był przy sprzedaży.
    expect(screen.getByTestId("voucher-redeem-vat-hint")).toHaveTextContent("VAT od tego bonu był rozliczony przy sprzedaży");
    fireEvent.click(screen.getByRole("button", { name: /Odejmij 200,00/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("w całości wykorzystany")));
    expect(sentBodies()[1]).toMatchObject({ amountGr: 20000, appointmentId: null });
  });

  it("bon, którego nie da się wykorzystać: stan i komunikat, bez przycisku odjęcia", async () => {
    mockAppointments();
    h.mutationFetch.mockResolvedValueOnce(checkOk({ ...VOUCHER, status: "expired" }, "expired", "Bon jest po terminie ważności."));
    render(<VoucherRedeemPanel />);
    await check();
    expect(await screen.findByText("Bon jest po terminie ważności.")).toBeInTheDocument();
    expect(screen.getByText("Przeterminowany")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Odejmij/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("voucher-redeem-vat-hint")).not.toBeInTheDocument();
  });

  it("błędy: 404 (nieznany kod), 429 (limit), 409 przy odjęciu, brak sieci — komunikaty z API", async () => {
    mockAppointments();
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(404, { success: false, error: "Nie znaleziono bonu o tym kodzie w Twoim salonie" }));
    render(<VoucherRedeemPanel />);
    await check();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie znaleziono bonu o tym kodzie w Twoim salonie"));

    h.mutationFetch.mockResolvedValueOnce(jsonResponse(429, { success: false, error: "Za dużo nieudanych prób kodu." }));
    await check();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Za dużo nieudanych prób kodu."));

    h.mutationFetch.mockResolvedValueOnce(jsonResponse(400, { success: false, details: { code: "To nie jest kod bonu." } }));
    await check("zly");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("To nie jest kod bonu."));

    h.mutationFetch
      .mockResolvedValueOnce(checkOk(VOUCHER))
      .mockResolvedValueOnce(jsonResponse(409, { success: false, error: "Kwota jest wyższa niż saldo bonu." }));
    await check();
    await screen.findByTestId("voucher-redeem-result");
    fireEvent.click(screen.getByRole("button", { name: /Odejmij/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Kwota jest wyższa niż saldo bonu."));
    // Po odmowie kod zostaje (można sprawdzić ponownie).
    expect(screen.getByLabelText("Kod bonu")).toHaveValue(CODE);

    h.mutationFetch.mockRejectedValueOnce(new Error("offline"));
    await check();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Brak połączenia. Spróbuj ponownie."));
  });

  it("zmiana kodu po sprawdzeniu chowa wynik (nie odejmie z innego bonu); pusty kod — przycisk wyłączony", async () => {
    mockAppointments();
    h.mutationFetch.mockResolvedValueOnce(checkOk(VOUCHER));
    render(<VoucherRedeemPanel />);
    expect(screen.getByRole("button", { name: "Sprawdź bon" })).toBeDisabled();
    await check();
    await screen.findByTestId("voucher-redeem-result");
    fireEvent.change(screen.getByLabelText("Kod bonu"), { target: { value: "WXYZ" } });
    expect(screen.queryByTestId("voucher-redeem-result")).not.toBeInTheDocument();
  });
});
