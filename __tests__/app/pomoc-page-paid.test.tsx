/**
 * Strona pomocy po opublikowaniu regulaminu z płatną subskrypcją
 * (`PAID_TERMS_PUBLISHED = true`, atrapa `@/lib/legal/documents`): właściciel
 * widzi instrukcję zakupu planu i pytania o płatności, a nie widzi okresu
 * próbnego w pilotażu; pracownik i recepcja nie widzą wpisów o płatnościach.
 * Wersję przed publikacją sprawdza `pomoc-page.test.tsx` (bieżąca flaga).
 * Atrapy: `@/lib/legal/documents`, `@/lib/session`, `next/image`, `next/link`.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAQ, MANUAL } from "@/app/dashboard/pomoc/content";
import HelpPage from "@/app/dashboard/pomoc/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import type { SalonRole } from "@/lib/salon-context";

const mocks = vi.hoisted(() => ({ requireDashboardAccess: vi.fn() }));

vi.mock("@/lib/legal/documents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/legal/documents")>()),
  PAID_TERMS_PUBLISHED: true,
}));

vi.mock("@/lib/session", () => ({ requireDashboardAccess: mocks.requireDashboardAccess }));

vi.mock("next/image", () => ({
  default: ({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} width={width} height={height} />
  ),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const PAID_QUESTIONS = [
  "Ile kosztuje MyHelper?",
  "Jak zrezygnować z subskrypcji?",
  "Gdzie znajdę fakturę za plan?",
  "Płatność za plan się nie udała. Co teraz?",
  "Jak zmienić plan z Basic na Pro albo z Pro na Basic?",
];

async function renderHelpAs(role: SalonRole) {
  mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role });
  const element = (await HelpPage()) as ReactElement | null;
  return render(<RoleProvider role={role}>{element}</RoleProvider>);
}

beforeEach(() => {
  mocks.requireDashboardAccess.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("strona pomocy po publikacji wersji płatnej", () => {
  it("listy treści zawierają wpisy wersji płatnej", () => {
    expect(MANUAL.map((item) => item.id)).toContain("zakup-planu");
    for (const question of PAID_QUESTIONS) expect(FAQ.map((item) => item.question)).toContain(question);
  });

  it("właściciel widzi instrukcję zakupu planu i pytania o płatności, bez pilotażu", async () => {
    await renderHelpAs("owner");

    expect(document.getElementById("instrukcja-zakup-planu")).toHaveTextContent("Zakup planu");
    for (const question of PAID_QUESTIONS) expect(screen.getByText(question)).toBeInTheDocument();
    expect(screen.getAllByText("Ile trwa okres próbny i co będzie po nim?")).toHaveLength(1);
    expect(screen.queryByText(/W czasie pilotażu nie pobieramy opłat/)).not.toBeInTheDocument();
  });

  it.each(["employee", "receptionist"] as const)("rola %s nie widzi wpisów o płatnościach", async (role) => {
    await renderHelpAs(role);

    expect(document.getElementById("instrukcja-zakup-planu")).toBeNull();
    for (const question of PAID_QUESTIONS) expect(screen.queryByText(question)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Otwórz subskrypcję" })).not.toBeInTheDocument();
  });
});
