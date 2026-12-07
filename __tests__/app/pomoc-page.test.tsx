/**
 * Strona pomocy panelu (`/dashboard/pomoc`): treść z `content.ts`.
 *
 * - właściciel widzi nagłówki wszystkich sekcji i spis treści z kotwicami;
 * - każdy obrazek ma niepusty opis i adres z katalogu `/pomoc/`, każdy plik
 *   zrzutu z `content.ts` leży w `public/pomoc`, a każdy plik z `public/pomoc`
 *   jest użyty w `content.ts`;
 * - każdy link wewnętrzny prowadzi do istniejącej strony panelu (`page.tsx`);
 * - funkcje z modułów mają oznaczenie „Włącz w Ustawienia → Moduły”;
 * - konto bez salonu: strona nic nie renderuje; pracownik i recepcja widzą
 *   „Brak uprawnień”, jak przy innych trasach tylko dla właściciela.
 * Atrapy: `@/lib/session`, `next/image`, `next/link`.
 */
import type { ReactElement } from "react";
import fs from "node:fs";
import path from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAQ,
  FEATURES,
  HELP_SECTIONS,
  MANUAL,
  MODULE_BADGE,
  START_STEPS,
} from "@/app/dashboard/pomoc/content";
import HelpPage, { metadata } from "@/app/dashboard/pomoc/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import type { SalonRole } from "@/lib/salon-context";

const mocks = vi.hoisted(() => ({ requireDashboardAccess: vi.fn() }));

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

const PUBLIC_DIR = path.resolve(__dirname, "../../public");
const HELP_IMAGES_DIR = path.join(PUBLIC_DIR, "pomoc");
const APP_DIR = path.resolve(__dirname, "../../src/app");

async function renderHelp(role: SalonRole = "owner") {
  const element = (await HelpPage()) as ReactElement | null;
  return render(<RoleProvider role={role}>{element}</RoleProvider>);
}

beforeEach(() => {
  mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role: "owner" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("strona pomocy: właściciel", () => {
  it("ma tytuł karty przeglądarki", () => {
    expect(metadata.title).toBe("Pomoc — MyHelper");
  });

  it("renderuje nagłówek strony i nagłówki wszystkich sekcji", async () => {
    await renderHelp();

    expect(screen.getByRole("heading", { level: 1, name: "Pomoc" })).toBeInTheDocument();
    for (const section of Object.values(HELP_SECTIONS)) {
      expect(screen.getByRole("heading", { level: 2, name: section.title })).toHaveAttribute(
        "id",
        section.id
      );
    }
  });

  it("spis treści prowadzi do kotwic sekcji", async () => {
    await renderHelp();
    const toc = screen.getByRole("navigation", { name: "Spis treści" });

    expect(
      within(toc)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href"))
    ).toEqual(Object.values(HELP_SECTIONS).map((section) => `#${section.id}`));
  });

  it("pokazuje każdy krok startowy, funkcję, ekran instrukcji i pytanie", async () => {
    await renderHelp();

    for (const step of START_STEPS) expect(screen.getByText(step.title, { exact: false })).toBeInTheDocument();
    for (const feature of FEATURES) expect(screen.getByText(feature.benefit)).toBeInTheDocument();
    for (const item of MANUAL) {
      expect(document.getElementById(`instrukcja-${item.id}`)).toHaveTextContent(item.title);
    }
    for (const item of FAQ) expect(screen.getByText(item.question)).toBeInTheDocument();
  });

  it("kroki startowe linkują do ekranów panelu", async () => {
    await renderHelp();

    for (const step of START_STEPS) {
      expect(step.link.href.startsWith("/dashboard")).toBe(true);
      expect(screen.getAllByRole("link", { name: step.link.label }).length).toBeGreaterThan(0);
    }
  });

  it("funkcje z modułów mają oznaczenie włączenia w Modułach, pozostałe nie", async () => {
    await renderHelp();

    const moduleFeatures = FEATURES.filter((feature) => feature.requiresModule);
    expect(moduleFeatures.length).toBeGreaterThan(0);
    expect(screen.getAllByText(MODULE_BADGE)).toHaveLength(moduleFeatures.length);
  });

  it("każdy obrazek ma niepusty opis i adres z katalogu /pomoc/", async () => {
    await renderHelp();
    const images = screen.getAllByRole("img");

    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img.getAttribute("alt")?.trim(), img.getAttribute("src") ?? "").toBeTruthy();
      expect(img.getAttribute("src")).toMatch(/^\/pomoc\/[a-z0-9-]+\.jpg$/);
    }
  });
});

describe("zrzuty z content.ts", () => {
  const shots = MANUAL.flatMap((item) => item.screenshots ?? []);

  it("lista zrzutów nie jest pusta i nie ma powtórzeń", () => {
    expect(shots.length).toBeGreaterThan(0);
    expect(new Set(shots.map((shot) => shot.src)).size).toBe(shots.length);
  });

  it.each(shots.map((shot) => [shot.src]))("plik %s istnieje w public/pomoc", (src) => {
    expect(src.startsWith("/pomoc/")).toBe(true);
    expect(fs.existsSync(path.join(PUBLIC_DIR, src))).toBe(true);
  });

  // Odwrotny kierunek: zrzut dodany do public/pomoc, ale nieużyty w treści,
  // tylko powiększa paczkę.
  it("każdy plik z public/pomoc jest użyty w content.ts", () => {
    const used = new Set<string>(shots.map((shot) => shot.src));
    const unused = fs
      .readdirSync(HELP_IMAGES_DIR)
      .filter((name) => !name.startsWith("."))
      .map((name) => `/pomoc/${name}`)
      .filter((src) => !used.has(src));

    expect(unused).toEqual([]);
  });
});

describe("linki z content.ts", () => {
  const hrefs = [
    ...new Set(
      [...START_STEPS, ...FEATURES, ...MANUAL].flatMap((item) => (item.link ? [item.link.href] : []))
    ),
  ];

  it("lista linków nie jest pusta", () => {
    expect(hrefs.length).toBeGreaterThan(0);
  });

  // Literówka w trasie dałaby link do 404 przy zielonych testach renderu.
  it.each(hrefs.map((href) => [href]))("%s prowadzi do strony panelu z page.tsx", (href) => {
    expect(href === "/dashboard" || href.startsWith("/dashboard/")).toBe(true);
    expect(fs.existsSync(path.join(APP_DIR, href, "page.tsx"))).toBe(true);
  });
});

describe("strona pomocy: dostęp", () => {
  it("konto bez salonu: strona nic nie renderuje", async () => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: false, role: null });

    expect(await HelpPage()).toBeNull();
  });

  it.each(["employee", "receptionist"] as const)("rola %s widzi brak uprawnień", async (role) => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role });
    await renderHelp(role);

    expect(screen.getByText("Brak uprawnień do tej sekcji")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Pomoc" })).not.toBeInTheDocument();
  });
});
