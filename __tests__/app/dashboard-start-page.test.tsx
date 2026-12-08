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
 * - ekran startowy z danych API: brak grafiku → „Godziny”, brak usług →
 *   „Usługi”, reszta → „Gotowe”; odświeżenie na „Gotowe” (`?krok=gotowe`)
 *   zostaje na „Gotowe”; błąd odczytu → „Godziny”;
 * - przebieg ekranów w powłoce: „Godziny” („Dalej” albo „Ustawię później”)
 *   → „Usługi” (ostrzeżenie 3.12 po pominięciu godzin) → „Gotowe” (pełny
 *   pasek, ostrzeżenie 4.8 tylko bez godzin); „Wstecz” 4 → 3 → 2; dymek
 *   instalacji aplikacji wyciszony, dopóki kreator jest na ekranie.
 *
 * Ekrany 2–4 mają własne testy (WizardHoursScreen, WizardServicesScreen, WizardReadyScreen);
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
import { HOURS_SCREEN_COPY, READY_SCREEN_COPY, SERVICES_SCREEN_COPY } from "@/lib/onboarding/wizard-copy";
import { suppressInstallPrompt, useInstallPromptSuppressed } from "@/lib/pwa/install-prompt-visibility";
import { salonReadOnlyMessage } from "@/lib/salon-read-only";

