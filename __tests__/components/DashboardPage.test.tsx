import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import type { DashboardStats } from "@/components/dashboard/dashboard-types";

// Stała referencja — efekt strony zależy od obiektu sesji.
const SESSION = { session: { id: "s1" }, user: { id: "u1", name: "Test" } };

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: SESSION, isPending: false }),
}));
const subscription = vi.hoisted(() => ({ loading: false, readOnly: false }));
vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => ({ aiAvailable: false, loading: subscription.loading, readOnly: subscription.readOnly }),
}));
// Karty z własnymi zapytaniami, nieistotne dla tych przypadków.
vi.mock("@/components/dashboard/dashboard-trial-banner", () => ({ DashboardTrialBanner: () => null }));
vi.mock("@/components/dashboard/dashboard-deposits-pending", () => ({ DashboardDepositsPending: () => null }));
vi.mock("@/components/dashboard/dashboard-sms-outbox", () => ({ DashboardSmsOutbox: () => null }));
vi.mock("@/components/dashboard/salon-profile-banner", () => ({ SalonProfileBanner: () => null }));
vi.mock("@/components/dashboard/dashboard-quick-actions", () => ({ DashboardQuickActions: () => null }));

import DashboardPage from "@/app/dashboard/today-client";

const SALON_ID = "00000000-0000-4000-8000-000000000001";

/** Atrapa localStorage na Map — Storage środowiska testów nie ma pełnego API. */
function createFakeStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, String(value));
    },
  };
}

function installStorage(storage: Storage) {
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true, writable: true });
}

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

function makeStats(overrides: { totalAppointments: number; employeeIds: string[] }): DashboardStats {
  return {
    todayAppointments: [],
    employeesToday: overrides.employeeIds.map((id) => ({
      id,
      firstName: "Ola",
      lastName: "Nowak",
      color: null,
      role: "stylist",
      isWorkingToday: true,
      workStart: "09:00",
      workEnd: "17:00",
      appointmentCount: 0,
    })),
    cancellationStats: { totalThisMonth: 0, cancelledThisMonth: 0, noShowThisMonth: 0, cancellationRate: 0 },
    last30Days: {
      totalAppointments: overrides.totalAppointments,
      completedAppointments: 0,
      cancelledAppointments: 0,
      revenue: 0,
      avgPerDay: 0,
      newClients: 0,
    },
  };
}

type StatsReply = { status: 200; stats: DashboardStats } | { status: 403 };

function mockApi(statsReply: StatsReply, setup?: () => Promise<Response>) {
  return (url: string) => {
    if (url === "/api/salons/mine") {
      return jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null } });
    }
    if (url.startsWith("/api/dashboard/stats")) {
      return statsReply.status === 403
        ? jsonResponse({ success: false, error: "Brak dostępu do tego salonu" }, 403)
        : jsonResponse({ success: true, data: statsReply.stats });
    }
    if (setup) return setup();
    return jsonResponse({}, 404);
  };
}

const requestedUrls = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([url]) => url as string);

