import { render, screen, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { suppressInstallPrompt } from "@/lib/pwa/install-prompt-visibility";

const nav = vi.hoisted(() => ({ pathname: "/" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

// Mock lucide-react
vi.mock("lucide-react", () => ({
  Download: () => <span data-testid="download-icon" />,
}));

describe("InstallPrompt", () => {
  let originalLocalStorage: Storage;

  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = "/";
    vi.useFakeTimers({ shouldAdvanceTime: true });

    // Mock localStorage (happy-dom's localStorage.clear is not a standard function)
    originalLocalStorage = window.localStorage;
    const store: Record<string, string> = {};
    Object.defineProperty(window, "localStorage", {
      writable: true,
      configurable: true,
      value: {
        getItem: vi.fn((key: string) => store[key] ?? null),
        setItem: vi.fn((key: string, value: string) => {
          store[key] = value;
        }),
        removeItem: vi.fn((key: string) => {
          delete store[key];
        }),
        clear: vi.fn(() => {
          Object.keys(store).forEach((key) => delete store[key]);
        }),
        get length() {
          return Object.keys(store).length;
        },
        key: vi.fn((index: number) => Object.keys(store)[index] ?? null),
      },
    });

    // Default: not standalone
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "localStorage", {
      writable: true,
      configurable: true,
      value: originalLocalStorage,
    });
  });

  it("renders nothing initially (no beforeinstallprompt fired)", () => {
    const { container } = render(<InstallPrompt />);
    expect(container.innerHTML).toBe("");
  });

  it("renders banner after beforeinstallprompt event and delay", async () => {
    render(<InstallPrompt />);

    // Simulate the beforeinstallprompt event
    const promptEvent = new Event("beforeinstallprompt", {
      cancelable: true,
    });
    Object.defineProperty(promptEvent, "prompt", {
      value: vi.fn().mockResolvedValue({ outcome: "accepted" }),
    });
    Object.defineProperty(promptEvent, "platforms", {
      value: ["web"],
    });

    act(() => {
      window.dispatchEvent(promptEvent);
    });

    // Banner should not be visible yet (3 second delay)
    expect(screen.queryByText("Zainstaluj MyHelper")).not.toBeInTheDocument();

    // Advance timer past the 3 second delay
    act(() => {
      vi.advanceTimersByTime(3500);
    });

    expect(screen.getByText("Zainstaluj MyHelper")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Dodaj aplikację do ekranu głównego, aby mieć szybki dostęp."
      )
    ).toBeInTheDocument();
  });

  it("renders install and dismiss buttons in the banner", async () => {
    render(<InstallPrompt />);

    const promptEvent = new Event("beforeinstallprompt", {
      cancelable: true,
    });
    Object.defineProperty(promptEvent, "prompt", {
      value: vi.fn().mockResolvedValue({ outcome: "accepted" }),
    });
    Object.defineProperty(promptEvent, "platforms", {
      value: ["web"],
    });

    act(() => {
      window.dispatchEvent(promptEvent);
    });

    act(() => {
      vi.advanceTimersByTime(3500);
    });

    expect(screen.getByText("Zainstaluj")).toBeInTheDocument();
    expect(screen.getByText("Nie teraz")).toBeInTheDocument();
  });

  it("does not show banner when already in standalone mode", () => {
    // Override matchMedia to simulate standalone
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });

    render(<InstallPrompt />);

    // Even after event fires, banner should not show
    const promptEvent = new Event("beforeinstallprompt");
    act(() => {
      window.dispatchEvent(promptEvent);
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(screen.queryByText("Zainstaluj MyHelper")).not.toBeInTheDocument();
  });

  it("does not show banner when dismissed recently", () => {
    // Simulate recent dismissal in localStorage
    localStorage.setItem("pwa-install-dismissed", String(Date.now()));

    render(<InstallPrompt />);

    const promptEvent = new Event("beforeinstallprompt");
    act(() => {
      window.dispatchEvent(promptEvent);
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(screen.queryByText("Zainstaluj MyHelper")).not.toBeInTheDocument();
  });
});

/** Zdarzenie przeglądarki + 3 s opóźnienia: dymek gotowy do pokazania. */
function firePrompt() {
  const promptEvent = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(promptEvent, "prompt", { value: vi.fn().mockResolvedValue({ outcome: "accepted" }) });
  Object.defineProperty(promptEvent, "platforms", { value: ["web"] });
  act(() => {
    window.dispatchEvent(promptEvent);
  });
  act(() => {
    vi.advanceTimersByTime(3500);
  });
}

describe("InstallPrompt — gdzie się nie pokazuje (recenzja Mili K-PWA)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(() => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() })),
    });
    const store: Record<string, string> = {};
    Object.defineProperty(window, "localStorage", {
      writable: true,
      configurable: true,
      value: {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => {
          store[key] = value;
        },
        removeItem: (key: string) => {
          delete store[key];
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["/dashboard/start", "/dashboard/start/uslugi", "/login", "/register", "/forgot-password", "/reset-password"])(
    "%s: ukryty mimo zdarzenia przeglądarki",
    (path) => {
      nav.pathname = path;
      render(<InstallPrompt />);
      firePrompt();
      expect(screen.queryByTestId("pwa-install-prompt")).toBeNull();
    }
  );

  it("ekran wycisza dymek (ekran 1 kreatora pod adresem panelu): ukryty, po zwolnieniu wraca", () => {
    nav.pathname = "/dashboard";
    const release = suppressInstallPrompt();
    render(<InstallPrompt />);
    firePrompt();
    expect(screen.queryByTestId("pwa-install-prompt")).toBeNull();
    act(() => {
      release();
    });
    expect(screen.getByTestId("pwa-install-prompt")).toBeInTheDocument();
  });

  it("w panelu: nad dolną nawigacją telefonu, od md 16 px od dołu", () => {
    nav.pathname = "/dashboard/clients";
    render(<InstallPrompt />);
    firePrompt();
    const prompt = screen.getByTestId("pwa-install-prompt");
    expect(prompt).toHaveClass("bottom-[calc(4.5rem+env(safe-area-inset-bottom))]", "md:bottom-4");
    expect(prompt).not.toHaveClass("bottom-4");
  });

  it("poza panelem (portal klienta): 16 px od dołu", () => {
    nav.pathname = "/salons";
    render(<InstallPrompt />);
    firePrompt();
    expect(screen.getByTestId("pwa-install-prompt")).toHaveClass("bottom-4");
  });
});
