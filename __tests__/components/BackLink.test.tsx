/**
 * BackLink — jedyny przycisk powrotu na podstronach panelu.
 * Sprawdza: widoczny tekst „Wróć do …”, adres rodzica, dostępną nazwę,
 * dekoracyjną strzałkę, cel dotyku ≥ 44 px na telefonie i tokeny kolorów.
 * Atrapa: `next/link` (zwykły <a>).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";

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

describe("BackLink", () => {
  it("pokazuje tekst „Wróć do …” i prowadzi do rodzica", () => {
    render(<BackLink href="/dashboard/settings" label="Wróć do ustawień" />);

    const link = screen.getByRole("link", { name: "Wróć do ustawień" });
    expect(link).toHaveAttribute("href", "/dashboard/settings");
    expect(link).toHaveTextContent("Wróć do ustawień");
  });

  it("ma aria-label równy widocznemu tekstowi", () => {
    render(<BackLink {...BACK_TARGETS.reports} />);

    expect(screen.getByRole("link")).toHaveAttribute("aria-label", "Wróć do raportów");
  });

  it("strzałka jest dekoracyjna (ukryta przed czytnikiem ekranu)", () => {
    render(<BackLink {...BACK_TARGETS.clients} />);

    const icon = screen.getByRole("link").querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it("na telefonie cel dotyku ma co najmniej 44 px (min-h-11)", () => {
    render(<BackLink {...BACK_TARGETS.settings} />);

    expect(screen.getByRole("link")).toHaveClass("min-h-11", "inline-flex");
  });

  it("dokleja className (odstęp od nagłówka)", () => {
    render(<BackLink {...BACK_TARGETS.settings} className="mb-2" />);

    expect(screen.getByRole("link")).toHaveClass("mb-2");
  });

  it("nie używa twardych kolorów — tylko tokeny motywu", () => {
    render(<BackLink {...BACK_TARGETS.results} />);

    const classes = screen.getByRole("link").getAttribute("class") ?? "";
    expect(classes).toContain("text-muted-foreground");
    expect(classes).not.toMatch(/\b(bg-white|text-white|(bg|text|border)-(gray|slate|zinc|neutral|stone)-\d+)|#[0-9a-f]{3,8}/i);
  });
});

describe("BACK_TARGETS", () => {
  it.each(Object.entries(BACK_TARGETS))("%s: etykieta „Wróć do …” i adres w panelu", (_key, target) => {
    expect(target.label).toMatch(/^Wróć do \p{Ll}/u);
    expect(target.href).toMatch(/^\/dashboard\/[a-z-]+$/);
  });

  it("podstrony wracają do rodzica, nie do „Dziś”", () => {
    expect(Object.values(BACK_TARGETS).map((t) => t.href)).not.toContain("/dashboard");
  });
});
