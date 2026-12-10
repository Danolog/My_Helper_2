/**
 * Layout panelu (`src/app/dashboard/layout.tsx`) a konto bez salonu.
 *
 * Konto bez salonu i bez aktywnego powiązania pracownika (`allowed: false`
 * z `requireDashboardAccess`) widzi wyłącznie ekran 1 kreatora 4.0
 * (`SalonSetupScreen`, zakładanie salonu): bez paska
 * bocznego, bez nawigacji i bez treści podstrony (`children`), niezależnie
 * od tego, czy to `/dashboard`, czy dowolna podstrona `/dashboard/*` — layout
 * jest wspólny. Do tego link „Jestem klientem” do portalu klienta
 * (`clientHomePath()`) — przekazany do ekranu 1, który rysuje go nad stopką.
 *
 * Właściciel i pracownik z aktywnym powiązaniem (`allowed: true`) widzą panel
 * jak dotychczas — poza kreatorem `/dashboard/start`, który dostaje samą
 * treść bez nawigacji panelu (D3, `DashboardChrome`). Atrapy: sesja,
 * kontekst salonu, moduły, ścieżka (`usePathname`) i komponenty nawigacji
 * panelu (renderują znaczniki zamiast prawdziwego UI).
 */
import type { ReactElement, ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DashboardLayout from "@/app/dashboard/layout";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const mocks = vi.hoisted(() => ({
  requireDashboardAccess: vi.fn(),
  getSalonContext: vi.fn(),
  getSalonModules: vi.fn(),
  getSalonPlanScope: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  promptProps: vi.fn(),
  pathname: "/dashboard",
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => mocks.pathname }));
vi.mock("@/lib/session", () => ({ requireDashboardAccess: mocks.requireDashboardAccess }));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: mocks.getSalonContext }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: mocks.getSalonModules }));
vi.mock("@/lib/server/plan-gate", () => ({ getSalonPlanScope: mocks.getSalonPlanScope }));
vi.mock("@/components/onboarding/salon-setup-screen", () => ({
  SalonSetupScreen: (props: Record<string, unknown>) => {
    mocks.promptProps(props);
    return <div data-testid="create-salon-prompt" />;
  },
}));
vi.mock("@/components/dashboard/command-palette", () => ({
  CommandPalette: () => <div data-testid="command-palette" />,
}));
vi.mock("@/components/dashboard/dashboard-bottom-nav", () => ({
  DashboardBottomNav: () => <div data-testid="bottom-nav" />,
}));
vi.mock("@/components/dashboard/dashboard-breadcrumbs", () => ({
  DashboardBreadcrumbs: () => <div data-testid="breadcrumbs" />,
}));
vi.mock("@/components/dashboard/dashboard-sidebar", () => ({
  DashboardSidebar: () => <div data-testid="sidebar" />,
  DashboardMobileHeader: () => <div data-testid="mobile-header" />,
}));
vi.mock("@/components/dashboard/modules-provider", () => ({
  ModulesProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/dashboard/role-provider", () => ({
  RoleProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const SESSION = {
  session: { id: "sess-1", token: "secret-session-token", userId: "user-1" },
  user: { id: "user-1", name: "Anna", email: "anna@example.com" },
};

async function renderLayout(subpage: string) {
  const element = (await DashboardLayout({
    children: <div data-testid="subpage">{subpage}</div>,
  })) as ReactElement;
  render(element);
}

beforeEach(() => {
  mocks.pathname = "/dashboard";
  mocks.getSalonContext.mockResolvedValue(null);
  mocks.getSalonModules.mockResolvedValue({});
  mocks.getSalonPlanScope.mockResolvedValue("pro");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("konto bez salonu (allowed: false)", () => {
  beforeEach(() => {
    mocks.requireDashboardAccess.mockResolvedValue({
      session: SESSION,
      allowed: false,
      role: null,
    });
  });

  it.each(["/dashboard", "/dashboard/appointments", "/dashboard/settings/modules"])(
    "%s: tylko zakładanie salonu, bez przekierowania, paska bocznego i podstrony",
    async (subpage) => {
      await renderLayout(subpage);

      expect(mocks.redirect).not.toHaveBeenCalled();
      expect(screen.getByTestId("create-salon-prompt")).toBeInTheDocument();
      expect(screen.queryByTestId("subpage")).toBeNull();
      expect(screen.queryByTestId("sidebar")).toBeNull();
      expect(screen.queryByTestId("mobile-header")).toBeNull();
      expect(screen.queryByTestId("breadcrumbs")).toBeNull();
      expect(screen.queryByTestId("bottom-nav")).toBeNull();
      expect(screen.queryByTestId("command-palette")).toBeNull();
    }
  );

  it("link „Jestem klientem” prowadzi do portalu klienta (katalog zamrożony: „Moje wizyty”) — rysuje go ekran 1 nad stopką (N4)", async () => {
    await renderLayout("/dashboard");

    expect(mocks.promptProps.mock.calls[0]?.[0]).toMatchObject({ clientPortalHref: "/appointments" });
  });

  it("do komponentu klienckiego nie trafia nic z sesji (ani token, ani imię, ani e-mail), tylko stan flagi kreatora i adres portalu", async () => {
    await renderLayout("/dashboard");

    expect(mocks.promptProps).toHaveBeenCalledTimes(1);
    expect(mocks.promptProps.mock.calls[0]?.[0]).toEqual({
      // ONBOARDING_WIZARD i OWNER_MARKETING_CONSENT nie są ustawione w testach: flagi wyłączone.
      wizardOn: false,
      clientPortalHref: "/appointments",
      marketingConsentOn: false,
    });
  });

  it.each([
    ["on", true],
    ["On", false],
    ["true", false],
  ])("OWNER_MARKETING_CONSENT=%s → marketingConsentOn %s (tylko dokładnie „on”)", async (value, expected) => {
    vi.stubEnv("OWNER_MARKETING_CONSENT", value);
    await renderLayout("/dashboard");

    expect(mocks.promptProps.mock.calls[0]?.[0]).toMatchObject({ marketingConsentOn: expected });
  });

  it.each([
    ["on", true],
    ["On", false],
    ["true", false],
  ])("ONBOARDING_WIZARD=%s → wizardOn %s (tylko dokładnie „on”)", async (value, expected) => {
    vi.stubEnv("ONBOARDING_WIZARD", value);
    await renderLayout("/dashboard");

    expect(mocks.promptProps.mock.calls[0]?.[0]).toEqual({
      wizardOn: expected,
      clientPortalHref: "/appointments",
      marketingConsentOn: false,
    });
  });

  it("kreator otwarty ręcznie bez salonu: też tylko ekran 1, bez podstrony", async () => {
    mocks.pathname = "/dashboard/start";
    await renderLayout("/dashboard/start");

    expect(screen.getByTestId("create-salon-prompt")).toBeInTheDocument();
    expect(screen.queryByTestId("subpage")).toBeNull();
  });

  it("nie pyta o kontekst salonu ani o moduły", async () => {
    await renderLayout("/dashboard");

    expect(mocks.getSalonContext).not.toHaveBeenCalled();
    expect(mocks.getSalonModules).not.toHaveBeenCalled();
    expect(mocks.getSalonPlanScope).not.toHaveBeenCalled();
  });
});

describe.each([
  ["właściciel z salonem", "owner"],
  ["pracownik z aktywnym powiązaniem", "employee"],
  ["recepcja z aktywnym powiązaniem", "receptionist"],
] as const)("%s (allowed: true)", (_label, role) => {
  beforeEach(() => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role });
    mocks.getSalonContext.mockResolvedValue({ salonId: "salon-1", role });
  });

  it("panel bez zmian: pasek boczny i podstrona, bez zakładania salonu", async () => {
    await renderLayout("/dashboard/appointments");

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(screen.getByTestId("subpage")).toHaveTextContent("/dashboard/appointments");
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("bottom-nav")).toBeInTheDocument();
    expect(screen.queryByTestId("create-salon-prompt")).toBeNull();
    expect(screen.queryByRole("link", { name: /Jestem klientem/ })).toBeNull();
    expect(mocks.getSalonModules).toHaveBeenCalledWith("salon-1");
  });
});

describe("salon demonstracyjny w panelu", () => {
  beforeEach(() => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role: "owner" });
  });

  it.each(["owner", "employee"] as const)("%s salonu demo → pasek panelu nad podstroną", async (role) => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role });
    mocks.getSalonContext.mockResolvedValue({ salonId: DEMO_SALON_ID, role });

    await renderLayout("/dashboard");

    expect(screen.getByTestId("demo-salon-banner")).toHaveAttribute("data-variant", "panel");
    expect(screen.getByTestId("subpage")).toBeInTheDocument();
  });

  it("zwykły salon → bez paska demo", async () => {
    mocks.getSalonContext.mockResolvedValue({ salonId: "salon-1", role: "owner" });

    await renderLayout("/dashboard");

    expect(screen.queryByTestId("demo-salon-banner")).toBeNull();
  });

  it("konto bez salonu → bez paska demo", async () => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: false, role: null });

    await renderLayout("/dashboard");

    expect(screen.queryByTestId("demo-salon-banner")).toBeNull();
  });
});

