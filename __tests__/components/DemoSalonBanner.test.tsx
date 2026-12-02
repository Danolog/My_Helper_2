/**
 * Pasek salonu demonstracyjnego: komponent i miejsca, gdzie się pojawia.
 *
 * - wizytówka i rezerwacja (`src/app/(client)/salons/[id]/layout.tsx`):
 *   pasek tylko dla salonu demo, także gdy id w adresie ma wielkie litery;
 * - panel: `__tests__/app/dashboard-layout-no-salon.test.tsx`.
 *
 * Teksty paska czyta CRCO; test pilnuje ich dosłownie.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import SalonLayout from "@/app/(client)/salons/[id]/layout";
import {
  DEMO_SALON_BANNER_PANEL_TEXT,
  DEMO_SALON_BANNER_PUBLIC_TEXT,
  DEMO_SALON_BANNER_TITLE,
  DemoSalonBanner,
} from "@/components/demo-salon-banner";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const RAW_PALETTE = /\b(?:bg|text|border)-(?:yellow|amber|orange|red|blue)-\d{2,3}\b/;
const REGULAR_SALON_ID = "11111111-1111-4111-8111-111111111111";

async function renderSalonLayout(id: string) {
  const element = (await SalonLayout({
    children: <div data-testid="salon-page">wizytówka</div>,
    params: Promise.resolve({ id }),
  })) as ReactElement;
  render(element);
}

afterEach(() => {
  cleanup();
});

describe("DemoSalonBanner", () => {
  it("wersja publiczna: tytuł i informacja o wyłączonych rezerwacjach", () => {
    render(<DemoSalonBanner variant="public" />);

    const banner = screen.getByRole("note");
    expect(banner).toHaveAttribute("data-variant", "public");
    expect(banner).toHaveTextContent(`${DEMO_SALON_BANNER_TITLE} ${DEMO_SALON_BANNER_PUBLIC_TEXT}`);
    expect(DEMO_SALON_BANNER_TITLE).toBe("Salon demonstracyjny, dane przykładowe.");
    expect(DEMO_SALON_BANNER_PUBLIC_TEXT).toBe("Rezerwacje online są wyłączone.");
  });

  it("wersja panelu: tytuł i informacja o wstrzymanych wysyłkach", () => {
    render(<DemoSalonBanner variant="panel" />);

    const banner = screen.getByRole("note");
    expect(banner).toHaveAttribute("data-variant", "panel");
    expect(banner).toHaveTextContent(`${DEMO_SALON_BANNER_TITLE} ${DEMO_SALON_BANNER_PANEL_TEXT}`);
    expect(DEMO_SALON_BANNER_PANEL_TEXT).toBe("SMS-y, e-maile i powiadomienia do klientów nie są wysyłane.");
  });

  it("kolory z tokenów motywu (--warning), bez surowej palety", () => {
    render(<DemoSalonBanner variant="public" />);

    const banner = screen.getByTestId("demo-salon-banner");
    expect(banner.className).toContain("bg-warning/10");
    expect(banner.className).toContain("border-warning");
    expect(banner.outerHTML).not.toMatch(RAW_PALETTE);
  });
});

describe("layout wizytówki salonu (/salons/[id], /salons/[id]/book)", () => {
  it("salon demo → pasek publiczny nad treścią strony", async () => {
    await renderSalonLayout(DEMO_SALON_ID);

    const banner = screen.getByTestId("demo-salon-banner");
    expect(banner).toHaveAttribute("data-variant", "public");
    expect(screen.getByTestId("salon-page")).toBeInTheDocument();
    // Pasek przed treścią w kolejności dokumentu.
    expect(banner.compareDocumentPosition(screen.getByTestId("salon-page")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("id salonu demo wielkimi literami → też pasek", async () => {
    await renderSalonLayout(DEMO_SALON_ID.toUpperCase());

    expect(screen.getByTestId("demo-salon-banner")).toBeInTheDocument();
  });

  it.each([
    ["zwykły salon", REGULAR_SALON_ID],
    ["niepoprawne id", "nie-uuid"],
  ])("%s → bez paska, strona bez zmian", async (_label, id) => {
    await renderSalonLayout(id);

    expect(screen.queryByTestId("demo-salon-banner")).toBeNull();
    expect(screen.getByTestId("salon-page")).toBeInTheDocument();
  });
});