const mocks = vi.hoisted(() => ({
  getSalonContext: vi.fn(),
  readWizardSalonAccess: vi.fn(),
  exitWizardToPanel: vi.fn(),
  track: vi.fn(),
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
vi.mock("@/lib/onboarding/track-event", () => ({ trackOnboardingEvent: mocks.track }));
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

/*
 * Fokus na tytule ekranu, znacznik „Gotowe” w adresie i zdarzenie
 * `wizard_completed` ustawiają efekty po renderze. `findBy…` może oddać nowy
 * ekran, zanim React je wykona (pod obciążeniem CI), więc ich skutki czekamy
 * przez `waitFor`, a nie odczytujemy od razu.
 */
async function expectFocusedHeading(name: string) {
  await waitFor(() => expect(screen.getByRole("heading", { name })).toHaveFocus());
}

async function expectSearch(search: string) {
  await waitFor(() => expect(window.location.search).toBe(search));
}

const trackedEvents = () => mocks.track.mock.calls.map(([event]) => event);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PROVIDER = { id: "emp-1", firstName: "Anna", lastName: "Kowalska", role: "employee", isActive: true, userId: "user-1" };
const WEEKDAY = [{ dayOfWeek: 1, startTime: "09:00:00", endTime: "17:00:00" }];

interface SalonData {
  employees?: unknown[];
  schedule?: unknown[];
  /** Kolejne odczyty `GET /api/services` (ostatni powtarzany). */
  services?: unknown[][];
  servicesStatus?: number;
}

function stubSalon({ employees = [], schedule = [], services = [[]], servicesStatus = 200 }: SalonData = {}) {
  let servicesReads = 0;
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/employees") return json({ success: true, data: employees });
    if (url.startsWith("/api/work-schedules?employeeId=")) return json({ success: true, data: schedule });
    if (url === "/api/services") {
      if (servicesStatus !== 200) return json({ success: false }, servicesStatus);
      const data = services[Math.min(servicesReads, services.length - 1)] ?? [];
      servicesReads += 1;
      return json({ success: true, data });
    }
    if (url === "/api/salons/mine") return json({ success: true, salon: { slug: "studio-anny", industryType: "nails" } });
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
  window.history.replaceState(null, "", "/dashboard/start");
  stubSalon();
  vi.stubEnv("ONBOARDING_WIZARD", "on");
  mocks.getSalonContext.mockResolvedValue(ctx("owner"));
  mocks.readWizardSalonAccess.mockResolvedValue({ state: "trialing", mode: "full", planSlug: "basic", until: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // clearAllMocks zostawia niezużyte mockResolvedValueOnce — test przerwany w połowie
  // przebiegu oddałby swoje odpowiedzi zapisu następnemu testowi.
  vi.mocked(mutationFetch).mockReset();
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

    expect(await screen.findByTestId("wizard-start")).toBeInTheDocument();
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
    await userEvent.setup().click(await screen.findByRole("button", { name: "Przejdę do panelu" }));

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

describe("ekran startowy z danych API", () => {
  it("przed odczytem: szkielet z tekstem dla czytnika", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    await renderStart("owner");
    expect(screen.getByTestId("wizard-start-loading")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("grafik jest, usług brak → „Usługi” (krok 3 z 3), bez ostrzeżenia o godzinach", async () => {
    stubSalon({ employees: [PROVIDER], schedule: WEEKDAY });
    await renderStart("owner");
    expect(await screen.findByText("Krok 3 z 3 · Usługi")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    expect(await screen.findByTestId("wizard-services-list")).toBeInTheDocument();
    expect(screen.queryByTestId("wizard-services-hours-missing")).toBeNull();
  });

  it("grafik i usługi → „Gotowe”, znacznik w adresie", async () => {
    stubSalon({ employees: [PROVIDER], schedule: WEEKDAY, services: [[{ id: "s1", name: "Manicure" }]] });
    await renderStart("owner");
    expect(await screen.findByRole("heading", { name: READY_SCREEN_COPY.title })).toBeInTheDocument();
    await expectSearch("?krok=gotowe");
  });

  it("usługi bez grafiku → „Godziny”", async () => {
    stubSalon({ services: [[{ id: "s1", name: "Manicure" }]] });
    await renderStart("owner");
    expect(await screen.findByText("Krok 2 z 3 · Godziny")).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("odświeżenie na „Gotowe” (godziny pominięte) zostaje na „Gotowe” z ostrzeżeniem 4.8", async () => {
    window.history.replaceState(null, "", "/dashboard/start?krok=gotowe");
    stubSalon({ services: [[{ id: "s1", name: "Manicure" }]] });
    await renderStart("owner");
    expect(await screen.findByRole("heading", { name: READY_SCREEN_COPY.title })).toBeInTheDocument();
    expect(await screen.findByTestId("wizard-ready-hours-skipped")).toBeInTheDocument();
  });

  it("błąd odczytu → „Godziny”", async () => {
    stubSalon({ servicesStatus: 500 });
    await renderStart("owner");
    expect(await screen.findByText("Krok 2 z 3 · Godziny")).toBeInTheDocument();
  });
});

/** Odczyt wyciszenia dymka instalacji obok kreatora. */
function SuppressionProbe() {
  return <span data-testid="pwa-suppressed">{String(useInstallPromptSuppressed())}</span>;
}

const created = (id: string) => json({ success: true, data: { id } }, 201);

/** Ekran „Usługi”: zostawia tylko pierwszą pozycję listy z ceną i zapisuje. */
async function addOneService(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByTestId("wizard-services-list");
  for (const name of ["Manicure klasyczny", "Uzupełnienie żelu", "Pedicure hybrydowy"]) {
    await user.click(screen.getByRole("checkbox", { name: SERVICES_SCREEN_COPY.rowSelect(name) }));
  }
  await user.type(screen.getByRole("textbox", { name: SERVICES_SCREEN_COPY.rowPrice("Manicure hybrydowy") }), "120,50");
  await user.click(screen.getByRole("button", { name: SERVICES_SCREEN_COPY.submit(1) }));
}

describe("przebieg ekranów", () => {
  it("„Dalej” → „Usługi” → „Dodaj usługi” → „Gotowe”; „Wstecz” 4 → 3 → 2", async () => {
    vi.mocked(mutationFetch)
      .mockResolvedValueOnce(created("emp-new"))
      .mockResolvedValueOnce(json({ success: true, data: [] }))
      .mockResolvedValueOnce(created("svc-1"));
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.next }));
    await expectFocusedHeading(SERVICES_SCREEN_COPY.title);
    expect(JSON.parse(String(vi.mocked(mutationFetch).mock.calls[0]?.[1]?.body))).toMatchObject({ salonId: "salon-1" });
    expect(screen.getByText("Krok 3 z 3 · Usługi")).toBeInTheDocument();
    expect(screen.queryByTestId("wizard-services-hours-missing")).toBeNull();

    await addOneService(user);
    await expectFocusedHeading(READY_SCREEN_COPY.title);
    expect(JSON.parse(String(vi.mocked(mutationFetch).mock.calls[2]?.[1]?.body))).toEqual({
      salonId: "salon-1",
      name: "Manicure hybrydowy",
      basePrice: 120.5,
      baseDuration: 60,
    });
    expect(screen.getByText("Gotowe — wszystkie kroki za Tobą")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    expect(await screen.findByLabelText(READY_SCREEN_COPY.linkLabel)).toHaveValue("https://app.example.com/s/studio-anny");
    expect(screen.queryByTestId("wizard-ready-hours-skipped")).toBeNull();
    await expectSearch("?krok=gotowe");

    await user.click(screen.getByRole("button", { name: "Wstecz" }));
    await expectFocusedHeading(SERVICES_SCREEN_COPY.title);
    await expectSearch("");

    await user.click(screen.getByRole("button", { name: "Wstecz" }));
    await expectFocusedHeading(HOURS_SCREEN_COPY.title);
    expect(screen.getByText("Krok 2 z 3 · Godziny")).toBeInTheDocument();
  });

  it("„Ustawię później” → „Usługi” z 3.12; „Ustaw godziny” wraca; „Gotowe” z ostrzeżeniem 4.8", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce(created("svc-1"));
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.skip }));
    expect(await screen.findByTestId("wizard-services-hours-missing")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: SERVICES_SCREEN_COPY.setHours }));
    expect(await screen.findByRole("heading", { name: HOURS_SCREEN_COPY.title })).toBeInTheDocument();

    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });
    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.skip }));
    await addOneService(user);
    expect(await screen.findByTestId("wizard-ready-hours-skipped")).toHaveTextContent(
      READY_SCREEN_COPY.hoursSkipped("nails")
    );
    expect(mutationFetch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: READY_SCREEN_COPY.setHours }));
    expect(await screen.findByRole("heading", { name: HOURS_SCREEN_COPY.title })).toBeInTheDocument();
  });

  it("salon z usługą bez godzin: „Gotowe” → „Ustaw godziny” → zapis godzin → „Usługi” → „Dalej” bez dopisywania", async () => {
    window.history.replaceState(null, "", "/dashboard/start?krok=gotowe");
    stubSalon({ services: [[{ id: "s1", name: "Konsultacja" }]] });
    vi.mocked(mutationFetch)
      .mockResolvedValueOnce(created("emp-new"))
      .mockResolvedValueOnce(json({ success: true, data: [] }));
    const user = userEvent.setup();
    await renderStart("owner");

    expect(await screen.findByTestId("wizard-ready-hours-skipped")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: READY_SCREEN_COPY.setHours }));
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });
    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.next }));

    await expectFocusedHeading(SERVICES_SCREEN_COPY.title);
    await screen.findByTestId("wizard-services-list");
    expect(screen.queryByTestId("wizard-services-hours-missing")).toBeNull();
    const next = screen.getByRole("button", { name: SERVICES_SCREEN_COPY.next });
    await user.click(next);

    await expectFocusedHeading(READY_SCREEN_COPY.title);
    expect(screen.queryByTestId("wizard-ready-hours-skipped")).toBeNull();
    expect(mutationFetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(mutationFetch).mock.calls.map(([url]) => url)).not.toContain("/api/services");
  });

  it("zdarzenia pomiaru: start z miejscem wejścia, zapis kroków, ukończenie raz (spec 7.3)", async () => {
    window.history.replaceState(null, "", "/dashboard/start?wejscie=po_zalozeniu");
    vi.mocked(mutationFetch)
      .mockResolvedValueOnce(created("emp-new"))
      .mockResolvedValueOnce(json({ success: true, data: [] }))
      .mockResolvedValueOnce(created("svc-1"));
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });
    // Parametr wejścia zdjęty z adresu (odświeżenie = wejście ręczne).
    expect(window.location.search).toBe("");

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.next }));
    await screen.findByRole("heading", { name: SERVICES_SCREEN_COPY.title });
    await addOneService(user);
    await screen.findByRole("heading", { name: READY_SCREEN_COPY.title });
    // Powrót z „Gotowe” nie wysyła żadnego zdarzenia.
    await user.click(screen.getByRole("button", { name: "Wstecz" }));
    await screen.findByRole("heading", { name: SERVICES_SCREEN_COPY.title });

    await waitFor(() =>
      expect(trackedEvents()).toEqual([
        { name: "wizard_started", props: { entry: "po_zalozeniu" } },
        { name: "wizard_step_completed", step: "godziny" },
        { name: "wizard_step_completed", step: "uslugi", props: { method: expect.any(String), count: 1 } },
        { name: "wizard_completed", props: { schedule_set: true, services: 1 } },
      ])
    );
    // Bez danych osobowych i bez nazw usług w zdarzeniach.
    expect(JSON.stringify(trackedEvents())).not.toMatch(/Manicure|Anna|studio-anny|salon-1/);
  });

  it("zdarzenia pomiaru: „Ustawię później” → wizard_step_skipped; ukończenie bez grafiku", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce(created("svc-1"));
    const user = userEvent.setup();
    await renderStart("owner");
    await screen.findByRole("list", { name: HOURS_SCREEN_COPY.weekLabel });

    await user.click(screen.getByRole("button", { name: HOURS_SCREEN_COPY.skip }));
    await screen.findByRole("heading", { name: SERVICES_SCREEN_COPY.title });
    await addOneService(user);
    await screen.findByRole("heading", { name: READY_SCREEN_COPY.title });

    await waitFor(() =>
      expect(trackedEvents()).toEqual([
        { name: "wizard_started", props: { entry: "reczne" } },
        { name: "wizard_step_skipped", step: "godziny" },
        { name: "wizard_step_completed", step: "uslugi", props: { method: expect.any(String), count: 1 } },
        { name: "wizard_completed", props: { schedule_set: false, services: 1 } },
      ])
    );
  });

  it.each([
    ["grafik bez usług → wznowienie na „Usługi”", { employees: [PROVIDER], schedule: WEEKDAY }, { step: "uslugi" }],
    ["usługi bez grafiku → wznowienie na „Godziny”", { services: [[{ id: "s1", name: "Manicure" }]] }, { step: "godziny" }],
  ] as const)("zdarzenia pomiaru: %s", async (_n, salon, extra) => {
    stubSalon(salon as unknown as SalonData);
    await renderStart("owner");
    await waitFor(() => expect(mocks.track).toHaveBeenCalled());
    expect(mocks.track.mock.calls[0]?.[0]).toEqual({ name: "wizard_resumed", ...extra });
  });

  it("zdarzenia pomiaru: grafik i usługi → wizard_resumed bez kroku, potem wizard_completed bez liczby usług", async () => {
    stubSalon({ employees: [PROVIDER], schedule: WEEKDAY, services: [[{ id: "s1", name: "Manicure" }]] });
    await renderStart("owner");
    await screen.findByRole("heading", { name: READY_SCREEN_COPY.title });
    await waitFor(() => expect(mocks.track).toHaveBeenCalledTimes(2));
    expect(mocks.track.mock.calls.map(([event]) => event)).toEqual([
      { name: "wizard_resumed" },
      { name: "wizard_completed", props: { schedule_set: true } },
    ]);
  });

  it("„Przejdź do panelu” na „Gotowe” wychodzi z ciasteczkiem pominięcia", async () => {
    stubSalon({ employees: [PROVIDER], schedule: WEEKDAY, services: [[{ id: "s1", name: "Manicure" }]] });
    const user = userEvent.setup();
    await renderStart("owner");
    await user.click(await screen.findByRole("button", { name: READY_SCREEN_COPY.goToPanel }));
    expect(mocks.exitWizardToPanel).toHaveBeenCalledTimes(1);
  });

  it("dymek instalacji aplikacji wyciszony, dopóki kreator jest na ekranie", async () => {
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