describe("kreator /dashboard/start (DashboardChrome, D3)", () => {
  beforeEach(() => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role: "owner" });
    mocks.getSalonContext.mockResolvedValue({ salonId: "salon-1", role: "owner" });
  });

  it.each(["/dashboard/start", "/dashboard/start/uslugi"])(
    "%s: treść bez paska bocznego, nagłówka, okruszków, dolnej nawigacji i palety",
    async (path) => {
      mocks.pathname = path;
      await renderLayout(path);

      expect(screen.getByTestId("subpage")).toHaveTextContent(path);
      expect(screen.queryByTestId("sidebar")).toBeNull();
      expect(screen.queryByTestId("mobile-header")).toBeNull();
      expect(screen.queryByTestId("breadcrumbs")).toBeNull();
      expect(screen.queryByTestId("bottom-nav")).toBeNull();
      expect(screen.queryByTestId("command-palette")).toBeNull();
    }
  );

  it("kreator w salonie demo: bez paska demo (komunikat pokazuje kreator)", async () => {
    mocks.pathname = "/dashboard/start";
    mocks.getSalonContext.mockResolvedValue({ salonId: DEMO_SALON_ID, role: "owner" });
    await renderLayout("/dashboard/start");

    expect(screen.queryByTestId("demo-salon-banner")).toBeNull();
  });

  it.each(["/dashboard", "/dashboard/clients", "/dashboard/starter"])(
    "%s: pełna nawigacja panelu",
    async (path) => {
      mocks.pathname = path;
      await renderLayout(path);

      expect(screen.getByTestId("subpage")).toBeInTheDocument();
      expect(screen.getByTestId("sidebar")).toBeInTheDocument();
      expect(screen.getByTestId("mobile-header")).toBeInTheDocument();
      expect(screen.getByTestId("breadcrumbs")).toBeInTheDocument();
      expect(screen.getByTestId("bottom-nav")).toBeInTheDocument();
      expect(screen.getByTestId("command-palette")).toBeInTheDocument();
    }
  );
});
