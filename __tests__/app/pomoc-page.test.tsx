/**
 * Strona pomocy panelu (`/dashboard/pomoc`): treść z `content.ts`.
 *
 * - właściciel widzi nagłówki wszystkich sekcji i spis treści z kotwicami;
 * - każdy obrazek ma niepusty opis i adres z katalogu `/pomoc/`, każdy plik
 *   zrzutu z `content.ts` leży w `public/pomoc`, a każdy plik z `public/pomoc`
 *   jest użyty w `content.ts`;
 * - każdy link wewnętrzny prowadzi do istniejącej strony panelu (`page.tsx`);
 * - funkcje z modułów mają oznaczenie „Włącz w Ustawienia → Moduły”;
 * - właściciel ma link do instrukcji w PDF, a plik w `public/pomoc` jest PDF-em;
 *   zespół linku nie widzi (PDF ma pełną treść dla właściciela);
 * - konto bez salonu: strona nic nie renderuje;
 * - pracownik i recepcja widzą tylko wpisy o ekranach dozwolonych dla roli
 *   w `role-access` (bez „Od czego zacząć”), a żaden link w ich widoku nie
 *   prowadzi do trasy niedozwolonej dla roli.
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
  helpPdfVersionKeyword,
} from "@/app/dashboard/pomoc/content";
import HelpPage, { HELP_PDF_HREF, HELP_PDF_LABEL, metadata } from "@/app/dashboard/pomoc/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import { isRouteAllowedForRole } from "@/lib/role-access";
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

  it("ma link do pobrania instrukcji w PDF", async () => {
    await renderHelp();
    const link = screen.getByRole("link", { name: HELP_PDF_LABEL });

    expect(link).toHaveAttribute("href", HELP_PDF_HREF);
    expect(link).toHaveAttribute("download");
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
      // Instrukcja w PDF nie jest zrzutem; sprawdza ją osobny test.
      .filter((name) => !name.startsWith(".") && !name.endsWith(".pdf"))
      .map((name) => `/pomoc/${name}`)
      .filter((src) => !used.has(src));

    expect(unused).toEqual([]);
  });
});

describe("instrukcja w PDF", () => {
  const pdfPath = path.join(PUBLIC_DIR, HELP_PDF_HREF);

  it("link wskazuje plik z public/pomoc", () => {
    expect(HELP_PDF_HREF).toBe("/pomoc/myhelper-instrukcja.pdf");
  });

  it("plik istnieje i jest PDF-em", () => {
    expect(fs.existsSync(pdfPath)).toBe(true);
    const header = Buffer.alloc(4);
    const fd = fs.openSync(pdfPath, "r");
    try {
      fs.readSync(fd, header, 0, header.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    expect(header.toString("latin1")).toBe("%PDF");
  });

  // PDF jest statyczny, a treść pomocy zależy od PAID_TERMS_PUBLISHED: po zmianie
  // flagi bez `pnpm pomoc:pdf` salon pobrałby instrukcję sprzeczną z regulaminem.
  it("ma treść dla bieżącej flagi PAID_TERMS_PUBLISHED (pole Keywords z pnpm pomoc:pdf)", () => {
    const pdf = fs.readFileSync(pdfPath).toString("latin1");
    // Ostatnia przyrostowa aktualizacja PDF wygrywa, więc liczy się ostatni wpis.
    const keywords = [...pdf.matchAll(/\/Keywords \(([^)]*)\)/g)].map((match) => match[1]);

    expect(keywords.at(-1)).toBe(helpPdfVersionKeyword());
  });

  it("znacznik wersji rozróżnia obie wartości flagi", () => {
    expect(helpPdfVersionKeyword(false)).not.toBe(helpPdfVersionKeyword(true));
  });

  // Treść pomocy opisuje też zakres planów (PLAN_TIERS_ENFORCED): przełączenie
  // planów bez `pnpm pomoc:pdf` zostawiłoby PDF obiecujący magazyn w Basic.
  it("znacznik wersji rozróżnia obie wartości przełącznika planów", () => {
    expect(helpPdfVersionKeyword(true, false)).not.toBe(helpPdfVersionKeyword(true, true));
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
});

type TeamRole = Exclude<SalonRole, "owner">;
const TEAM_ROLES: ReadonlyArray<TeamRole> = ["employee", "receptionist"];

/** Ekran wpisu tak, jak liczy go strona: link, a bez linku `screen`. */
function entryScreen(entry: { link?: { href: string }; screen?: string }): string | undefined {
  return entry.link?.href ?? entry.screen;
}

function visibleFor(role: SalonRole, entry: { link?: { href: string }; screen?: string }): boolean {
  const screenPath = entryScreen(entry);
  return screenPath ? isRouteAllowedForRole(screenPath, role) : role === "owner";
}

async function renderHelpAs(role: TeamRole) {
  mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role });
  return renderHelp(role);
}

