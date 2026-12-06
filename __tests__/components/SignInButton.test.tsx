import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SignInButton } from "@/components/auth/sign-in-button";

// Mock Next.js navigation
const mockReplace = vi.fn();
const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mockReplace,
    refresh: mockRefresh,
  }),
}));

// Mock Next.js Link
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Mock auth client
const mockSignInEmail = vi.fn();
const mockSignInSocial = vi.fn();
let mockSessionData: {
  data: { user: { name: string; email: string } } | null;
  isPending: boolean;
} = {
  data: null,
  isPending: false,
};

vi.mock("@/lib/auth-client", () => ({
  signIn: {
    email: (...args: unknown[]) => mockSignInEmail(...args),
    social: (...args: unknown[]) => mockSignInSocial(...args),
  },
  useSession: () => mockSessionData,
}));

// Mock error messages
vi.mock("@/lib/error-messages", () => ({
  sanitizeAuthError: (message: string | undefined, fallback: string) =>
    message || fallback,
}));

describe("SignInButton", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionData = { data: null, isPending: false };
  });

  it("renders the login form when no session exists", () => {
    render(<SignInButton />);

    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Hasło")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Zaloguj się" })
    ).toBeInTheDocument();
  });

  it("shows loading button when session is pending", () => {
    mockSessionData = { data: null, isPending: true };
    render(<SignInButton />);

    expect(
      screen.getByRole("button", { name: "Ładowanie..." })
    ).toBeDisabled();
  });

  it("redirects and shows placeholder when session exists", () => {
    mockSessionData = {
      data: { user: { name: "Jan", email: "jan@example.com" } },
      isPending: false,
    };
    render(<SignInButton />);

    // Zalogowany uzytkownik: komponent woła router.replace i renderuje
    // przycisk-placeholder zamiast formularza (patrz sign-in-button.tsx).
    expect(
      screen.getByRole("button", { name: "Przekierowanie..." })
    ).toBeDisabled();
    expect(mockReplace).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
  });

  it("shows validation errors when submitting empty form", async () => {
    render(<SignInButton />);

    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    expect(
      screen.getByText(
        "Wpisz adres email powiązany z kontem, np. jan@example.com"
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Wpisz hasło do logowania. Jeśli nie pamiętasz, użyj opcji 'Nie pamiętam hasła'"
      )
    ).toBeInTheDocument();
  });

  it("validates email format", async () => {
    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "bad-email");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    expect(
      screen.getByText(
        "Nieprawidłowy format email. Wpisz adres w formacie: nazwa@domena.pl"
      )
    ).toBeInTheDocument();
  });

  it("calls signIn.email on valid submission", async () => {
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockSignInEmail).toHaveBeenCalledWith({
        email: "jan@example.com",
        password: "password123",
        callbackURL: "/dashboard",
      });
    });
  });

  it("redirects after successful login", async () => {
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/dashboard");
      expect(mockRefresh).toHaveBeenCalled();
    });
  });

  it("uses returnTo for redirect when provided", async () => {
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });

    render(<SignInButton returnTo="/appointments" />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: "/appointments" })
      );
    });
  });

  it("prevents open redirect by rejecting absolute URLs", async () => {
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });

    render(<SignInButton returnTo="//evil.com" />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      // Should fall back to default redirect
      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: "/dashboard" })
      );
    });
  });

  it("shows error message on failed login", async () => {
    mockSignInEmail.mockResolvedValue({
      error: { message: "Invalid credentials" },
    });

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "wrongpassword");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeInTheDocument();
    });
  });

  it("429: ogólny komunikat z linkiem do resetu hasła, bez treści z serwera", async () => {
    mockSignInEmail.mockResolvedValue({
      error: { status: 429, message: "Too many requests. Please try again later." },
    });

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Zbyt wiele prób logowania");
    expect(screen.getByRole("link", { name: "zresetuj hasło" })).toHaveAttribute("href", "/forgot-password");
    expect(screen.queryByText(/Too many requests/)).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("429: komunikat znika przy kolejnej próbie z innym wynikiem", async () => {
    mockSignInEmail
      .mockResolvedValueOnce({ error: { status: 429, message: "x" } })
      .mockResolvedValueOnce({ error: { status: 401, message: "Invalid credentials" } });

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));
    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows generic error on exception", async () => {
    mockSignInEmail.mockRejectedValue(new Error("Network error"));

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(
        screen.getByText(
          "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
        )
      ).toBeInTheDocument();
    });
  });

  describe("logowanie przez Google", () => {
    it("bez propsa googleEnabled: brak przycisku Google i separatora", () => {
      render(<SignInButton />);

      expect(
        screen.queryByRole("button", { name: /Zaloguj się przez Google/ })
      ).not.toBeInTheDocument();
      expect(screen.queryByText("lub")).not.toBeInTheDocument();
    });

    it("googleEnabled=false: brak przycisku Google i separatora", () => {
      render(<SignInButton googleEnabled={false} />);

      expect(
        screen.queryByRole("button", { name: /Zaloguj się przez Google/ })
      ).not.toBeInTheDocument();
      expect(screen.queryByText("lub")).not.toBeInTheDocument();
      // Logowanie e-mailem działa bez zmian
      expect(
        screen.getByRole("button", { name: "Zaloguj się" })
      ).toBeInTheDocument();
    });

    it("googleEnabled=true: przycisk i separator są widoczne", () => {
      render(<SignInButton googleEnabled />);

      expect(
        screen.getByRole("button", { name: /Zaloguj się przez Google/ })
      ).toBeInTheDocument();
      expect(screen.getByText("lub")).toBeInTheDocument();
    });

    it("googleEnabled=true: kliknięcie woła signIn.social z bezpiecznym callbackURL", async () => {
      mockSignInSocial.mockResolvedValue({});

      render(<SignInButton googleEnabled returnTo="//evil.com" defaultRedirect="/salons" />);

      await user.click(
        screen.getByRole("button", { name: /Zaloguj się przez Google/ })
      );

      await waitFor(() => {
        expect(mockSignInSocial).toHaveBeenCalledWith({
          provider: "google",
          callbackURL: "/salons",
        });
      });
    });

    it("googleEnabled=true: wyjątek z signIn.social pokazuje komunikat", async () => {
      mockSignInSocial.mockRejectedValue(new Error("boom"));

      render(<SignInButton googleEnabled />);

      await user.click(
        screen.getByRole("button", { name: /Zaloguj się przez Google/ })
      );

      expect(
        await screen.findByText("Nie udało się zalogować przez Google. Spróbuj ponownie.")
      ).toBeInTheDocument();
    });
  });

  it("renders 'forgot password' and 'register' links", () => {
    render(<SignInButton />);

    expect(screen.getByText("Nie pamiętam hasła")).toHaveAttribute(
      "href",
      "/forgot-password"
    );
    expect(screen.getByText("Zarejestruj się")).toHaveAttribute(
      "href",
      "/register"
    );
  });

  it("uses custom registerHref prop", () => {
    render(<SignInButton registerHref="/custom-register" />);

    expect(screen.getByText("Zarejestruj się")).toHaveAttribute(
      "href",
      "/custom-register"
    );
  });

  it("clears field errors when user types", async () => {
    render(<SignInButton />);

    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));
    expect(
      screen.getByText(
        "Wpisz adres email powiązany z kontem, np. jan@example.com"
      )
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email"), "a");

    expect(
      screen.queryByText(
        "Wpisz adres email powiązany z kontem, np. jan@example.com"
      )
    ).not.toBeInTheDocument();
  });

  it("shows loading state during submission", async () => {
    mockSignInEmail.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 200))
    );

    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    expect(
      screen.getByRole("button", { name: "Logowanie..." })
    ).toBeDisabled();
  });
});

