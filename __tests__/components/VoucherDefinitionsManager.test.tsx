/**
 * Ustawienia → Bony podarunkowe (PR bony 1a; cena brutto wpisywana przez salon, 07.12): lista
 * definicji z ceną brutto, VAT i netto,
 * stany ładowania i błędu, formularz z podglądem ceny i walidacją, dodawanie, wyłączanie.
 * Sieć: atrapa fetch (odczyty) i mutationFetch (zapisy). Dane fikcyjne.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VoucherDefinitionsManager,
  voucherFormError,
  type VoucherDefinitionView,
} from "@/components/vouchers/voucher-definitions-manager";

const h = vi.hoisted(() => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: h.mutationFetch }));

const DEF: VoucherDefinitionView = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "amount",
  serviceId: null,
  serviceName: null,
  name: "Bon 200 zł",
  grossAmountGr: 20000,
  vatRate: "23",
  validityMonths: 12,
  isActive: true,
  price: { netGr: 16260, vatGr: 3740, grossGr: 20000 },
};

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

/** Atrapa odczytów: lista bonów i usług salonu. */
function mockReads(defs: unknown, defsStatus = 200) {
  const fetchMock = vi.fn(async (url: string) =>
    String(url).startsWith("/api/vouchers/definitions")
      ? jsonResponse(defsStatus, defs)
      : jsonResponse(200, { success: true, data: [{ id: "svc-1", name: "Strzyżenie" }] })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VoucherDefinitionsManager", () => {
  it("lista: nazwa, rodzaj, brutto z VAT i netto, stawka i ważność", async () => {
    mockReads({ success: true, data: [DEF] });
    render(<VoucherDefinitionsManager />);

    expect(await screen.findByText("Bon 200 zł")).toBeInTheDocument();
    expect(screen.getByText("Na kwotę")).toBeInTheDocument();
    const price = norm(screen.getByTestId(`price-${DEF.id}`).textContent);
    expect(price).toBe("Brutto 200,00 zł, w tym VAT 37,40 zł (netto 162,60 zł)");
    expect(screen.getByText(/ważny 12 mies\./)).toBeInTheDocument();
  });

  it("pusta oferta: zachęta do dodania bonu", async () => {
    mockReads({ success: true, data: [] });
    render(<VoucherDefinitionsManager />);
    expect(await screen.findByText(/Nie masz jeszcze bonów/)).toBeInTheDocument();
  });

  it("błąd wczytania: komunikat i ponowna próba", async () => {
    const fetchMock = mockReads({ success: false, error: "x" }, 500);
    render(<VoucherDefinitionsManager />);
    expect(await screen.findByText("Nie udało się wczytać bonów.")).toBeInTheDocument();

    fetchMock.mockImplementation(async (url: string) =>
      String(url).startsWith("/api/vouchers") ? jsonResponse(200, { success: true, data: [DEF] }) : jsonResponse(200, { success: true, data: [] })
    );
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(await screen.findByText("Bon 200 zł")).toBeInTheDocument();
  });

  it("dodawanie: okrągła cena brutto 500 zł, podgląd VAT i netto, POST z brutto w groszach; nowy bon na liście", async () => {
    mockReads({ success: true, data: [] });
    const created = { ...DEF, id: "22222222-2222-4222-8222-222222222222", name: "Bon 500 zł", grossAmountGr: 50000, price: { netGr: 40650, vatGr: 9350, grossGr: 50000 } };
    h.mutationFetch.mockResolvedValue(jsonResponse(201, { success: true, data: created }));
    render(<VoucherDefinitionsManager />);

    fireEvent.click(await screen.findByRole("button", { name: /Dodaj bon/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Nazwa bonu"), { target: { value: "  Bon 500 zł " } });
    fireEvent.change(within(dialog).getByLabelText("Cena brutto (zł)"), { target: { value: "500" } });
    expect(norm(within(dialog).getByTestId("voucher-price-preview").textContent)).toBe(
      "Brutto 500,00 zł, w tym VAT 93,50 zł (netto 406,50 zł)"
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Zapisz bon" }));
    await waitFor(() => expect(h.mutationFetch).toHaveBeenCalledTimes(1));
    const [url, init] = h.mutationFetch.mock.calls[0]!;
    expect(url).toBe("/api/vouchers/definitions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      kind: "amount",
      serviceId: null,
      name: "Bon 500 zł",
      grossAmountGr: 50000,
      vatRate: "23",
      validityMonths: 12,
    });
    expect(await screen.findByText("Bon 500 zł")).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Bon dodany");
  });

  it("walidacja w panelu: kwota 0 — komunikat, bez wysyłki", async () => {
    mockReads({ success: true, data: [] });
    render(<VoucherDefinitionsManager />);
    fireEvent.click(await screen.findByRole("button", { name: /Dodaj bon/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Nazwa bonu"), { target: { value: "Bon" } });
    fireEvent.change(within(dialog).getByLabelText("Cena brutto (zł)"), { target: { value: "0" } });
    expect(within(dialog).queryByTestId("voucher-price-preview")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Zapisz bon" }));
    expect(toast.error).toHaveBeenCalledWith("Podaj cenę brutto większą od zera, np. 200 albo 99,50");
    expect(h.mutationFetch).not.toHaveBeenCalled();
  });

  it("błąd zapisu z API: komunikat pola, okno zostaje", async () => {
    mockReads({ success: true, data: [] });
    h.mutationFetch.mockResolvedValue(
      jsonResponse(400, { success: false, error: "Validation failed", details: { validityMonths: "Bon musi być ważny co najmniej 12 miesięcy" } })
    );
    render(<VoucherDefinitionsManager />);
    fireEvent.click(await screen.findByRole("button", { name: /Dodaj bon/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Nazwa bonu"), { target: { value: "Bon" } });
    fireEvent.change(within(dialog).getByLabelText("Cena brutto (zł)"), { target: { value: "50" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zapisz bon" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Bon musi być ważny co najmniej 12 miesięcy"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("edycja: formularz wypełniony ceną brutto w złotych, PUT na id bonu z tą samą ceną", async () => {
    mockReads({ success: true, data: [DEF] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: DEF }));
    render(<VoucherDefinitionsManager />);
    fireEvent.click(await screen.findByRole("button", { name: "Edytuj bon „Bon 200 zł”" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Cena brutto (zł)")).toHaveValue("200,00");
    fireEvent.click(within(dialog).getByRole("button", { name: "Zapisz bon" }));
    await waitFor(() => expect(h.mutationFetch).toHaveBeenCalledTimes(1));
    expect(h.mutationFetch.mock.calls[0]![0]).toBe(`/api/vouchers/definitions/${DEF.id}`);
    expect(h.mutationFetch.mock.calls[0]![1].method).toBe("PUT");
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body).grossAmountGr).toBe(20000);
  });

  it("wyłączenie bonu: PATCH isActive=false, oznaczenie „Wyłączony”", async () => {
    mockReads({ success: true, data: [DEF] });
    h.mutationFetch.mockResolvedValue(jsonResponse(200, { success: true, data: { ...DEF, isActive: false } }));
    render(<VoucherDefinitionsManager />);
    await screen.findByText("Bon 200 zł");
    const toggle = document.getElementById(`active-${DEF.id}`)!;
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => expect(h.mutationFetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(h.mutationFetch.mock.calls[0]![1].body)).toEqual({ isActive: false });
    expect(h.mutationFetch.mock.calls[0]![1].method).toBe("PATCH");
    expect(await screen.findAllByText("Wyłączony")).not.toHaveLength(0);
  });
});

describe("voucherFormError", () => {
  const base = { kind: "amount" as const, serviceId: "", name: "Bon", grossPln: "100", vatRate: "23" as const, validityMonths: "12" };

  it("poprawny formularz: null (także cena maksymalna 100 000 zł brutto)", () => {
    expect(voucherFormError(base)).toBeNull();
    expect(voucherFormError({ ...base, grossPln: "100000" })).toBeNull();
  });

  it.each([
    [{ name: " " }, "Podaj nazwę bonu"],
    [{ kind: "service" as const }, "Wybierz usługę bonu"],
    [{ grossPln: "abc" }, "Podaj cenę brutto większą od zera, np. 200 albo 99,50"],
    [{ grossPln: "0" }, "Podaj cenę brutto większą od zera, np. 200 albo 99,50"],
    [{ grossPln: "100000,01" }, "Cena może wynosić najwyżej 100 000 zł brutto"],
    [{ validityMonths: "11" }, "Bon musi być ważny co najmniej 12 miesięcy"],
    [{ validityMonths: "12.5" }, "Bon musi być ważny co najmniej 12 miesięcy"],
    [{ validityMonths: "61" }, "Ważność najwyżej 60 miesięcy"],
  ])("%o → %s", (over, msg) => {
    expect(voucherFormError({ ...base, ...over })).toBe(msg);
  });
});