/**
 * „Mam bon” na stronie rezerwacji: pole tylko przy włączonym module, kod tylko w ciele POST,
 * saldo podane brutto, ważność, stan i podpowiedź; błędy (404, 429, sieć). Dane fikcyjne.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoucherBalanceCheck, type VoucherBalanceView } from "@/components/vouchers/voucher-balance-check";

const h = vi.hoisted(() => ({ mutationFetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: h.mutationFetch }));

const SALON = "33333333-3333-4333-8333-333333333333";
const CODE = "ABCD-EFGH-JKLM-NPQR";
const VOUCHER: VoucherBalanceView = {
  title: "Bon 200 zł",
  kind: "amount",
  serviceName: null,
  status: "active",
  balanceGr: 15000,
  validUntil: "2027-12-07T10:00:00.000Z",
};

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ");

function mockAvailability(available: boolean | "error") {
  const fetchMock = vi.fn(async () =>
    available === "error" ? jsonResponse(500, { success: false }) : jsonResponse(200, { success: true, data: { available } })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function openAndCheck(code = CODE) {
  fireEvent.click(await screen.findByRole("button", { name: "Mam bon podarunkowy" }));
  fireEvent.change(screen.getByLabelText("Kod bonu"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "Sprawdź saldo" }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("VoucherBalanceCheck", () => {
  it("moduł wyłączony albo błąd odpowiedzi → nic nie renderuje", async () => {
    for (const state of [false, "error"] as const) {
      const fetchMock = mockAvailability(state);
      const { container, unmount } = render(<VoucherBalanceCheck salonId={SALON} />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("aktywny bon: saldo brutto, ważność, podpowiedź; kod tylko w ciele POST", async () => {
    const fetchMock = mockAvailability(true);
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(200, { success: true, data: { voucher: VOUCHER, usable: true } }));
    render(<VoucherBalanceCheck salonId={SALON} />);
    await openAndCheck();

    const result = await screen.findByTestId("voucher-balance-result");
    expect(norm(result.textContent)).toContain("Saldo: 150,00 zł brutto");
    expect(norm(result.textContent)).toContain("Ważny do: 7 grudnia 2027");
    expect(norm(result.textContent)).toContain("Bon działa w tym salonie");
    expect(h.mutationFetch).toHaveBeenCalledWith(`/api/salons/${SALON}/vouchers/check`, expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ code: CODE });
    for (const call of [...h.mutationFetch.mock.calls, ...fetchMock.mock.calls]) {
      expect(String(call[0])).not.toContain("ABCD");
    }
  });

  it("bon na usługę po terminie: nazwa usługi, stan i podpowiedź o kontakcie z salonem", async () => {
    mockAvailability(true);
    h.mutationFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        success: true,
        data: { voucher: { ...VOUCHER, kind: "service", serviceName: "Strzyżenie", status: "expired" }, usable: false },
      })
    );
    render(<VoucherBalanceCheck salonId={SALON} />);
    await openAndCheck();
    const text = norm((await screen.findByTestId("voucher-balance-result")).textContent);
    expect(text).toContain("Usługa: Strzyżenie");
    expect(text).toContain("Po terminie");
    expect(text).toContain("skontaktuj się z salonem");
  });

  it.each([
    [404, { success: false, error: "Nie znaleziono bonu o tym kodzie w tym salonie." }, "Nie znaleziono bonu"],
    [429, { success: false, error: "Za dużo prób sprawdzenia bonu." }, "Za dużo prób"],
    [400, { success: false, details: { code: "To nie jest kod bonu." } }, "To nie jest kod bonu."],
    [500, null, "Nie udało się sprawdzić bonu"],
  ])("%i: komunikat błędu bez wyniku", async (status, body, message) => {
    mockAvailability(true);
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(status, body));
    render(<VoucherBalanceCheck salonId={SALON} />);
    await openAndCheck();
    expect(await screen.findByTestId("voucher-balance-error")).toHaveTextContent(message);
    expect(screen.queryByTestId("voucher-balance-result")).toBeNull();
  });

  it("błąd sieci: komunikat o połączeniu", async () => {
    mockAvailability(true);
    h.mutationFetch.mockRejectedValueOnce(new TypeError("offline"));
    render(<VoucherBalanceCheck salonId={SALON} />);
    await openAndCheck();
    expect(await screen.findByTestId("voucher-balance-error")).toHaveTextContent("Brak połączenia");
  });

  it("pusty kod: przycisk wyłączony, bez żądania", async () => {
    mockAvailability(true);
    render(<VoucherBalanceCheck salonId={SALON} />);
    fireEvent.click(await screen.findByRole("button", { name: "Mam bon podarunkowy" }));
    expect(screen.getByRole("button", { name: "Sprawdź saldo" })).toBeDisabled();
    expect(h.mutationFetch).not.toHaveBeenCalled();
  });
});
