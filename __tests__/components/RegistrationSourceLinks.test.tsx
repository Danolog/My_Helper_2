/**
 * Parametry źródła rejestracji w adresach (spec kreatora 7.1): „Wyślij
 * ponownie” po rejestracji właściciela (`StepConfirmation`) i odnośnik do
 * rejestracji ze stron wejścia (`RegisterLink`). Tylko odczyt adresu strony,
 * bez zapisu w urządzeniu; wynik zawsze ścieżką względną.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepConfirmation } from "@/components/auth/_components/StepConfirmation";
import { RegisterLink } from "@/components/auth/register-link";

const sendVerificationEmail = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/auth-client", () => ({ sendVerificationEmail }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("StepConfirmation — „Wyślij ponownie”", () => {
  it("callbackURL /dashboard z przefiltrowanymi parametrami z adresu /register", async () => {
    window.history.replaceState(null, "", "/register?ref=partner-anna&utm_source=fb&email=a%40b.pl");
    const user = userEvent.setup();
    render(<StepConfirmation email="anna@example.com" onNavigateToDashboard={vi.fn()} onSetError={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Wyślij ponownie" }));

    await waitFor(() =>
      expect(sendVerificationEmail).toHaveBeenCalledWith({
        email: "anna@example.com",
        callbackURL: "/dashboard?ref=partner-anna&utm_source=fb",
      })
    );
  });

  it("bez parametrów → /dashboard", async () => {
    const user = userEvent.setup();
    render(<StepConfirmation email="anna@example.com" onNavigateToDashboard={vi.fn()} onSetError={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Wyślij ponownie" }));
    await waitFor(() => expect(sendVerificationEmail).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/dashboard" })));
  });
});

describe("RegisterLink", () => {
  it("niesie parametry źródła z adresu strony wejścia, bez innych parametrów", () => {
    window.history.replaceState(null, "", "/dla-salonow?utm_source=fb&utm_campaign=zima_2026&gclid=abc&code=%3Cx%3E");
    render(<RegisterLink href="/register">Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute(
      "href",
      "/register?utm_source=fb&utm_campaign=zima_2026"
    );
  });

  it("bez parametrów → sam /register; domyślny href", () => {
    render(<RegisterLink>Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute("href", "/register");
  });

  it("parametry domyślne, gdy adres strony nie ma źródła", () => {
    window.history.replaceState(null, "", "/narzedzia/generator-cennika?gclid=abc");
    render(<RegisterLink href="/register" defaultParams={{ ref: "narzedzie-cennik" }}>Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute("href", "/register?ref=narzedzie-cennik");
  });

  it.each([
    ["ref z adresu", "?ref=partner-anna", "/register?ref=partner-anna"],
    ["utm z adresu, bez ref", "?utm_source=fb&utm_medium=cpc", "/register?utm_source=fb&utm_medium=cpc"],
    ["kod z adresu", "?code=ABC123", "/register?code=ABC123"],
  ])("%s wygrywa w całości z parametrami domyślnymi", (_label, search, expected) => {
    window.history.replaceState(null, "", `/narzedzia/generator-cennika${search}`);
    render(<RegisterLink href="/register" defaultParams={{ ref: "narzedzie-cennik" }}>Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute("href", expected);
  });

  it("niepoprawny parametr z adresu nie wypiera domyślnych", () => {
    window.history.replaceState(null, "", "/narzedzia/generator-cennika?ref=%3Cscript%3E");
    render(<RegisterLink href="/register" defaultParams={{ ref: "narzedzie-cennik" }}>Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute("href", "/register?ref=narzedzie-cennik");
  });

  it("niepoprawne parametry domyślne są pomijane", () => {
    render(<RegisterLink href="/register" defaultParams={{ ref: "zły ref" }}>Załóż konto</RegisterLink>);
    expect(screen.getByRole("link", { name: "Załóż konto" })).toHaveAttribute("href", "/register");
  });

  it("przekazuje atrybuty odnośnika (data-testid, className)", () => {
    render(
      <RegisterLink href="/register" data-testid="free-tool-signup-link" className="x">
        Załóż konto
      </RegisterLink>
    );
    expect(screen.getByTestId("free-tool-signup-link")).toHaveClass("x");
  });
});
