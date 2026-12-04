/**
 * Zakładanie salonu (CreateSalonPrompt) z planem wybranym przy rejestracji.
 *
 * Wcześniej właściciel wybierał plan dwa razy: w kroku 1 rejestracji i znowu
 * w tym oknie. Teraz plan z rejestracji przychodzi w adresie panelu
 * (`/dashboard?plan=<slug>`, src/lib/registration-plan.ts): okno pokazuje go
 * jako wybrany, bez kart, z przyciskiem „Zmień plan”. Bez parametru albo
 * z planem spoza sprzedaży okno pokazuje karty jak dotąd.
 * Atrapy: `mutationFetch` i `next/navigation` (parametry adresu per test).
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateSalonPrompt } from "@/components/dashboard/create-salon-prompt";
import { mutationFetch } from "@/lib/api-client";

const address = vi.hoisted(() => ({ search: "" }));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(async () => ({ json: async () => ({ success: true }) })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(address.search),
}));

beforeEach(() => {
  address.search = "";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const CREATE_BUTTON = /Utwórz salon z/;
const SUMMARY = "registration-plan-summary";

function renderPrompt(search: string) {
  address.search = search;
  const onCreated = vi.fn();
  render(<CreateSalonPrompt legalForm={null} onCreated={onCreated} />);
  return { onCreated, user: userEvent.setup() };
}

function sentPlanSlug(): unknown {
  const options = vi.mocked(mutationFetch).mock.calls[0]?.[1];
  return (JSON.parse(String(options?.body)) as Record<string, unknown>).planSlug;
}

describe("plan z rejestracji w adresie", () => {
  it("?plan=pro: podsumowanie planu Pro zamiast kart, bez pytania o plan w podtytule", () => {
    renderPrompt("?plan=pro");

    const summary = screen.getByTestId(SUMMARY);
    expect(summary).toHaveTextContent("Plan wybrany przy rejestracji");
    expect(summary).toHaveTextContent("Pro");
    expect(screen.queryByRole("button", { name: /^Basic/ })).toBeNull();
    expect(screen.queryByText(/Wybierz plan/)).toBeNull();
    expect(screen.getByText("Rozpocznij 14-dniowy okres próbny")).toBeInTheDocument();
  });

  it("?plan=pro: po wpisaniu nazwy przycisk aktywny bez klikania karty, żądanie z planSlug pro", async () => {
    const { user, onCreated } = renderPrompt("?plan=pro");

    await user.type(screen.getByLabelText("Nazwa salonu"), "Studio Anny");
    const create = screen.getByRole("button", { name: CREATE_BUTTON });
    expect(create).toBeEnabled();
    await user.click(create);

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(mutationFetch).toHaveBeenCalledTimes(1);
    expect(sentPlanSlug()).toBe("pro");
  });

  it("?plan=basic, „Zmień plan”: karty wracają, wybór Pro trafia do żądania", async () => {
    const { user, onCreated } = renderPrompt("?plan=basic");

    expect(screen.getByTestId(SUMMARY)).toHaveTextContent("Basic");
    await user.click(screen.getByRole("button", { name: "Zmień plan" }));

    expect(screen.queryByTestId(SUMMARY)).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Pro/ }));
    await user.type(screen.getByLabelText("Nazwa salonu"), "Studio Anny");
    await user.click(screen.getByRole("button", { name: CREATE_BUTTON }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(sentPlanSlug()).toBe("pro");
  });
});

describe("bez planu z rejestracji", () => {
  it.each([
    ["brak parametru", ""],
    ["plan spoza sprzedaży", "?plan=gold"],
    ["wielkie litery", "?plan=PRO"],
  ])("%s: karty planów, bez podsumowania, przycisk nieaktywny do wyboru karty", async (_label, search) => {
    const { user } = renderPrompt(search);

    expect(screen.queryByTestId(SUMMARY)).toBeNull();
    expect(screen.getByRole("button", { name: /^Basic/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Pro/ })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Nazwa salonu"), "Studio Anny");
    expect(screen.getByRole("button", { name: CREATE_BUTTON })).toBeDisabled();
  });
});
