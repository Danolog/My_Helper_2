/**
 * Układ ekranów logowania, rejestracji i resetu hasła w stylu „Pracownia”
 * (zadanie 3.8): formularz pierwszy w kolejności czytania (na telefonie jedna
 * kolumna, opis pod formularzem), panel z trzema punktami o wartości MyHelper
 * bez cen i bez liczb, kolory wyłącznie z tokenów motywu.
 */
import fs from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AuthLayout from "@/app/(auth)/layout";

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

// Przełącznik motywu ma własne testy; tu wystarczy, że jest w nagłówku.
vi.mock("@/components/ui/mode-toggle", () => ({
  ModeToggle: () => <button type="button" aria-label="Zmień motyw" />,
}));

const ROOT = path.resolve(__dirname, "../..");
const AUTH_DIRS = ["src/app/(auth)", "src/components/auth"];

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, acc);
    else if (/\.tsx?$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

function renderLayout() {
  return render(
    <AuthLayout>
      <form aria-label="Formularz testowy" />
    </AuthLayout>,
  );
}

describe("AuthLayout", () => {
  it("pokazuje formularz w części głównej i link do strony głównej", () => {
    renderLayout();
    const main = screen.getByRole("main");
    expect(within(main).getByRole("form", { name: "Formularz testowy" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "MyHelper" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "Zmień motyw" })).toBeInTheDocument();
  });

  it("panel wartości ma nagłówek i dokładnie trzy punkty", () => {
    renderLayout();
    const aside = screen.getByRole("complementary", { name: "Salon poukładany w jednym miejscu" });
    const items = within(aside).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(aside).getByText("Kalendarz całego zespołu")).toBeInTheDocument();
    expect(within(aside).getByText("Rezerwacje przez internet")).toBeInTheDocument();
    expect(within(aside).getByText("Klienci w jednym miejscu")).toBeInTheDocument();
  });

  it("formularz jest przed panelem wartości (na telefonie opis pod formularzem)", () => {
    renderLayout();
    const main = screen.getByRole("main");
    const aside = screen.getByRole("complementary");
    expect(main.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("dwie kolumny dopiero od lg, na telefonie jedna", () => {
    const { container } = renderLayout();
    const grid = container.firstElementChild as HTMLElement;
    expect(grid.className).toMatch(/(^|\s)grid(\s|$)/);
    expect(grid.className).toMatch(/lg:grid-cols-/);
    expect(grid.className).not.toMatch(/(^|\s)(sm:|md:)?grid-cols-/);
  });

  it("panel wartości nie obiecuje cen ani liczb (klientów, salonów, ocen)", () => {
    renderLayout();
    const text = screen.getByRole("complementary").textContent ?? "";
    expect(text).not.toMatch(/\d/);
    expect(text).not.toMatch(/zł|PLN|za darmo|gratis/i);
    expect(text).not.toMatch(/opini|ocen/i);
  });
});

describe("ekrany auth: nagłówek h1", () => {
  const TITLE_FILES = [
    "src/app/(auth)/login/page.tsx",
    "src/app/(auth)/forgot-password/page.tsx",
    "src/app/(auth)/reset-password/page.tsx",
    "src/components/auth/_components/StepAccountDetails.tsx",
    "src/components/auth/_components/StepConfirmation.tsx",
  ];

  it("układ: h1 formularza jest w main, przed aside z h2", () => {
    render(
      <AuthLayout>
        <h1>Tytuł ekranu</h1>
      </AuthLayout>,
    );
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(within(screen.getByRole("main")).getByRole("heading", { level: 1 })).toBe(h1);
    const aside = screen.getByRole("complementary");
    expect(h1.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(aside).queryByRole("heading", { level: 1 })).toBeNull();
    expect(within(aside).getByRole("heading", { level: 2 })).toBeInTheDocument();
  });

  it.each(TITLE_FILES.map((f) => [f]))("%s ma tytuł jako h1", (rel) => {
    const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
    expect(source).toMatch(/<h1 className=\{AUTH_TITLE_CLASS\}>/);
    expect(source).not.toMatch(/<CardTitle className=\{AUTH_TITLE_CLASS\}/);
  });
});

describe("ekrany auth: kolory z tokenów", () => {
  // Surowe kolory palety Tailwinda nie przechodzą do ciemnego motywu „Wieczór”;
  // logo Google (wypełnienia hex w sign-in-button) to znak marki, nie kolor motywu.
  const RAW_PALETTE =
    /\b(?:bg|text|border|ring|from|via|to|fill|stroke)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b|oklch\(/;

  const files = AUTH_DIRS.flatMap((dir) => sourceFiles(path.join(ROOT, dir)));

  it("skanuje pliki obu katalogów", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.map((f) => [path.relative(ROOT, f)]))("%s nie używa surowych kolorów", (rel) => {
    const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const match = source.match(RAW_PALETTE);
    expect(match?.[0], `${rel} zawiera „${match?.[0]}”`).toBeUndefined();
  });
});
