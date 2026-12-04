/**
 * Zakładanie salonu z panelu (CreateSalonPrompt): wymagane pole „Nazwa salonu”.
 *
 * Wcześniej salon dostawał nazwę „Salon <imię i nazwisko konta>”, a z niej
 * publiczny tytuł wizytówki i adres /s/<slug>. Teraz nazwę wpisuje właściciel:
 * bez niej (po przycięciu 2–80 znaków) przycisk tworzenia jest nieaktywny, a
 * w żądaniu idzie tylko przycięta nazwa salonu, bez e-maila i imienia konta.
 * Atrapy: `mutationFetch` i `next/navigation`; pola akceptacji wyłączone
 * (`legalForm={null}`), jedna karta planu wybierana kliknięciem.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateSalonPrompt } from "@/components/dashboard/create-salon-prompt";
import { mutationFetch } from "@/lib/api-client";
import { SALON_NAME_MAX_LENGTH } from "@/lib/salon-name";

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(async () => ({ json: async () => ({ success: true }) })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  // Panel bez planu z rejestracji w adresie: okno pokazuje wybór planu.
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const CREATE_BUTTON = /Utwórz salon z/;

async function setup() {
  const user = userEvent.setup();
  const onCreated = vi.fn();
  render(<CreateSalonPrompt legalForm={null} onCreated={onCreated} />);
  await user.click(screen.getByRole("button", { name: /^Basic/ }));
  return {
    user,
    onCreated,
    nameInput: screen.getByLabelText("Nazwa salonu"),
    create: screen.getByRole("button", { name: CREATE_BUTTON }),
  };
}

function sentBody(): Record<string, unknown> {
  const options = vi.mocked(mutationFetch).mock.calls[0]?.[1];
  return JSON.parse(String(options?.body)) as Record<string, unknown>;
}

describe("CreateSalonPrompt — pole „Nazwa salonu”", () => {
  it("pole jest wymagane, puste na starcie i ma limit długości z walidacji serwera", async () => {
    const { nameInput } = await setup();

    expect(nameInput).toBeRequired();
    expect(nameInput).toHaveValue("");
    expect(nameInput).toHaveAttribute("maxLength", String(SALON_NAME_MAX_LENGTH));
  });

  it("bez nazwy przycisk tworzenia jest nieaktywny mimo wybranego planu; klik nic nie wysyła", async () => {
    const { user, create } = await setup();

    expect(create).toBeDisabled();
    await user.click(create);
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["same spacje", "    "],
    ["jeden znak po przycięciu", "  A  "],
  ])("%s: przycisk nieaktywny", async (_label, value) => {
    const { user, nameInput, create } = await setup();

    await user.type(nameInput, value);
    expect(create).toBeDisabled();
  });

  it("dwa znaki wystarczą: przycisk aktywny", async () => {
    const { user, nameInput, create } = await setup();

    await user.type(nameInput, "Ab");
    expect(create).toBeEnabled();
  });

  it("żądanie niesie przyciętą nazwę salonu, bez e-maila i imienia konta", async () => {
    const { user, nameInput, create, onCreated } = await setup();

    await user.type(nameInput, "  Pracownia Brwi Łódź  ");
    await user.click(create);

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const body = sentBody();
    expect(body).toMatchObject({ planSlug: "basic", salonName: "Pracownia Brwi Łódź" });
    expect(body).not.toHaveProperty("email");
    expect(body).not.toHaveProperty("name");
  });

  it("błąd nazwy z serwera (400): komunikat widoczny, salon nie zgłoszony jako założony", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce({
      json: async () => ({ success: false, error: "Podaj nazwę salonu (od 2 do 80 znaków)" }),
    } as unknown as Response);
    const { user, nameInput, create, onCreated } = await setup();

    await user.type(nameInput, "Studio");
    await user.click(create);

    expect(await screen.findByText("Podaj nazwę salonu (od 2 do 80 znaków)")).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
