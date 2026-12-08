/**
 * Ustawienia → Dane salonu: pole „Pełna nazwa firmy” (`settingsJson.sellerLegalName`, decyzja CRCO).
 * Pole stoi nad NIP, wczytuje wartość z GET /api/salons/mine, waliduje tą samą regułą co API
 * (`isValidSalonLegalName`) przed wysłaniem i wysyła nazwę po obcięciu albo null.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SalonSettingsPage from "@/app/dashboard/settings/salon/page";
import { mutationFetch } from "@/lib/api-client";
import {
  SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE,
  SALON_SELLER_LEGAL_NAME_MAX_LENGTH,
} from "@/lib/salon-seller-legal-name";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Stała referencja sesji: nowy obiekt przy każdym renderze odpalałby pobranie salonu od nowa.
const SESSION = { data: { user: { id: "user-1" } }, isPending: false };
vi.mock("@/lib/auth-client", () => ({
  useSession: () => SESSION,
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

vi.mock("@/components/settings/no-show-auto-block-card", () => ({
  NoShowAutoBlockCard: () => <div data-testid="stub-no-show" />,
}));

vi.mock("@/components/dashboard/back-link", () => ({
  BACK_TARGETS: { settings: { href: "/dashboard/settings", label: "Ustawienia" } },
  BackLink: () => null,
}));

const LABEL = "Pełna nazwa firmy (jak w CEIDG albo KRS)";
const SALON = {
  id: "salon-1",
  name: "Studio Ania",
  phone: null,
  email: null,
  address: null,
  industryType: null,
  nip: null,
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

async function renderPage(salon: Record<string, unknown> = SALON) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({ success: true, salon })),
  );
  render(<SalonSettingsPage />);
  return (await screen.findByLabelText(LABEL)) as HTMLInputElement;
}

async function save() {
  await userEvent.setup().click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));
}

function sentBody(): Record<string, unknown> {
  const [, init] = vi.mocked(mutationFetch).mock.calls[0]!;
  return JSON.parse((init as RequestInit).body as string);
}

describe("Dane salonu: pełna nazwa firmy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("pole stoi nad NIP, ma podpowiedź z przykładami i limit 200 znaków", async () => {
    const input = await renderPage();
    const nip = screen.getByLabelText("NIP");
    expect(input.compareDocumentPosition(nip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.maxLength).toBe(SALON_SELLER_LEGAL_NAME_MAX_LENGTH);
    const help = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(help?.textContent).toContain("Anna Kowalska Studio Ania");
    expect(help?.textContent).toContain("sp. z o.o.");
    expect(help?.textContent).toContain("trafia na bony i do informacji o danych klientów");
  });

  it("pole puste, gdy salon nie ma nazwy firmy (bez podstawiania nazwy salonu)", async () => {
    const input = await renderPage();
    expect(input.value).toBe("");
  });

  it("wczytuje zapisaną nazwę firmy", async () => {
    const input = await renderPage({ ...SALON, sellerLegalName: "Anna Kowalska Studio Ania" });
    expect(input.value).toBe("Anna Kowalska Studio Ania");
  });

  it("poprawna nazwa: PUT z nazwą po obcięciu, pole dostaje wartość z serwera", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({ success: true, data: { ...SALON, sellerLegalName: "Anna Kowalska Studio Ania" } }),
    );
    const input = await renderPage();
    fireEvent.change(input, { target: { value: "  Anna Kowalska Studio Ania  " } });
    await save();

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody().sellerLegalName).toBe("Anna Kowalska Studio Ania");
    await waitFor(() => expect(input.value).toBe("Anna Kowalska Studio Ania"));
    expect(toast.success).toHaveBeenCalledWith("Dane salonu zapisane!");
  });

  it("puste pole: PUT z null (usunięcie)", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(jsonResponse({ success: true, data: { ...SALON, sellerLegalName: null } }));
    const input = await renderPage({ ...SALON, sellerLegalName: "Anna Kowalska Studio Ania" });
    fireEvent.change(input, { target: { value: "   " } });
    await save();

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody().sellerLegalName).toBeNull();
  });

  it("nazwa bez zmian: PUT bez pola (zapis nie nadpisuje nazwy firmy)", async () => {
    // Kształt jak z route.ts: bez klucza sellerLegalName, gdy wołający go nie wysłał.
    vi.mocked(mutationFetch).mockResolvedValue(jsonResponse({ success: true, data: { ...SALON } }));
    await renderPage({ ...SALON, sellerLegalName: "Anna Kowalska Studio Ania" });
    await save();

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("sellerLegalName");
  });

  it("zapis bez zmiany nazwy (odpowiedź bez klucza): pole zachowuje wartość i kolejny zapis jej nie wysyła", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(jsonResponse({ success: true, data: { ...SALON } }));
    const input = await renderPage({ ...SALON, sellerLegalName: "Anna Kowalska Studio Ania" });
    await save();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Dane salonu zapisane!"));
    expect(input.value).toBe("Anna Kowalska Studio Ania");

    await save();
    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(2));
    const [, init] = vi.mocked(mutationFetch).mock.calls[1]!;
    expect(JSON.parse((init as RequestInit).body as string)).not.toHaveProperty("sellerLegalName");
  });

  it("salon bez nazwy firmy i puste pole: PUT bez pola", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(jsonResponse({ success: true, data: { ...SALON, sellerLegalName: null } }));
    await renderPage();
    await save();

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("sellerLegalName");
  });

  it.each([
    ["za krótka", "AB"],
    ["bez litery", "12345"],
    ["za długa", "A".repeat(201)],
  ])("%s: bez zapisu, polski komunikat", async (_label, value) => {
    const input = await renderPage();
    fireEvent.change(input, { target: { value } });
    await save();

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE);
  });

  it("400 z details.sellerLegalName pokazuje komunikat pola", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse(
        { success: false, error: "Validation failed", details: { sellerLegalName: SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE } },
        400,
      ),
    );
    const input = await renderPage();
    fireEvent.change(input, { target: { value: "Anna Kowalska" } });
    await save();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE));
    expect(toast.error).not.toHaveBeenCalledWith("Validation failed");
  });
});
