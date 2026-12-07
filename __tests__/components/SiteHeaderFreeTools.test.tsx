/**
 * Link „Darmowe narzędzia” w nagłówku: SiteHeader (serwer) czyta flagę
 * FREE_TOOLS i podaje ją menu w propie. Bez flagi linku nie ma, w menu
 * komputerowym ani mobilnym.
 */
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SiteHeader } from "@/components/site-header";

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: null, isPending: false }),
}));
vi.mock("@/hooks/use-salon-id", () => ({
  useSalonId: () => ({ salonId: null, loading: false }),
}));
vi.mock("@/components/auth/user-profile", () => ({ UserProfile: () => null }));
vi.mock("@/components/ui/mode-toggle", () => ({ ModeToggle: () => null }));

describe("SiteHeader a flaga FREE_TOOLS", () => {
  beforeEach(() => {
    vi.stubEnv("FREE_TOOLS", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("flaga on: link w menu komputerowym i mobilnym", () => {
    vi.stubEnv("FREE_TOOLS", "on");
    render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Darmowe narzędzia" })).toHaveAttribute(
      "href",
      "/narzedzia",
    );
    fireEvent.click(screen.getByRole("button"));
    // Otwarte menu jest modalne: reszta strony ma aria-hidden, więc w
    // dostępnym drzewie zostaje link z menu mobilnego.
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Darmowe narzędzia" })).toHaveAttribute("href", "/narzedzia");
  });

  it("flaga wyłączona: brak linku", () => {
    render(<SiteHeader />);
    expect(screen.queryByRole("link", { name: "Darmowe narzędzia" })).toBeNull();
    fireEvent.click(screen.getByRole("button"));
    expect(within(screen.getByRole("dialog")).queryByRole("link", { name: "Darmowe narzędzia" })).toBeNull();
  });
});