describe("SignInButton — parametry źródła rejestracji (spec kreatora 7.1)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionData = { data: null, isPending: false };
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("logowanie e-mailem: callbackURL i przejście z przefiltrowanymi parametrami z adresu", async () => {
    window.history.replaceState(null, "", "/login?ref=partner-anna&utm_medium=%3Cx%3E&token=abc");
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });
    render(<SignInButton />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: "/dashboard?ref=partner-anna" })
      );
    });
    expect(mockReplace).toHaveBeenCalledWith("/dashboard?ref=partner-anna");
  });

  it("returnTo z własnym zapytaniem: parametr nadpisany, nie zdublowany; ścieżka względna", async () => {
    window.history.replaceState(null, "", "/login?code=KOD1");
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });
    render(<SignInButton returnTo="/dashboard/start?code=STARY&krok=gotowe" />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: "/dashboard/start?code=KOD1&krok=gotowe" })
      );
    });
  });

  it("returnTo bezwzględny (//evil.com) → domyślny adres z parametrami, nigdy obcy host", async () => {
    window.history.replaceState(null, "", "/login?utm_source=fb");
    mockSignInEmail.mockResolvedValue({ data: { session: {} } });
    render(<SignInButton returnTo="//evil.com" />);

    await user.type(screen.getByLabelText("Email"), "jan@example.com");
    await user.type(screen.getByLabelText("Hasło"), "password123");
    await user.click(screen.getByRole("button", { name: "Zaloguj się" }));

    await waitFor(() => {
      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: "/dashboard?utm_source=fb" })
      );
    });
  });

  it("Google: callbackURL z przefiltrowanymi parametrami", async () => {
    window.history.replaceState(null, "", "/login?utm_campaign=zima_2026");
    mockSignInSocial.mockResolvedValue({});
    render(<SignInButton googleEnabled />);

    await user.click(screen.getByRole("button", { name: /Zaloguj się przez Google/ }));

    await waitFor(() => {
      expect(mockSignInSocial).toHaveBeenCalledWith({
        provider: "google",
        callbackURL: "/dashboard?utm_campaign=zima_2026",
      });
    });
  });

  it("link „Zarejestruj się” niesie parametry z adresu", () => {
    window.history.replaceState(null, "", "/login?ref=partner-anna&x=1");
    render(<SignInButton />);
    expect(screen.getByRole("link", { name: "Zarejestruj się" })).toHaveAttribute("href", "/register?ref=partner-anna");
  });
});
