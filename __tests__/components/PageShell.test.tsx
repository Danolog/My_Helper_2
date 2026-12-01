/**
 * PageShell — wspólny szablon strony panelu (zadanie 3.3).
 * Sprawdza: jeden nagłówek h1 z opisem, przycisk „Wróć” tylko z adresem,
 * akcje w nagłówku, szerokości i przekazanie data-testid tytułu.
 * Atrapa: `next/link` (zwykły <a>).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { Users } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_SHELL_WIDTHS, PageShell } from "@/components/layout/page-shell";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
});

function shell() {
  return document.querySelector<HTMLElement>('[data-slot="page-shell"]');
}

describe("PageShell", () => {
  it("renderuje tytuł jako jedyny h1, opis i treść strony", () => {
    render(
      <PageShell title="Klienci" description="Zarządzaj bazą klientów salonu">
        <p>Lista klientów</p>
      </PageShell>,
    );

    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Klienci");
    expect(screen.getByText("Zarządzaj bazą klientów salonu")).toBeInTheDocument();
    expect(screen.getByText("Lista klientów")).toBeInTheDocument();
  });

  it("bez backHref nie pokazuje przycisku „Wróć”", () => {
    render(<PageShell title="Usługi">treść</PageShell>);

    expect(screen.queryByRole("link", { name: /wróć/i })).not.toBeInTheDocument();
  });

  it("z backHref pokazuje link „Wróć” z domyślną nazwą", () => {
    render(
      <PageShell title="Raporty" backHref="/dashboard">
        treść
      </PageShell>,
    );

    const back = screen.getByRole("link", { name: "Wróć" });
    expect(back).toHaveAttribute("href", "/dashboard");
  });

  it("przyjmuje własną nazwę przycisku „Wróć” i pokazuje ją jako tekst", () => {
    render(
      <PageShell title="Raporty" backHref="/dashboard/results" backLabel="Wróć do wyników">
        treść
      </PageShell>,
    );

    const back = screen.getByRole("link", { name: "Wróć do wyników" });
    expect(back).toHaveAttribute("href", "/dashboard/results");
    expect(back).toHaveTextContent("Wróć do wyników");
  });

  it("powrót stoi nad nagłówkiem (poza wierszem tytułu i akcji)", () => {
    render(
      <PageShell title="Usługi" backHref="/dashboard/settings" backLabel="Wróć do ustawień">
        treść
      </PageShell>,
    );

    const back = screen.getByRole("link", { name: "Wróć do ustawień" });
    expect(screen.getByRole("banner")).not.toContainElement(back);
    expect(back).toHaveAttribute("data-slot", "back-link");
  });

  it("umieszcza akcje w nagłówku strony", () => {
    render(
      <PageShell title="Pracownicy" actions={<button type="button">Dodaj pracownika</button>}>
        treść
      </PageShell>,
    );

    const header = screen.getByRole("banner");
    expect(within(header).getByRole("button", { name: "Dodaj pracownika" })).toBeInTheDocument();
  });

  it("bez akcji nie renderuje pustego kontenera akcji", () => {
    render(<PageShell title="Dashboard">treść</PageShell>);

    const header = screen.getByRole("banner");
    expect(within(header).queryByRole("button")).not.toBeInTheDocument();
    expect(header.children).toHaveLength(1);
  });

  it("ikona jest dekoracyjna (ukryta przed czytnikiem ekranu)", () => {
    render(
      <PageShell title="Klienci" icon={Users}>
        treść
      </PageShell>,
    );

    const icon = screen.getByRole("banner").querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it.each(Object.entries(PAGE_SHELL_WIDTHS))(
    "szerokość %s daje klasę %s",
    (width, className) => {
      render(
        <PageShell title="Strona" width={width as keyof typeof PAGE_SHELL_WIDTHS}>
          treść
        </PageShell>,
      );

      expect(shell()).toHaveClass(className);
    },
  );

  it("domyślna szerokość to max-w-6xl, a className dokleja się do kontenera", () => {
    render(
      <PageShell title="Produkty" className="pb-24">
        treść
      </PageShell>,
    );

    expect(shell()).toHaveClass(PAGE_SHELL_WIDTHS.default, "pb-24", "mx-auto");
  });

  it("przekazuje data-testid tytułu (selektory E2E)", () => {
    render(
      <PageShell title="Magazyn produktów" titleTestId="products-title">
        treść
      </PageShell>,
    );

    expect(screen.getByTestId("products-title")).toHaveTextContent("Magazyn produktów");
  });

  it("nie używa twardych kolorów — tylko tokeny motywu", () => {
    render(
      <PageShell title="Klienci" description="opis" icon={Users} backHref="/dashboard">
        treść
      </PageShell>,
    );

    const classes = Array.from(shell()!.querySelectorAll("*"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(/\b(bg-white|text-white|(bg|text|border)-(gray|slate|zinc|neutral|stone)-\d+)|#[0-9a-f]{3,8}/i);
  });
});
