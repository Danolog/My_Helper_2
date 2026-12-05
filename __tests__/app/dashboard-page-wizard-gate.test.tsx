/**
 * „Dziś” (`src/app/dashboard/page.tsx`) — przekierowanie do kreatora 4.0
 * (spec 1.1, sekcja 4, D2). Strona jest komponentem serwerowym tylko dla
 * bramki; treść kliencka w `today-client.tsx` (tu atrapa).
 *
 * - konto bez salonu (`allowed: false`): nic (ekran 1 renderuje layout);
 * - flaga wyłączona: bez przekierowania i bez zapytania o kontekst salonu;
 * - flaga włączona: przekierowanie tylko, gdy `shouldOpenWizardFor` = tak;
 *   pracownik i recepcja — bez pytania o bramkę;
 * - `wizardOn` trafia do treści klienckiej (ekran 1 przy braku salonu).
 */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";

const mocks = vi.hoisted(() => ({
  requireDashboardAccess: vi.fn(),
  getSalonContext: vi.fn(),
  shouldOpenWizardFor: vi.fn(),
  todayProps: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/session", () => ({ requireDashboardAccess: mocks.requireDashboardAccess }));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: mocks.getSalonContext }));
vi.mock("@/lib/onboarding/wizard-gate-server", () => ({ shouldOpenWizardFor: mocks.shouldOpenWizardFor }));
vi.mock("@/app/dashboard/today-client", () => ({
  default: (props: Record<string, unknown>) => {
    mocks.todayProps(props);
    return <div data-testid="today" />;
  },
}));

const OWNER_CTX = { salonId: "salon-1", role: "owner", userId: "user-1" };

beforeEach(() => {
  vi.stubEnv("SLOT_ANNOUNCEMENTS", "");
  mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role: "owner" });
  mocks.getSalonContext.mockResolvedValue(OWNER_CTX);
  mocks.shouldOpenWizardFor.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

async function renderPage() {
  const element = (await DashboardPage()) as ReactElement | null;
  if (element) render(element);
  return element;
}

describe("flaga SLOT_ANNOUNCEMENTS", () => {
  it('"on" → „Dziś” z wejściem do „Ogłoś okienko”', async () => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
    await renderPage();
    expect(mocks.todayProps).toHaveBeenCalledWith({ wizardOn: false, slotAnnouncementsOn: true, marketingConsentOn: false });
  });
});

describe("flaga ONBOARDING_WIZARD wyłączona", () => {
  it("właścicielka bez usług: „Dziś” bez przekierowania, bez zapytań o salon", async () => {
    await renderPage();

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.getSalonContext).not.toHaveBeenCalled();
    expect(mocks.shouldOpenWizardFor).not.toHaveBeenCalled();
    expect(screen.getByTestId("today")).toBeInTheDocument();
    expect(mocks.todayProps).toHaveBeenCalledWith({ wizardOn: false, slotAnnouncementsOn: false, marketingConsentOn: false });
  });
});

describe("flaga ONBOARDING_WIZARD włączona", () => {
  beforeEach(() => {
    vi.stubEnv("ONBOARDING_WIZARD", "on");
  });

  it("bramka mówi tak → przekierowanie na /dashboard/start", async () => {
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/dashboard/start");
    expect(mocks.shouldOpenWizardFor).toHaveBeenCalledWith(OWNER_CTX);
  });

  it("bramka mówi nie (usługi, ciasteczko, demo, tylko do odczytu) → „Dziś” z wizardOn", async () => {
    mocks.shouldOpenWizardFor.mockResolvedValue(false);
    await renderPage();

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.todayProps).toHaveBeenCalledWith({ wizardOn: true, slotAnnouncementsOn: false, marketingConsentOn: false });
  });

  it.each(["employee", "receptionist"] as const)("%s: bez przekierowania i bez pytania o bramkę", async (role) => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: true, role });
    await renderPage();

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.shouldOpenWizardFor).not.toHaveBeenCalled();
    expect(screen.getByTestId("today")).toBeInTheDocument();
  });
});

describe("konto bez salonu (allowed: false)", () => {
  it.each([undefined, "on"])("flaga %s: strona nic nie renderuje (ekran 1 jest w layoucie)", async (flag) => {
    vi.stubEnv("ONBOARDING_WIZARD", flag);
    mocks.requireDashboardAccess.mockResolvedValue({ session: {}, allowed: false, role: null });

    expect(await renderPage()).toBeNull();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.getSalonContext).not.toHaveBeenCalled();
  });
});
