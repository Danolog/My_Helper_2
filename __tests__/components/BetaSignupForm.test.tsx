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
import { BETA_CONSENT_TEXT, BETA_PRIVACY_HREF } from "@/lib/beta-signup";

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

const submitButton = () => screen.getByRole("button", { name: "Zgłaszam salon do testów" });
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
    expect(screen.getByRole("heading", { level: 1, name: "Bezpłatne testy MyHelper dla salonów" })).toBeTruthy();
    expect(String(metadata.title)).toBe("Bezpłatne testy MyHelper dla salonów");
    expect(screen.getByRole("form", { name: "Zgłoszenie salonu do testów" })).toBeTruthy();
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
    fireEvent.submit(screen.getByRole("form", { name: "Zgłoszenie salonu do testów" }));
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
