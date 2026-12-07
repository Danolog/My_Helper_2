/**
 * Urodziny i „tęsknimy” są zamrożone (hardOff w src/lib/features.ts:
 * clientMarketing); push (pushNotifications) jest przełączalny i domyślnie
 * wyłączony. Przy module wyłączonym strony powiadomień nie pokazują jego
 * sekcji i nie pytają jego tras API. Kontrola: przy module włączonym
 * w kontekście sekcje wracają.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import NotificationsPage from "@/app/dashboard/notifications/page";
import NotificationSettingsPage from "@/app/dashboard/settings/notifications/page";
import { ModulesProvider } from "@/components/dashboard/modules-provider";
import { mutationFetch } from "@/lib/api-client";
import { DEFAULT_MODULES, type ModulesState } from "@/lib/features";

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

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Stabilny obiekt sesji — hook ustawień ma go w zależnościach efektu.
const session = vi.hoisted(() => ({ data: { user: { id: "user-1" } }, isPending: false }));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => session,
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const SALON_ID = "salon-1";
const THAWED: ModulesState = {
  ...DEFAULT_MODULES,
  clientMarketing: true,
  pushNotifications: true,
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

    if (url.includes("/api/notifications/birthday")) {
      return json({ success: true, data: { clients: [], birthdaySettings: null } });
    }
    if (url.includes("/api/notifications/we-miss-you")) {
      return json({ success: true, data: { clients: [], inactiveDays: 30 } });
    }
    if (url.includes("/api/notifications")) {
      return json({ success: true, data: { notifications: [], total: 0 } });
    }
    if (url.includes("/birthday-settings") || url.includes("/we-miss-you-settings")) {
      return json({ success: false });
    }
    if (url.includes("/notification-type-settings")) {
      return json({
        success: true,
        data: { smsReminders: true, pushReminders: true, paymentConfirmations: true },
      });
    }
    // Salon konta z sesji (useSalonId, #40) — nie publiczny katalog.
    if (url.includes("/api/salons/mine")) {
      return json({ success: true, salon: { id: SALON_ID, ownerId: "user-1" } });
    }
    if (url.includes("/api/salons")) {
      return json({ success: true, data: [{ id: SALON_ID, ownerId: "user-1" }] });
    }
    return json({ success: false });
  });
}

function fetchedUrls(): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
}

function withModules(ui: React.ReactNode, modules: ModulesState = DEFAULT_MODULES) {
  return render(<ModulesProvider modules={modules}>{ui}</ModulesProvider>);
}

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Powiadomienia (/dashboard/notifications)", () => {
  it("zamrożone: bez sekcji urodzin, „tęsknimy” i panelu push; bez zapytań do zamrożonych tras", async () => {
    withModules(<NotificationsPage />);

    await waitFor(() => {
      expect(fetchedUrls().some((u) => u.startsWith("/api/notifications?"))).toBe(true);
    });

    expect(screen.getByText("Powiadomienia")).toBeInTheDocument();
    expect(screen.queryByTestId("birthday-notifications-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("we-miss-you-section")).not.toBeInTheDocument();
    expect(screen.queryByText(/Powiadomienia push/i)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/urodzin|t[ęe]sknimy/i);

    const frozenCalls = fetchedUrls().filter((u) =>
      /\/api\/notifications\/(birthday|we-miss-you)|\/api\/push\//.test(u)
    );
    expect(frozenCalls).toEqual([]);
  });

  it("kontrola: przy modułach włączonych sekcje wracają", async () => {
    withModules(<NotificationsPage />, THAWED);

    expect(await screen.findByTestId("birthday-notifications-section")).toBeInTheDocument();
    expect(await screen.findByTestId("we-miss-you-section")).toBeInTheDocument();
    expect(await screen.findByText(/Powiadomienia push/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchedUrls().some((u) => u.includes("/api/notifications/birthday"))).toBe(true);
      expect(fetchedUrls().some((u) => u.includes("/api/notifications/we-miss-you"))).toBe(true);
    });
  });
});

describe("Ustawienia powiadomień (/dashboard/settings/notifications)", () => {
  it("zamrożone: bez ustawień urodzin i „tęsknimy”, bez przełącznika push", async () => {
    withModules(<NotificationSettingsPage />);

    expect(await screen.findByTestId("notification-channels-settings")).toBeInTheDocument();

    // Rdzeń zostaje.
    // Stary przełącznik smsReminders jest ukryty (cron SMS 1h go nie czyta).
    expect(screen.queryByText("Przypomnienia SMS")).toBeNull();
    expect(screen.getByText("Potwierdzenia płatności")).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(1);

    expect(screen.queryByText("Powiadomienia Push")).not.toBeInTheDocument();
    expect(screen.queryByTestId("birthday-gift-settings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("we-miss-you-settings")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/urodzin|t[ęe]sknimy|re-engagement|push/i);

    const frozenCalls = fetchedUrls().filter((u) =>
      /birthday-settings|we-miss-you-settings/.test(u)
    );
    expect(frozenCalls).toEqual([]);
  });

  it("kontrola: przy modułach włączonych ustawienia i przełącznik push wracają", async () => {
    withModules(<NotificationSettingsPage />, THAWED);

    expect(await screen.findByTestId("birthday-gift-settings")).toBeInTheDocument();
    expect(screen.getByTestId("we-miss-you-settings")).toBeInTheDocument();
    expect(screen.getByText("Powiadomienia Push")).toBeInTheDocument();
    expect(fetchedUrls().some((u) => u.includes("/birthday-settings"))).toBe(true);
    expect(fetchedUrls().some((u) => u.includes("/we-miss-you-settings"))).toBe(true);
  });
});

describe("Ustawienia powiadomień — tryb SMS do klientów", () => {
  it("bez zapisanego trybu: zaznaczone „Z telefonu salonu” (domyślne, decyzja 30.11); teksty nie obiecują wysyłki przez MyHelper", async () => {
    withModules(<NotificationSettingsPage />);

    const section = await screen.findByTestId("sms-mode-settings");
    expect(screen.getByTestId("sms-mode-phone")).toBeChecked();
    expect(screen.getByTestId("sms-mode-off")).not.toBeChecked();
    expect(section.textContent).toMatch(/ze swojego telefonu/);
    // Wysyłka przez MyHelper niedostępna dla salonu (brak smsProviderAvailable):
    // opcja widoczna, ale wyłączona, z opisem „wkrótce”.
    const provider = screen.getByTestId("sms-mode-provider");
    expect(provider).toBeDisabled();
    expect(provider).not.toBeChecked();
    expect(screen.getByTestId("sms-mode-provider-note")).toHaveTextContent("Wkrótce — pakiety SMS.");
    // Poza opcją wysyłki automatycznej żadne zdanie typu „MyHelper wyśle / wysyła SMS”.
    const providerText = provider.closest("label")!.textContent!;
    const withoutProvider = (text: string | null) => (text ?? "").replace(providerText, "");
    expect(withoutProvider(section.textContent)).not.toMatch(/MyHelper (sam )?(wy)?śle|MyHelper wysyła|wyślemy/i);
    // Strażnik na całym bloku kanałów: stary przełącznik obiecywał wysyłkę.
    const channels = screen.getByTestId("notification-channels-settings");
    expect(channels.textContent).not.toMatch(/Wysyłaj SMS/i);
    expect(withoutProvider(channels.textContent)).not.toMatch(/MyHelper (sam )?(wy)?śle/i);
    // Przejrzystość: właściciel wie, że klient zobaczy jego numer.
    expect(section.textContent).toContain("Klient zobaczy numer, z którego wysyłasz");
  });

  it("zapisany tryb „phone” → zaznaczona opcja telefonu salonu", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
        if (url.includes("/notification-type-settings")) {
          return json({
            success: true,
            data: { smsReminders: true, pushReminders: true, paymentConfirmations: true, smsMode: "phone" },
          });
        }
        if (url.includes("/api/salons/mine")) {
          return json({ success: true, salon: { id: SALON_ID, ownerId: "user-1" } });
        }
        return json({ success: false });
      })
    );
    withModules(<NotificationSettingsPage />);

    expect(await screen.findByTestId("sms-mode-phone")).toBeChecked();
    expect(screen.getByTestId("sms-mode-off")).not.toBeChecked();
  });

  it("wybór „Z telefonu salonu” i zapis → jeden PUT z smsMode obok typów", async () => {
    vi.mocked(mutationFetch).mockResolvedValue({
      json: async () => ({ success: true, message: "ok" }),
    } as Response);
    const user = userEvent.setup();
    withModules(<NotificationSettingsPage />);

    await user.click(await screen.findByTestId("sms-mode-phone"));
    expect(screen.getByTestId("sms-mode-phone")).toBeChecked();
    await user.click(screen.getByTestId("save-channels-settings-btn"));

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    const [url, init] = vi.mocked(mutationFetch).mock.calls[0]!;
    expect(url).toBe(`/api/salons/${SALON_ID}/notification-type-settings`);
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({
      smsReminders: true,
      pushReminders: true,
      paymentConfirmations: true,
      smsMode: "phone",
    });
  });

  it("każdy tryb mówi, kto wysyła i kto płaci", async () => {
    withModules(<NotificationSettingsPage />);

    const label = async (mode: string) => (await screen.findByTestId(`sms-mode-${mode}`)).closest("label")!.textContent;
    expect(await label("off")).toMatch(/Nikt za nic nie płaci/);
    expect(await label("phone")).toMatch(/ze swojego telefonu.*SMS rozlicza Twój operator/);
    expect(await label("provider")).toMatch(/MyHelper sam wyśle.*koszt SMS-ów pokrywa MyHelper/);
  });

  it("salon może wybrać wysyłkę automatyczną → opcja dostępna, zapis smsMode \"provider\"", async () => {
    stubChannels({ smsMode: "phone", smsProviderAvailable: true });
    vi.mocked(mutationFetch).mockResolvedValue({
      json: async () => ({ success: true, message: "ok" }),
    } as Response);
    const user = userEvent.setup();
    withModules(<NotificationSettingsPage />);

    const provider = await screen.findByTestId("sms-mode-provider");
    await waitFor(() => expect(provider).toBeEnabled());
    expect(screen.queryByTestId("sms-mode-provider-note")).toBeNull();
    await user.click(provider);
    await user.click(screen.getByTestId("save-channels-settings-btn"));

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    const body = JSON.parse(String(vi.mocked(mutationFetch).mock.calls[0]![1]?.body));
    expect(body.smsMode).toBe("provider");
    // Dostępność to odpowiedź serwera, nie ustawienie salonu — nie idzie w zapisie.
    expect(body).not.toHaveProperty("smsProviderAvailable");
  });

  it("zapisany \"provider\", wysyłka niedostępna → opcja zaznaczona, wyłączona, z opisem wstrzymania", async () => {
    stubChannels({ smsMode: "provider", smsProviderAvailable: false });
    withModules(<NotificationSettingsPage />);

    const provider = await screen.findByTestId("sms-mode-provider");
    await waitFor(() => expect(provider).toBeChecked());
    expect(provider).toBeDisabled();
    expect(screen.getByTestId("sms-mode-provider-note")).toHaveTextContent(/wstrzymana.*z Twojego telefonu/);
  });

  it("odpowiedź bez pola smsProviderAvailable albo z wartością inną niż true → opcja wyłączona (fail-closed)", async () => {
    stubChannels({ smsMode: "phone", smsProviderAvailable: "true" });
    withModules(<NotificationSettingsPage />);

    expect(await screen.findByTestId("sms-mode-phone")).toBeChecked();
    expect(screen.getByTestId("sms-mode-provider")).toBeDisabled();
  });
});

/** Odpowiedź GET notification-type-settings z podanym trybem i dostępnością. */
function stubChannels(extra: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
      if (url.includes("/notification-type-settings")) {
        return json({
          success: true,
          data: { smsReminders: true, pushReminders: true, paymentConfirmations: true, ...extra },
        });
      }
      if (url.includes("/api/salons/mine")) {
        return json({ success: true, salon: { id: SALON_ID, ownerId: "user-1" } });
      }
      return json({ success: false });
    })
  );
}
