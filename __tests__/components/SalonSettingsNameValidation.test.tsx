import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, it, expect, vi, beforeEach } from "vitest";
import SalonSettingsPage from "@/app/dashboard/settings/salon/page";
import { mutationFetch } from "@/lib/api-client";
import {
  SALON_NAME_INVALID_MESSAGE,
  SALON_NAME_MAX_LENGTH,
} from "@/lib/salon-name";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Stała referencja: strona ma useEffect zależny od `session`, a nowy obiekt przy każdym
// renderze odpalałby pobranie salonu od nowa i nadpisywał wpisaną nazwę.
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

const SALON = {
  id: "salon-1",
  name: "Salon Anna",
  phone: null,
  email: null,
  address: null,
  industryType: null,
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

async function renderPage() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({ success: true, salon: SALON })),
  );
  render(<SalonSettingsPage />);
  return (await screen.findByLabelText("Nazwa salonu *")) as HTMLInputElement;
}

async function setName(input: HTMLInputElement, value: string) {
  // fireEvent.change ustawia wartość wprost i omija maxLength (user.paste/type
  // obcinałyby 81 znaków do 80), więc test sprawdza walidację przy zapisie.
  fireEvent.change(input, { target: { value } });
  return userEvent.setup();
}

describe("Ustawienia salonu: reguła nazwy 2–80", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("pole nazwy ma limit SALON_NAME_MAX_LENGTH", async () => {
    const input = await renderPage();
    expect(input.maxLength).toBe(SALON_NAME_MAX_LENGTH);
  });

  it.each([
    ["1 znak", "A"],
    ["81 znaków", "a".repeat(81)],
    ["same spacje", "   "],
  ])("nazwa: %s nie wysyła zapisu i pokazuje polski komunikat", async (_label, value) => {
    const input = await renderPage();
    const user = await setName(input, value);
    await user.click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(SALON_NAME_INVALID_MESSAGE);
  });

  it("poprawny zapis wysyła PUT z przyciętą nazwą", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({ success: true, data: { ...SALON, name: "Nowa nazwa" } }),
    );
    const input = await renderPage();
    const user = await setName(input, "  Nowa nazwa  ");
    await user.click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    const [url, init] = vi.mocked(mutationFetch).mock.calls[0]!;
    expect(url).toBe("/api/salons/salon-1");
    expect(JSON.parse((init as RequestInit).body as string).name).toBe("Nowa nazwa");
    expect(toast.success).toHaveBeenCalledWith("Dane salonu zapisane!");
  });

  it("400 z details.name pokazuje komunikat pola, nie „Validation failed”", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse(
        {
          success: false,
          error: "Validation failed",
          details: { name: SALON_NAME_INVALID_MESSAGE },
        },
        400,
      ),
    );
    const input = await renderPage();
    const user = userEvent.setup();
    await user.click(input);
    await user.keyboard("x");
    await user.click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(SALON_NAME_INVALID_MESSAGE),
    );
    expect(toast.error).not.toHaveBeenCalledWith("Validation failed");
  });

  it("400 bez details.name pokazuje data.error", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({ success: false, error: "Validation failed", details: { phone: "zły" } }, 400),
    );
    const input = await renderPage();
    const user = userEvent.setup();
    await user.click(input);
    await user.keyboard("x");
    await user.click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Validation failed"));
  });
});
