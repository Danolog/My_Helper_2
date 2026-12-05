import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BookingLinkSettingsPage from "@/app/dashboard/settings/booking-link/page";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE } from "@/lib/public-app-origin";
import { salonShortUrl } from "@/lib/salon-slug";

/**
 * Strona „Link do rezerwacji” (PR-8c): link, kod QR i prefiks końcówki biorą
 * domenę z NEXT_PUBLIC_APP_URL; bez poprawnego adresu — komunikat zamiast
 * linku i QR, a formularz końcówki działa dalej.
 * Atrapy: RoleGate, sesja, fetch, mutationFetch, sonner, qrcode-generator.
 */

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/components/dashboard/role-gate", () => ({
  RoleGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

/** Stała referencja: strona pobiera salon w efekcie zależnym od sesji. */
const SESSION = { data: { user: { id: "user-1" } } };
vi.mock("@/lib/auth-client", () => ({
  useSession: () => SESSION,
}));

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const addDataSpy = vi.fn();
vi.mock("qrcode-generator", () => ({
  default: vi.fn(() => ({
    addData: addDataSpy,
    make: vi.fn(),
    getModuleCount: () => 21,
    isDark: (row: number, col: number) => (row + col) % 2 === 0,
  })),
}));

const APP_ORIGIN = "https://app.example.com";
const SLUG = "salon-anna";
const fetchMock = vi.fn();

function stubSalon(slug: string | null) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/salons/mine") {
      return { ok: true, status: 200, json: async () => ({ success: true, salon: { id: "salon-1", slug } }) };
    }
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

async function renderPage() {
  render(<BookingLinkSettingsPage />);
  await screen.findByRole("heading", { name: "Link do rezerwacji" });
}

beforeEach(() => {
  fetchMock.mockReset();
  addDataSpy.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_ORIGIN);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("BookingLinkSettingsPage — adres publiczny", () => {
  it("link, kod QR i prefiks końcówki z domeny zmiennej, nie z adresu strony", async () => {
    stubSalon(SLUG);
    await renderPage();
    const link = salonShortUrl(APP_ORIGIN, SLUG);
    expect(window.location.origin).not.toBe(APP_ORIGIN);
    expect(screen.getByTestId("booking-link-url")).toHaveValue(link);
    expect(screen.getByTestId("booking-link-qr-preview")).toHaveAttribute("aria-label", `Kod QR z linkiem ${link}`);
    expect(addDataSpy.mock.calls.every(([text]) => text === link)).toBe(true);
    expect(screen.getByText(`${APP_ORIGIN}/s/`)).toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-no-origin")).not.toBeInTheDocument();
    expect(screen.getByTestId("booking-link-guide-instagram")).toHaveTextContent(link);
  });

  it.each([
    ["pusta zmienna", ""],
    ["nie adres", "not-a-url"],
    ["http poza localhost", "http://app.example.com"],
  ])("brak adresu (%s): komunikat zamiast linku i QR, prefiks /s/, formularz końcówki działa", async (_name, value) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", value);
    stubSalon(SLUG);
    await renderPage();
    const message = screen.getByTestId("booking-link-no-origin");
    expect(message).toHaveTextContent(PUBLIC_LINK_UNAVAILABLE_MESSAGE);
    expect(message).toHaveAttribute("role", "status");
    for (const id of ["booking-link-url", "booking-link-copy", "booking-link-qr", "booking-link-guide-instagram"]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    expect(addDataSpy).not.toHaveBeenCalled();
    expect(screen.getByText("/s/")).toBeInTheDocument();
    expect(screen.getByLabelText("Końcówka adresu")).toHaveValue(SLUG);
    expect(screen.getByRole("button", { name: /Zapisz adres/ })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("localhost");
    expect(screen.queryByText(/Salon nie ma jeszcze adresu/)).not.toBeInTheDocument();
  });

  it("salon bez końcówki: tekst o braku adresu, bez komunikatu o adresie publicznym", async () => {
    stubSalon(null);
    await renderPage();
    expect(screen.getByText(/Salon nie ma jeszcze adresu/)).toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-no-origin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-url")).not.toBeInTheDocument();
  });

  it("salon bez końcówki i bez adresu publicznego: prefiks /s/, bez komunikatu", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    stubSalon(null);
    await renderPage();
    expect(screen.getByText(/Salon nie ma jeszcze adresu/)).toBeInTheDocument();
    expect(screen.getByText("/s/")).toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-no-origin")).not.toBeInTheDocument();
  });

  it("pobiera salon jednym zapytaniem", async () => {
    stubSalon(SLUG);
    await renderPage();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });
});