describe("strona pomocy: pracownik i recepcja", () => {
  it.each(TEAM_ROLES)("rola %s widzi stronę zamiast „Brak uprawnień”", async (role) => {
    await renderHelpAs(role);

    expect(screen.getByRole("heading", { level: 1, name: "Pomoc" })).toBeInTheDocument();
    expect(screen.queryByText("Brak uprawnień do tej sekcji")).not.toBeInTheDocument();
  });

  it.each(TEAM_ROLES)("rola %s nie widzi linku do PDF z pełną treścią dla właściciela", async (role) => {
    await renderHelpAs(role);

    expect(screen.queryByRole("link", { name: HELP_PDF_LABEL })).not.toBeInTheDocument();
  });

  it.each(TEAM_ROLES)("rola %s: bez „Od czego zacząć”, spis treści tylko z widocznych sekcji", async (role) => {
    await renderHelpAs(role);

    expect(
      screen.queryByRole("heading", { level: 2, name: HELP_SECTIONS.start.title })
    ).not.toBeInTheDocument();
    for (const step of START_STEPS) expect(screen.queryByText(step.what)).not.toBeInTheDocument();

    const toc = screen.getByRole("navigation", { name: "Spis treści" });
    const tocHrefs = within(toc)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(tocHrefs).toEqual([
      `#${HELP_SECTIONS.features.id}`,
      `#${HELP_SECTIONS.manual.id}`,
      `#${HELP_SECTIONS.faq.id}`,
    ]);
    for (const href of tocHrefs) expect(document.getElementById(href!.slice(1))).not.toBeNull();
  });

  it.each(TEAM_ROLES)("rola %s widzi dokładnie wpisy o dozwolonych ekranach", async (role) => {
    await renderHelpAs(role);

    for (const feature of FEATURES) {
      const shown = screen.queryByText(feature.benefit) !== null;
      expect(shown, feature.id).toBe(visibleFor(role, feature));
    }
    for (const item of MANUAL) {
      const shown = document.getElementById(`instrukcja-${item.id}`) !== null;
      expect(shown, item.id).toBe(visibleFor(role, item));
    }
    for (const item of FAQ) {
      const shown = screen.queryByText(item.question) !== null;
      expect(shown, item.question).toBe(visibleFor(role, item));
    }
    // Funkcje modułów włącza właściciel — zespół nie dostaje oznaczenia „Włącz w Moduły”.
    expect(screen.queryByText(MODULE_BADGE)).not.toBeInTheDocument();
  });

  it.each(TEAM_ROLES)("rola %s: żaden link nie prowadzi do trasy niedozwolonej dla roli", async (role) => {
    await renderHelpAs(role);
    const panelHrefs = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href") ?? "")
      .filter((href) => href.startsWith("/"));

    expect(panelHrefs.length).toBeGreaterThan(0);
    for (const href of panelHrefs) {
      expect(isRouteAllowedForRole(href, role), href).toBe(true);
    }
  });

  it("pracownik: Dziś, kalendarz, wizyta i galeria; bez klientów, rezerwacji, bonów, ustawień i wyników", async () => {
    await renderHelpAs("employee");

    for (const id of ["ekran-dzis", "kalendarz", "nowa-wizyta", "blokada-czasu", "okienko-wizyty", "przeciaganie"]) {
      expect(document.getElementById(`instrukcja-${id}`), id).not.toBeNull();
    }
    expect(screen.getByRole("link", { name: "Otwórz galerię" })).toHaveAttribute("href", "/dashboard/gallery");
    for (const id of ["karta-klienta", "bony-realizacja", "moduly", "raporty", "link-do-rezerwacji", "ustawienia-sms"]) {
      expect(document.getElementById(`instrukcja-${id}`), id).toBeNull();
    }
    expect(screen.queryByRole("link", { name: "Otwórz ręczną rezerwację" })).not.toBeInTheDocument();
  });

  it("recepcja: klienci, ręczna rezerwacja i realizacja bonu; bez galerii, ustawień i wyników", async () => {
    await renderHelpAs("receptionist");

    for (const id of ["ekran-dzis", "kalendarz", "okienko-wizyty", "karta-klienta", "bony-realizacja"]) {
      expect(document.getElementById(`instrukcja-${id}`), id).not.toBeNull();
    }
    expect(screen.getByRole("link", { name: "Otwórz ręczną rezerwację" })).toHaveAttribute(
      "href",
      "/dashboard/booking"
    );
    expect(screen.queryByRole("link", { name: "Otwórz galerię" })).not.toBeInTheDocument();
    for (const id of ["moduly", "raporty", "bony-sprzedaz", "bony-sprzedaz-salon", "grafik-pracownika", "usluga-szczegoly"]) {
      expect(document.getElementById(`instrukcja-${id}`), id).toBeNull();
    }
  });

  it("recepcja widzi pytanie o zablokowanego klienta, a odblokowanie przypisane właścicielowi", async () => {
    await renderHelpAs("receptionist");

    const question = "Klient mówi, że nie może zarezerwować wizyty online, choć są wolne terminy. Dlaczego?";
    expect(screen.getByText(question)).toBeInTheDocument();
    // „Odblokuj” widzi tylko właściciel (CLIENT_BLOCK_ROLES), więc pomoc nie mówi recepcji „zdejmiesz”.
    expect(document.body).toHaveTextContent(/Blokadę zdejmuje właściciel salonu w karcie klienta/);
    expect(document.body).not.toHaveTextContent(/zdejmiesz/i);
  });

  it("wpisy bez ekranu są tylko dla właściciela", () => {
    expect(visibleFor("employee", {})).toBe(false);
    expect(visibleFor("receptionist", {})).toBe(false);
    expect(visibleFor("owner", {})).toBe(true);
  });

  it("każdy `screen` w content.ts wskazuje stronę panelu", () => {
    const screens = [...FEATURES, ...MANUAL, ...FAQ].flatMap((entry) => (entry.screen ? [entry.screen] : []));

    expect(screens.length).toBeGreaterThan(0);
    for (const screenPath of screens) {
      expect(screenPath === "/dashboard" || screenPath.startsWith("/dashboard/"), screenPath).toBe(true);
      expect(fs.existsSync(path.join(APP_DIR, screenPath, "page.tsx")), screenPath).toBe(true);
    }
  });
});
