/**
 * `/dashboard/start` — szkielet kreatora 4.0 (spec 1.1, PR-1a).
 *
 * - flaga wyłączona → `/dashboard`; konto bez salonu → `/dashboard`;
 * - tylko właściciel (`RoleGate`): pracownik i recepcja widzą brak uprawnień,
 *   bez treści kreatora;
 * - salon demo: komunikat i link do panelu, bez kroków;
 * - tylko do odczytu: `salonReadOnlyMessage` i link do subskrypcji, bez kroków;
 * - właścicielka z pełnym dostępem: pasek „Krok 2 z 3 · Godziny”, link
 *   „Zmień dane salonu” i „Przejdę do panelu” (ciasteczko pominięcia +
 *   przejście na „Dziś” — bez tego „Dziś” odesłałby z powrotem).
 */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WizardStartPage from "@/app/dashboard/start/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { salonReadOnlyMessage } from "@/lib/salon-read-only";

const mocks = vi.hoisted(() => ({
  getSalonContext: vi.fn(),
  readWizardSalonAccess: vi.fn(),
  exitWizardToPanel: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: mocks.getSalonContext }));
vi.mock("@/lib/onboarding/wizard-gate-server", () => ({ readWizardSalonAccess: mocks.readWizardSalonAccess }));
vi.mock("@/lib/onboarding/wizard-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/onboarding/wizard-client")>();
  return { ...actual, exitWizardToPanel: mocks.exitWizardToPanel };
});

type Role = "owner" | "employee" | "receptionist";

function ctx(role: Role, salonId = "salon-1") {
  return { salonId, role, userId: "user-1" };
}

async function renderStart(role: Role) {
  const element = (await WizardStartPage()) as ReactElement;
  render(<RoleProvider role={role}>{element}</RoleProvider>);
}

beforeEach(() => {
  vi.stubEnv("ONBOARDING_WIZARD", "on");
  mocks.getSalonContext.mockResolvedValue(ctx("owner"));
  mocks.readWizardSalonAccess.mockResolvedValue({ state: "trialing", mode: "full", planSlug: "basic", until: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("przekierowania", () => {
  it.each([undefined, "", "On", "true"])("flaga %s → /dashboard, bez zapytań o salon", async (flag) => {
    vi.stubEnv("ONBOARDING_WIZARD", flag);
    await expect(WizardStartPage()).rejects.toThrow("NEXT_REDIRECT:/dashboard");
    expect(mocks.getSalonContext).not.toHaveBeenCalled();
  });

  it("konto bez salonu → /dashboard (tam ekran 1)", async () => {
    mocks.getSalonContext.mockResolvedValue(null);
    await expect(WizardStartPage()).rejects.toThrow("NEXT_REDIRECT:/dashboard");
  });
});

describe("tylko właściciel", () => {
  it.each(["employee", "receptionist"] as const)("%s: karta braku uprawnień, bez kreatora i bez odczytu dostępu", async (role) => {
    mocks.getSalonContext.mockResolvedValue(ctx(role));
    await renderStart(role);

    expect(screen.getByText("Brak uprawnień do tej sekcji")).toBeInTheDocument();
    expect(screen.queryByTestId("wizard-start")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(mocks.readWizardSalonAccess).not.toHaveBeenCalled();
  });
});

describe("właścicielka", () => {
  it("pełny dostęp: krok 2 z 3, „Zmień dane salonu”, bez „Potrzebuję pomocy”", async () => {
    await renderStart("owner");

    expect(screen.getByTestId("wizard-start")).toBeInTheDocument();
    expect(screen.getByText("Krok 2 z 3 · Godziny")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByRole("heading", { name: "Kiedy przyjmujesz?" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Zmień dane salonu" })).toHaveAttribute(
      "href",
      "/dashboard/settings/salon"
    );
    expect(screen.queryByText("Potrzebuję pomocy")).toBeNull();
  });

  it("„Przejdę do panelu” wychodzi z kreatora (ciasteczko i przejście: onboarding-wizard-client.test.ts)", async () => {
    await renderStart("owner");
    await userEvent.setup().click(screen.getByRole("button", { name: "Przejdę do panelu" }));

    expect(mocks.exitWizardToPanel).toHaveBeenCalledTimes(1);
  });

  it("salon demo: komunikat i link do panelu, bez kroków i bez odczytu dostępu", async () => {
    mocks.getSalonContext.mockResolvedValue(ctx("owner", DEMO_SALON_ID));
    await renderStart("owner");

    expect(screen.getByText("To salon demonstracyjny — kreator jest dla nowych salonów.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Przejdź do panelu" })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(mocks.readWizardSalonAccess).not.toHaveBeenCalled();
  });

  it("tylko do odczytu: komunikat trybu i link do subskrypcji, bez kroków", async () => {
    mocks.readWizardSalonAccess.mockResolvedValue({ state: "expired", mode: "read_only", planSlug: null, until: null });
    await renderStart("owner");

    expect(screen.getByText(salonReadOnlyMessage("expired", "staff"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Przejdź do subskrypcji" })).toHaveAttribute("href", "/dashboard/subscription");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
