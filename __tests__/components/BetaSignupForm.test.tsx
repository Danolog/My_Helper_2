/**
 * Strona `/beta` i formularz zapisu salonu do bety.
 *
 * - zgoda domyślnie niezaznaczona, przycisk wyłączony bez zgody; wysłanie
 *   formularza bez zgody (Enter) pokazuje błąd i nie woła serwera;
 * - pełny tekst zgody przy polu wyboru, link do informacji o danych;
 * - wysyłka przez `mutationFetch` (nagłówek CSRF) z `consent: true`;
 * - po 200 podziękowanie, po błędzie tekst z odpowiedzi albo ogólny.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BETA_SIGNUP_CONSENT_REQUIRED,
  BETA_SIGNUP_GENERIC_ERROR,
  BETA_SIGNUP_SUCCESS,
  BetaSignupForm,
} from "@/app/(site)/beta/_components/BetaSignupForm";
import BetaSignupPage, { metadata } from "@/app/(site)/beta/page";
import { BETA_CONSENT_TEXT, BETA_CONSENT_VERSION, BETA_PRIVACY_HREF } from "@/lib/beta-signup";

/** Zgoda Z2 dosłownie (decyzja 10.12.2026): zmiana tekstu wymaga nowej wersji i zmiany tego testu. */
const Z2_TEXT =
  "Zgadzam się, żeby AMD Dariusz Gradzik (MyHelper) wysłał na podany adres e-mail zaproszenie do pilotażu MyHelper i wiadomości o tym pilotażu; zgodę mogę w każdej chwili wycofać, odpisując NIE.";

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  document.cookie = "csrf-token=token-testowy; path=/";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  document.cookie = "csrf-token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const submitButton = () => screen.getByRole("button", { name: "Zgłaszam salon do pilotażu" });
const consentBox = () => screen.getByRole("checkbox", { name: BETA_CONSENT_TEXT });

async function fillFields(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Nazwa salonu"), "Studio Ania");
  await user.type(screen.getByLabelText("Miejscowość"), "Szczecin");
  await user.type(screen.getByLabelText("Adres e-mail"), "ania@example.com");
  await user.type(screen.getByLabelText("Krótka wiadomość (opcjonalnie)"), "Dwa stanowiska");
}

describe("strona /beta", () => {
  it("nagłówek, metadane i formularz", () => {
    render(<BetaSignupPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Pilotaż MyHelper dla salonów" })).toBeTruthy();
    expect(String(metadata.title)).toBe("Pilotaż MyHelper dla salonów");
    expect(screen.getByRole("form", { name: "Zgłoszenie salonu do pilotażu" })).toBeTruthy();
  });
});

describe("oferta pilotażu i zgoda Z2", () => {
  it("strona opisuje ofertę pilotażu, bez wzmianek o bezpłatnych testach", () => {
    const { container } = render(<BetaSignupPage />);
    const text = container.textContent ?? "";
    expect(text).toContain("etapu pilotażowego wprowadzania MyHelper na rynek");
    expect(text).toContain("2 miesiące korzystania z MyHelper gratis");
    expect(text).toContain("6 miesięcy z rabatem 50%");
    expect(text).toContain("krótką opinię co dwa tygodnie");
    const all = `${text} ${String(metadata.title)} ${String(metadata.description)}`;
    expect(all).not.toMatch(/bezpłatn|60 dni|tester|testów|testy/i);
  });

  it("tekst zgody przy polu wyboru to dosłownie Z2, wersja Z2", () => {
    expect(BETA_CONSENT_TEXT).toBe(Z2_TEXT);
    expect(BETA_CONSENT_VERSION).toBe("Z2");
    render(<BetaSignupForm />);
    expect(screen.getByRole("checkbox", { name: Z2_TEXT })).toBeTruthy();
  });
});

describe("BetaSignupForm", () => {
  it("zgoda niezaznaczona, przycisk wyłączony; pełny tekst zgody i link do informacji o danych", () => {
    render(<BetaSignupForm />);
    expect((consentBox() as HTMLInputElement).checked).toBe(false);
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(BETA_CONSENT_TEXT)).toBeTruthy();
    const link = screen.getByRole("link", { name: "polityka prywatności" });
    expect(link.getAttribute("href")).toBe(BETA_PRIVACY_HREF);
    expect(link.closest("p")?.textContent).toBe("Informacje o danych: polityka prywatności");
  });

  it("wypełnione pola bez zgody: przycisk dalej wyłączony", async () => {
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await fillFields(user);
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("wysłanie formularza bez zgody (np. Enter): błąd, bez zapytania do serwera", async () => {
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await fillFields(user);
    fireEvent.submit(screen.getByRole("form", { name: "Zgłoszenie salonu do pilotażu" }));
    expect((await screen.findByTestId("beta-signup-error")).textContent).toBe(BETA_SIGNUP_CONSENT_REQUIRED);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("zgoda bez wymaganych pól: błąd, bez zapytania do serwera", async () => {
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await user.click(consentBox());
    await user.click(submitButton());
    expect(screen.getByTestId("beta-signup-error").textContent).toMatch(/nazwę salonu/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ze zgodą: wysyłka z CSRF i consent: true, potem podziękowanie", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { success: true }));
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await fillFields(user);
    await user.click(consentBox());
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false);
    await user.click(submitButton());

    expect((await screen.findByTestId("beta-signup-success")).textContent).toBe(BETA_SIGNUP_SUCCESS);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/beta-signup");
    expect(new Headers(init.headers).get("x-csrf-token")).toBe("token-testowy");
    expect(JSON.parse(String(init.body))).toEqual({
      salonName: "Studio Ania",
      city: "Szczecin",
      email: "ania@example.com",
      message: "Dwa stanowiska",
      consent: true,
      website: "",
    });
  });

  it("błąd serwera z tekstem: pokazuje tekst z odpowiedzi, formularz zostaje", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(429, { success: false, error: "Zbyt wiele zgłoszeń." }));
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await fillFields(user);
    await user.click(consentBox());
    await user.click(submitButton());
    expect((await screen.findByTestId("beta-signup-error")).textContent).toBe("Zbyt wiele zgłoszeń.");
    expect(screen.getByLabelText("Nazwa salonu")).toBeTruthy();
  });

  it("błąd sieci: tekst ogólny", async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<BetaSignupForm />);
    await fillFields(user);
    await user.click(consentBox());
    await user.click(submitButton());
    expect((await screen.findByTestId("beta-signup-error")).textContent).toBe(BETA_SIGNUP_GENERIC_ERROR);
  });
});
