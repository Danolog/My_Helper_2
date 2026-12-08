/**
 * Sprzedaż bonu w salonie (panel właściciela): wybór bonu z oferty, PDF do druku tylko w pamięci
 * (Blob + adres blob: zwalniany), e-mail do osoby kupującej, powtórka (replayed), klucz żądania
 * (ten sam przy ponowieniu, nowy po sprzedaży i po wyczyszczeniu), błędy po polsku, przypomnienie
 * o obowiązku informacyjnym. Sieć: atrapa fetch (oferta, ustawienia) i mutationFetch (POST
 * /api/vouchers/sell). Dane fikcyjne.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoucherSellPanel } from "@/components/vouchers/voucher-sell-panel";

const h = vi.hoisted(() => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: h.mutationFetch }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const DEF_A = "11111111-1111-4111-8111-111111111111";
const DEF_B = "22222222-2222-4222-8222-222222222222";
const DEF_OFF = "33333333-3333-4333-8333-333333333333";
const VOUCHER_ID = "66666666-6666-4666-8666-666666666666";
const PDF_BASE64 = btoa("%PDF-1.4 bon testowy KOD-TAJNY");
const SUBMIT = "Sprzedaj bon (zapłata w salonie)";

const DEFINITIONS = [
  { id: DEF_A, kind: "amount", name: "Bon 200 zł", serviceName: null, grossAmountGr: 20000, validityMonths: 12, isActive: true },
  { id: DEF_B, kind: "service", name: "Bon na masaż", serviceName: "Masaż", grossAmountGr: 15000, validityMonths: 12, isActive: true },
  { id: DEF_OFF, kind: "amount", name: "Bon wyłączony", serviceName: null, grossAmountGr: 5000, validityMonths: 12, isActive: false },
];

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const sold = (data: Record<string, unknown> = {}) =>
  jsonResponse(200, {
    success: true,
    data: {
      voucherId: VOUCHER_ID,
      status: "active",
      validUntil: "2027-12-07T10:00:00.000Z",
      paymentMarkedAt: "2026-12-07T10:00:00.000Z",
      replayed: false,
      emailSent: false,
      emailSkipReason: "not_requested",
      pdf: { fileName: "bon-podarunkowy.pdf", contentBase64: PDF_BASE64 },
      ...data,
    },
  });

let fetchMock: ReturnType<typeof vi.fn>;
let uuidCounter = 0;

function mockNetwork(missing: string[] = []) {
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).startsWith("/api/vouchers/definitions")) return jsonResponse(200, { success: true, data: DEFINITIONS });
    if (String(url).startsWith("/api/vouchers/settings")) {
      return jsonResponse(200, { success: true, data: { sale: { missing } } });
    }
    return jsonResponse(404, { success: false });
  });
  vi.stubGlobal("fetch", fetchMock);
}

const sentKeys = () =>
  h.mutationFetch.mock.calls.map((c) => ((c[1] as RequestInit).headers as Record<string, string>)["Idempotency-Key"]);
const sentBodies = () => h.mutationFetch.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string));

async function chooseDefinition(id = DEF_A) {
  await screen.findByRole("option", { name: /Bon 200 zł/ });
  fireEvent.change(screen.getByLabelText("Bon z oferty"), { target: { value: id } });
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: SUBMIT }));
}

/** Magazyn przeglądarki z zapisem wywołań (Storage.prototype w happy-dom nie da się podmienić). */
function recordingStorage() {
  const data = new Map<string, string>();
  return {
    data,
    setItem: vi.fn((k: string, v: string) => void data.set(k, String(v))),
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    removeItem: vi.fn((k: string) => void data.delete(k)),
    clear: vi.fn(() => data.clear()),
    key: vi.fn((i: number) => [...data.keys()][i] ?? null),
    get length() {
      return data.size;
    },
  };
}

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  vi.clearAllMocks();
  uuidCounter = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(
    () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, "0")}` as ReturnType<typeof crypto.randomUUID>
  );
  createObjectURL = vi.fn(() => "blob:test-pdf");
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

describe("VoucherSellPanel", () => {
  it("oferta: tylko bony włączone; przycisk zablokowany bez wybranego bonu", async () => {
    mockNetwork();
    render(<VoucherSellPanel />);
    await screen.findByRole("option", { name: /Bon 200 zł · 200,00/ });
    expect(screen.getByRole("option", { name: /Bon na masaż \(Masaż\)/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Bon wyłączony/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: SUBMIT })).toBeDisabled();
  });

  it("sprzedaż bez e-maila: klucz w nagłówku, ciało, wynik z PDF; pobranie przez Blob i zwolnienie adresu", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold());
    const { unmount } = render(<VoucherSellPanel />);
    await chooseDefinition();
    fireEvent.change(screen.getByLabelText("Imię i nazwisko osoby kupującej (opcjonalnie)"), { target: { value: "Jan Kowalski" } });
    fireEvent.change(screen.getByLabelText("Imię osoby obdarowanej (opcjonalnie)"), { target: { value: "Ola" } });
    fireEvent.change(screen.getByLabelText("Dedykacja na bonie (opcjonalnie)"), { target: { value: "Wszystkiego dobrego" } });
    submit();

    const result = await screen.findByTestId("voucher-sell-result");
    expect(result).toHaveTextContent("Bon sprzedany");
    expect(result).toHaveTextContent("Aktywny");
    expect(screen.queryByTestId("voucher-sell-email-skipped")).not.toBeInTheDocument();
    expect(h.mutationFetch).toHaveBeenCalledWith("/api/vouchers/sell", expect.objectContaining({ method: "POST" }));
    expect(sentKeys()).toEqual(["00000000-0000-4000-8000-000000000001"]);
    expect(sentBodies()[0]).toEqual({
      definitionId: DEF_A,
      buyerName: "Jan Kowalski",
      buyerEmail: "",
      recipientName: "Ola",
      dedication: "Wszystkiego dobrego",
      sendEmail: false,
    });

    fireEvent.click(screen.getByRole("button", { name: "Pobierz PDF / Drukuj" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe("application/pdf");
    expect(await blob.text()).toBe("%PDF-1.4 bon testowy KOD-TAJNY");
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(document.querySelector('a[href="blob:test-pdf"]')).toBeNull();
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-pdf"), { timeout: 3000 });

    // Ponowne pobranie i odmontowanie przed upływem czasu: adres zwolniony przy odmontowaniu.
    revokeObjectURL.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Pobierz PDF / Drukuj" }));
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-pdf");
  });

  it("W-772-C: PDF z kodem nie trafia do storage, konsoli, toastów, adresu ani tytułu strony", async () => {
    mockNetwork();
    const originalLocal = Object.getOwnPropertyDescriptor(window, "localStorage");
    const originalSession = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    const local = recordingStorage();
    const session = recordingStorage();
    Object.defineProperty(window, "localStorage", { configurable: true, value: local });
    Object.defineProperty(window, "sessionStorage", { configurable: true, value: session });
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined)
    );
    h.mutationFetch.mockResolvedValueOnce(sold());
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    await screen.findByTestId("voucher-sell-result");
    fireEvent.click(screen.getByRole("button", { name: "Pobierz PDF / Drukuj" }));
    fireEvent.click(screen.getByRole("button", { name: "Sprzedaj kolejny bon" }));
    await screen.findByTestId("voucher-sell-form");

    const leaked = (value: unknown) => JSON.stringify(value ?? null).includes(PDF_BASE64);
    for (const storage of [local, session]) {
      expect(storage.setItem.mock.calls.some((c) => leaked(c))).toBe(false);
      expect([...storage.data.values()].some((v) => leaked(v))).toBe(false);
    }
    if (originalLocal) Object.defineProperty(window, "localStorage", originalLocal);
    if (originalSession) Object.defineProperty(window, "sessionStorage", originalSession);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    for (const fn of [toast.success, toast.error, toast.info, toast.warning]) {
      expect(vi.mocked(fn).mock.calls.some((c) => leaked(c))).toBe(false);
    }
    expect(window.location.href).not.toContain(PDF_BASE64);
    expect(document.title).not.toContain(PDF_BASE64);
    expect(document.body.innerHTML).not.toContain(PDF_BASE64);
    // Po „Sprzedaj kolejny bon” adres blob: zwolniony od razu.
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-pdf");
  });

  it("e-mail: wysyłka aktywna tylko z adresem; przypomnienie o danych; wynik „Bon wysłany na adres…” bez PDF", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold({ emailSent: true, emailSkipReason: null, pdf: null }));
    render(<VoucherSellPanel />);
    await chooseDefinition(DEF_B);

    const checkbox = screen.getByRole("checkbox", { name: /Wyślij bon e-mailem/ });
    expect(checkbox).toBeDisabled();
    expect(screen.queryByTestId("voucher-sell-privacy-hint")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("E-mail osoby kupującej (opcjonalnie)"), { target: { value: "osoba@example.com" } });
    expect(screen.getByTestId("voucher-sell-privacy-hint")).toHaveTextContent("Poinformuj ją, kto i w jakim celu przetwarza");
    expect(screen.queryByTestId("voucher-sell-privacy-missing")).not.toBeInTheDocument();
    expect(checkbox).toBeEnabled();
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    submit();

    expect(await screen.findByTestId("voucher-sell-email-sent")).toHaveTextContent("Bon wysłany na adres osoba@example.com.");
    expect(screen.queryByRole("button", { name: "Pobierz PDF / Drukuj" })).not.toBeInTheDocument();
    expect(sentBodies()[0]).toMatchObject({ definitionId: DEF_B, buyerEmail: "osoba@example.com", sendEmail: true });
  });

  it("wyczyszczenie e-maila odznacza wysyłkę", async () => {
    mockNetwork();
    render(<VoucherSellPanel />);
    await chooseDefinition();
    const email = screen.getByLabelText("E-mail osoby kupującej (opcjonalnie)");
    fireEvent.change(email, { target: { value: "osoba@example.com" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Wyślij bon e-mailem/ }));
    fireEvent.change(email, { target: { value: "" } });
    const checkbox = screen.getByRole("checkbox", { name: /Wyślij bon e-mailem/ });
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeDisabled();
  });

  it("salon bez adresu informacji o danych: ostrzeżenie z linkiem do Dane salonu", async () => {
    mockNetwork(["privacy_notice"]);
    render(<VoucherSellPanel />);
    await chooseDefinition();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/vouchers/settings", expect.anything()));
    fireEvent.change(screen.getByLabelText("E-mail osoby kupującej (opcjonalnie)"), { target: { value: "osoba@example.com" } });
    const warning = await screen.findByTestId("voucher-sell-privacy-missing");
    expect(warning).toHaveTextContent("e-mail z bonem pójdzie bez niej");
    expect(screen.getByRole("link", { name: "uzupełnij adres w Dane salonu" })).toHaveAttribute(
      "href",
      "/dashboard/settings/salon#salon-privacy-notice-url"
    );
  });

  it("e-mail niewysłany: powód po polsku i PDF do druku", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold({ emailSkipReason: "recipient_limit" }));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    fireEvent.change(screen.getByLabelText("E-mail osoby kupującej (opcjonalnie)"), { target: { value: "osoba@example.com" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Wyślij bon e-mailem/ }));
    submit();
    expect(await screen.findByTestId("voucher-sell-email-skipped")).toHaveTextContent(
      "E-mail z bonem nie został wysłany. Na ten adres wysłano niedawno zbyt wiele bonów."
    );
    expect(screen.getByRole("button", { name: "Pobierz PDF / Drukuj" })).toBeInTheDocument();
    expect(screen.queryByTestId("voucher-sell-email-sent")).not.toBeInTheDocument();
  });

  it("sprzedany bez PDF (błąd PDF na serwerze): podpowiedź anuluj i sprzedaj ponownie", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold({ pdf: null }));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    expect(await screen.findByTestId("voucher-sell-no-pdf")).toHaveTextContent("anuluj go w rejestrze bonów i sprzedaj ponownie");
  });

  it("powtórka (replayed): stan bonu, informacja o sprzedaży, brak PDF, droga: anuluj i sprzedaj ponownie", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold({ replayed: true, status: "cancelled", emailSkipReason: null, pdf: null }));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    const result = await screen.findByTestId("voucher-sell-result");
    expect(result).toHaveTextContent("Ten bon był już sprzedany");
    expect(result).toHaveTextContent("Anulowany");
    expect(screen.getByTestId("voucher-sell-replayed")).toHaveTextContent("PDF z kodem nie jest dostępny przy powtórce");
    expect(screen.getByTestId("voucher-sell-replayed")).toHaveTextContent("anuluj go w rejestrze bonów i sprzedaj ponownie");
    expect(screen.getByRole("link", { name: "Otwórz rejestr bonów" })).toHaveAttribute("href", "/dashboard/settings/vouchers/registry");
    expect(screen.queryByRole("button", { name: "Pobierz PDF / Drukuj" })).not.toBeInTheDocument();
  });

  it("ponowienie po 409 RETRY, 500 i braku połączenia: zawsze ten sam klucz", async () => {
    mockNetwork();
    h.mutationFetch
      .mockResolvedValueOnce(jsonResponse(409, { success: false, code: "RETRY", error: "Sprzedaż tego bonu jeszcze trwa." }))
      .mockResolvedValueOnce(jsonResponse(500, { success: false, error: "Nie udało się sprzedać bonu" }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(sold({ replayed: true, emailSkipReason: null, pdf: null }));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();

    expect(await screen.findByTestId("voucher-sell-error")).toHaveTextContent("Sprzedaż tego bonu jeszcze trwa");
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    await waitFor(() => expect(screen.getByTestId("voucher-sell-error")).toHaveTextContent("powtórka nie sprzeda drugiego bonu"));
    expect(h.mutationFetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    await waitFor(() => expect(screen.getByTestId("voucher-sell-error")).toHaveTextContent("Brak połączenia"));
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    await screen.findByTestId("voucher-sell-replayed");

    const keys = sentKeys();
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
  });

  it("nowy klucz dopiero po udanej sprzedaży (i przy „Sprzedaj kolejny bon”)", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(sold()).mockResolvedValueOnce(sold());
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    await screen.findByTestId("voucher-sell-result");
    fireEvent.click(screen.getByRole("button", { name: "Sprzedaj kolejny bon" }));
    await chooseDefinition(DEF_B);
    expect(screen.getByLabelText("Imię i nazwisko osoby kupującej (opcjonalnie)")).toHaveValue("");
    submit();
    await screen.findByTestId("voucher-sell-result");
    const [first, second] = sentKeys();
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("klucz użyty do innego bonu (409 IDEMPOTENCY_KEY_REUSED): sprzedaż zablokowana do wyczyszczenia, potem nowy klucz", async () => {
    mockNetwork();
    h.mutationFetch
      .mockResolvedValueOnce(jsonResponse(409, { success: false, code: "IDEMPOTENCY_KEY_REUSED", error: "To żądanie sprzedało już inny bon." }))
      .mockResolvedValueOnce(sold());
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    expect(await screen.findByTestId("voucher-sell-error")).toHaveTextContent("sprzedała już bon");
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: SUBMIT })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Wyczyść formularz" }));
    await chooseDefinition();
    submit();
    await screen.findByTestId("voucher-sell-result");
    const [first, second] = sentKeys();
    expect(second).not.toBe(first);
  });

  it.each([
    [400, { success: false, error: "Validation failed", details: { buyerEmail: "Podaj prawidłowy adres e-mail" } }, "Podaj prawidłowy adres e-mail", false],
    [403, { success: false, code: "SALON_READ_ONLY", error: "Salon jest w trybie tylko do odczytu." }, "Salon jest w trybie tylko do odczytu.", false],
    [404, { success: false, error: "Nie znaleziono bonu w ofercie salonu" }, "Tego bonu nie ma już w ofercie salonu", false],
    [409, { success: false, code: "VOUCHER_DEFINITION_INACTIVE", error: "Ten bon jest wyłączony ze sprzedaży." }, "Ten bon jest wyłączony ze sprzedaży.", false],
    [409, { success: false, code: "VOUCHER_SELLER_DATA_MISSING", error: "Uzupełnij dane salonu na bonie: nazwę salonu, pełną nazwę firmy, adres, NIP i e-mail (najwyżej 254 znaki)." }, "Uzupełnij dane salonu na bonie", false],
    [429, { success: false, code: "RATE_LIMITED", error: "Za dużo sprzedaży naraz. Spróbuj za chwilę." }, "Za dużo sprzedaży naraz", true],
    [500, { success: false, error: "Nie udało się sprzedać bonu" }, "Nie udało się sprzedać bonu. Spróbuj ponownie", true],
    [503, null, "Nie udało się sprzedać bonu. Spróbuj ponownie", true],
  ])("błąd %i: komunikat po polsku, ponowienie tylko gdy bezpieczne", async (status, body, text, retry) => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(status, body));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    expect(await screen.findByTestId("voucher-sell-error")).toHaveTextContent(text);
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" }) !== null).toBe(retry);
    expect(screen.queryByTestId("voucher-sell-result")).not.toBeInTheDocument();
  });

  it("404 i bon wyłączony: oferta pobrana ponownie", async () => {
    mockNetwork();
    h.mutationFetch.mockResolvedValueOnce(jsonResponse(404, { success: false, error: "Nie znaleziono bonu w ofercie salonu" }));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    const before = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith("/api/vouchers/definitions")).length;
    submit();
    await screen.findByTestId("voucher-sell-error");
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => String(c[0]).startsWith("/api/vouchers/definitions")).length).toBe(before + 1)
    );
  });

  it("przycisk zablokowany w trakcie żądania; drugie kliknięcie nie wysyła drugiej sprzedaży", async () => {
    mockNetwork();
    let resolve: (r: Response) => void = () => undefined;
    h.mutationFetch.mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    render(<VoucherSellPanel />);
    await chooseDefinition();
    submit();
    const busy = await screen.findByRole("button", { name: "Sprzedaję…" });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    fireEvent.submit(screen.getByTestId("voucher-sell-form"));
    expect(h.mutationFetch).toHaveBeenCalledTimes(1);
    await act(async () => resolve(sold()));
    await screen.findByTestId("voucher-sell-result");
  });

  it("błąd pobrania oferty: komunikat i ponowienie", async () => {
    let fail = true;
    fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith("/api/vouchers/definitions")) {
        return fail ? jsonResponse(500, { success: false }) : jsonResponse(200, { success: true, data: DEFINITIONS });
      }
      return jsonResponse(200, { success: true, data: { sale: { missing: [] } } });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<VoucherSellPanel />);
    expect(await screen.findByText(/Nie udało się pobrać oferty bonów/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    await screen.findByRole("option", { name: /Bon 200 zł/ });
  });
});
