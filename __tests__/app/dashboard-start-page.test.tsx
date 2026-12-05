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
 *   przejście na „Dziś” — bez tego „Dziś” odesłałby z powrotem);
 * - przebieg ekranów w powłoce: „Dalej” (zapis) albo „Ustawię później” →
 *   „Gotowe” (pełny pasek, ostrzeżenie 4.8 tylko po pominięciu), „Wstecz”
 *   z „Gotowe” wraca do godzin (ekran 3 dochodzi w PR-2); dymek instalacji
 *   aplikacji wyciszony, dopóki kreator jest na ekranie (K-PWA).
 *
 * Ekrany 2 i 4 mają własne testy (WizardHoursScreen, WizardReadyScreen);
 * tu atrapy odczytów (`fetch`), zapisów (`mutationFetch`) i sesji.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WizardStartPage from "@/app/dashboard/start/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import { mutationFetch } from "@/lib/api-client";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { HOURS_SCREEN_COPY, READY_SCREEN_COPY } from "@/lib/onboarding/wizard-copy";
import { suppressInstallPrompt, useInstallPromptSuppressed } from "@/lib/pwa/install-prompt-visibility";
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
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "user-1", name: "Anna Kowalska" } }, isPending: false }),
}));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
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

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/employees") return json({ success: true, data: [] });
    if (url === "/api/salons/mine") return json({ success: true, salon: { slug: "studio-anny", industryType: "nails" } });
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
  vi.stubEnv("ONBOARDING_WIZARD", "on");
  mocks.getSalonContext.mockResolvedValue(ctx("owner"));
  mocks.readWizardSalonAccess.mockResolvedValue({ state: "trialing", mode: "full", planSlug: "basic", until: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

/** Odczyt wyciszenia dymka instalacji obok kreatora. */
function SuppressionProbe() {
  return <span data-testid="pwa-suppressed">{String(useInstallPromptSuppressed())}</span>;
}

describe("przebieg ekranów", () => {
  it("„Dalej” po zapisie godzin → „Gotowe”: pełny pasek, link, bez ostrzeżenia; „Wstecz” wraca do godzin", async () => {
    vi.mocked(mutationFetch)
      .mockResolvedValueOnce(json({ success: true, data: { id: "emp-new" } }, 201))
      .mockResolvedValueOnce(json({ success: true, data: [] }));
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.next }));

    expect(await screen.findByRole("heading", { name: READY_SCREEN_COPY.title })).toHaveFocus();
    expect(JSON.parse(String(vi.mocked(mutationFetch).mock.calls[0]?.[1]?.body))).toMatchObject({ salonId: "salon-1" });
    expect(screen.getByText("Gotowe — wszystkie kroki za Tobą")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    expect(await screen.findByLabelText(READY_SCREEN_COPY.linkLabel)).toHaveValue("https://app.example.com/s/studio-anny");
    expect(screen.queryByTestId("wizard-ready-hours-skipped")).toBeNull();
    expect(screen.queryByRole("link", { name: HOURS_SCREEN_COPY.changeSalonData })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Wstecz" }));
    expect(await screen.findByRole("heading", { name: HOURS_SCREEN_COPY.title })).toHaveFocus();
    expect(screen.getByText("Krok 2 z 3 · Godziny")).toBeInTheDocument();
  });

  it("„Ustawię później” → „Gotowe” z ostrzeżeniem 4.8; „Ustaw godziny” wraca do godzin", async () => {
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.skip }));
    expect(await screen.findByTestId("wizard-ready-hours-skipped")).toHaveTextContent(
      READY_SCREEN_COPY.hoursSkipped("nails")
    );
    expect(mutationFetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: READY_SCREEN_COPY.setHours }));
    expect(await screen.findByRole("heading", { name: HOURS_SCREEN_COPY.title })).toBeInTheDocument();
  });

  it("„Przejdź do panelu” na „Gotowe” wychodzi z ciasteczkiem pominięcia (salon bez usług)", async () => {
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });
    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.skip }));
    await user.click(await screen.findByRole("button", { name: READY_SCREEN_COPY.goToPanel }));
    expect(mocks.exitWizardToPanel).toHaveBeenCalledTimes(1);
  });

  it("dymek instalacji aplikacji wyciszony, dopóki kreator jest na ekranie (K-PWA)", async () => {
    const element = (await WizardStartPage()) as ReactElement;
    const { unmount } = render(
      <RoleProvider role="owner">
        {element}
        <SuppressionProbe />
      </RoleProvider>
    );
    await waitFor(() => expect(screen.getByTestId("pwa-suppressed")).toHaveTextContent("true"));
    unmount();
    // Po zdjęciu kreatora wyciszenie znika (nowy ekran zgłasza własne).
    const release = suppressInstallPrompt();
    release();
    render(<SuppressionProbe />);
    expect(screen.getByTestId("pwa-suppressed")).toHaveTextContent("false");
  });
});