describe("DashboardPage — ekran „Dziś”", () => {
  const fetchMock = vi.fn();
  const originalStorage = window.localStorage;

  beforeEach(() => {
    fetchMock.mockReset();
    subscription.loading = false;
    subscription.readOnly = false;
    vi.stubGlobal("fetch", fetchMock);
    // Adres publiczny kafelka ze zmiennej (PR-8c), nie z adresu strony.
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    installStorage(createFakeStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    installStorage(originalStorage);
  });

  it("403 ze statystyk (personel): wersja dla personelu, bez czerwonych błędów", async () => {
    fetchMock.mockImplementation(mockApi({ status: 403 }));
    const { container } = render(<DashboardPage />);

    const staff = await screen.findByTestId("staff-today");
    expect(staff).toHaveTextContent("Twoje wizyty dziś są w kalendarzu.");
    expect(screen.getByRole("link", { name: /Otwórz kalendarz/ })).toHaveAttribute("href", "/dashboard/calendar");
    expect(screen.getByRole("heading", { level: 1, name: "Dziś" })).toBeInTheDocument();

    expect(container.querySelector(".text-destructive")).toBeNull();
    expect(screen.queryByText("Brak dostępu do tego salonu")).toBeNull();
    expect(screen.queryByTestId("today-appointments")).toBeNull();
    expect(screen.queryByTestId("employees-today")).toBeNull();
    // Hook kroków nie startuje bez statystyk.
    expect(requestedUrls(fetchMock)).toEqual(["/api/salons/mine", `/api/dashboard/stats?salonId=${SALON_ID}`]);
  });

  it("inny błąd statystyk (500): komunikat błędu zostaje", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith("/api/dashboard/stats")
        ? jsonResponse({ success: false, error: "Błąd serwera" }, 500)
        : mockApi({ status: 403 })(url),
    );
    render(<DashboardPage />);
    expect((await screen.findAllByText("Błąd serwera")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("staff-today")).toBeNull();
  });

  it("salon pracujący: tylko 2 zapytania, bez zapytań kroków", async () => {
    fetchMock.mockImplementation(mockApi({ status: 200, stats: makeStats({ totalAppointments: 5, employeeIds: ["e1"] }) }));
    render(<DashboardPage />);

    await screen.findByText("Dziś nie masz jeszcze wizyt");
    expect(screen.queryByTestId("first-steps")).toBeNull();
    expect(screen.queryByTestId("first-steps-placeholder")).toBeNull();
    expect(requestedUrls(fetchMock)).toHaveLength(2);
  });

  it("nowy salon: miejsce na kroki od razu, potem lista kroków i brak flagi 4/4", async () => {
    let releaseSetup: () => void = () => {};
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    fetchMock.mockImplementation(
      mockApi({ status: 200, stats: makeStats({ totalAppointments: 0, employeeIds: [] }) }, async () => {
        await setupGate;
        return new Response(JSON.stringify({ success: true, data: [], count: 0 }), { status: 200 });
      }),
    );
    render(<DashboardPage />);

    const placeholder = await screen.findByTestId("first-steps-placeholder");
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
    // Jeden region ładowania na pulpicie — szkielet kroków go nie dodaje.
    expect(screen.queryAllByRole("status")).toHaveLength(0);

    releaseSetup();
    expect(await screen.findByTestId("first-steps")).toBeInTheDocument();
    expect(screen.queryByTestId("first-steps-placeholder")).toBeNull();
    expect(window.localStorage.length).toBe(0);
  });

  it("komplet kroków: zapisuje flagę 4/4 dla salonu", async () => {
    fetchMock.mockImplementation(
      mockApi({ status: 200, stats: makeStats({ totalAppointments: 0, employeeIds: ["e1"] }) }, () =>
        jsonResponse({ success: true, data: [{ status: "scheduled" }], count: 1 }),
      ),
    );
    render(<DashboardPage />);

    await waitFor(() => expect(window.localStorage.getItem(`myhelper:first-steps-done:${SALON_ID}`)).toBe("1"));
    expect(screen.queryByTestId("first-steps")).toBeNull();
  });

  it("właścicielka: kafelek „Twoja wizytówka” z linkiem salonu", async () => {
    fetchMock.mockImplementation((url: string) =>
      url === "/api/salons/mine"
        ? jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia" } })
        : mockApi({ status: 200, stats: makeStats({ totalAppointments: 1, employeeIds: ["e1"] }) })(url),
    );
    render(<DashboardPage />);

    expect(await screen.findByTestId("dashboard-booking-card-url")).toHaveValue("https://app.example.com/s/pracownia");
  });

  it("kafelek wizytówki: brak, dopóki statystyki się ładują i po 403, jest po 200", async () => {
    let releaseStats: (response: Response) => void = () => {};
    const statsGate = new Promise<Response>((resolve) => {
      releaseStats = resolve;
    });
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/salons/mine") {
        return jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia" } });
      }
      if (url.startsWith("/api/dashboard/stats")) return statsGate;
      return jsonResponse({}, 404);
    });
    const { unmount } = render(<DashboardPage />);

    // Salon już jest, statystyki wiszą: rola nieznana, więc kafelka nie ma.
    await waitFor(() => expect(requestedUrls(fetchMock).some((u) => u.startsWith("/api/dashboard/stats"))).toBe(true));
    expect(screen.queryByTestId("dashboard-booking-card")).toBeNull();

    // 403: personel, kafelka nadal nie ma.
    releaseStats(new Response(JSON.stringify({ success: false }), { status: 403 }));
    await screen.findByTestId("staff-today");
    expect(screen.queryByTestId("dashboard-booking-card")).toBeNull();
    unmount();

    // 200: właścicielka, kafelek jest.
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) =>
      url === "/api/salons/mine"
        ? jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia" } })
        : mockApi({ status: 200, stats: makeStats({ totalAppointments: 1, employeeIds: ["e1"] }) })(url),
    );
    render(<DashboardPage />);
    expect(await screen.findByTestId("dashboard-booking-card")).toBeInTheDocument();
  });
  it("kafelek „Przeprowadzka”: właścicielka nowego salonu przy włączonej fladze, z kotwicą do wizytówki", async () => {
    const createdAt = new Date().toISOString();
    fetchMock.mockImplementation((url: string) =>
      url === "/api/salons/mine"
        ? jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia", createdAt } })
        : mockApi({ status: 200, stats: makeStats({ totalAppointments: 1, employeeIds: ["e1"] }) })(url),
    );
    render(
      <ClientImportFlagProvider enabled>
        <DashboardPage />
      </ClientImportFlagProvider>,
    );

    const card = await screen.findByTestId("dashboard-moving-card");
    const qrLink = within(card).getByRole("link", { name: "Pobierz wizytówkę z kodem QR" });
    const anchor = qrLink.getAttribute("href")!.slice(1);
    expect(document.getElementById(anchor)).toBe(screen.getByTestId("dashboard-booking-card"));
    // Data założenia przychodzi z tej samej odpowiedzi — bez nowego zapytania.
    expect(requestedUrls(fetchMock)).toHaveLength(2);
  });

  it("kafelek „Przeprowadzka”: brak przy wyłączonej fladze, u personelu (403) i dla salonu starszego niż 14 dni", async () => {
    const recent = new Date().toISOString();
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const salonReply = (createdAt: string) => (url: string, stats: StatsReply) =>
      url === "/api/salons/mine"
        ? jsonResponse({ salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia", createdAt } })
        : mockApi(stats)(url);
    const working: StatsReply = { status: 200, stats: makeStats({ totalAppointments: 1, employeeIds: ["e1"] }) };

    // Flaga wyłączona (bez providera).
    fetchMock.mockImplementation((url: string) => salonReply(recent)(url, working));
    const first = render(<DashboardPage />);
    await screen.findByTestId("dashboard-booking-card");
    expect(screen.queryByTestId("dashboard-moving-card")).toBeNull();
    first.unmount();

    // Personel: statystyki 403.
    fetchMock.mockImplementation((url: string) => salonReply(recent)(url, { status: 403 }));
    const second = render(
      <ClientImportFlagProvider enabled>
        <DashboardPage />
      </ClientImportFlagProvider>,
    );
    await screen.findByTestId("staff-today");
    expect(screen.queryByTestId("dashboard-moving-card")).toBeNull();
    second.unmount();

    // Salon sprzed 15 dni.
    fetchMock.mockImplementation((url: string) => salonReply(old)(url, working));
    render(
      <ClientImportFlagProvider enabled>
        <DashboardPage />
      </ClientImportFlagProvider>,
    );
    await screen.findByTestId("dashboard-booking-card");
    expect(screen.queryByTestId("dashboard-moving-card")).toBeNull();
  });

  describe("kafelek „Przeprowadzka”: plan subskrypcji", () => {
    const tree = () => (
      <ClientImportFlagProvider enabled>
        <DashboardPage />
      </ClientImportFlagProvider>
    );
    const mountNewSalon = () => {
      fetchMock.mockImplementation((url: string) =>
        url === "/api/salons/mine"
          ? jsonResponse({
              salon: { id: SALON_ID, name: "Pracownia", address: null, phone: null, slug: "pracownia", createdAt: new Date().toISOString() },
            })
          : mockApi({ status: 200, stats: makeStats({ totalAppointments: 1, employeeIds: ["e1"] }) })(url),
      );
      return render(tree());
    };

    it("tryb tylko do odczytu: brak kafelka, wizytówka jest", async () => {
      subscription.readOnly = true;
      mountNewSalon();
      await screen.findByTestId("dashboard-booking-card");
      expect(screen.queryByTestId("dashboard-moving-card")).toBeNull();
    });

    it("plan się ładuje: brak kafelka (bez mignięcia), po załadowaniu kafelek jest", async () => {
      subscription.loading = true;
      const view = mountNewSalon();
      await screen.findByTestId("dashboard-booking-card");
      expect(screen.queryByTestId("dashboard-moving-card")).toBeNull();

      subscription.loading = false;
      view.rerender(tree());
      expect(await screen.findByTestId("dashboard-moving-card")).toBeInTheDocument();
    });
  });
});
