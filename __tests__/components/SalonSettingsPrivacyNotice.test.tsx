/**
 * Ustawienia → Dane salonu: adres informacji salonu o przetwarzaniu danych
 * (klauzula RODO salonu). Odczyt GET /api/salon/privacy-notice, zapis razem
 * z danymi salonu przez PUT /api/salons/[id] — pole idzie w treści tylko,
 * gdy się zmieniło, więc nieudany odczyt nie kasuje zapisanego adresu.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SalonSettingsPage from "@/app/dashboard/settings/salon/page";
import { mutationFetch } from "@/lib/api-client";
import {
  SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE,
  SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE,
} from "@/lib/consents/salon-notice";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Stała referencja sesji: nowy obiekt przy każdym renderze odpalałby pobranie od nowa.
const SESSION = { data: { user: { id: "user-1" } }, isPending: false };
vi.mock("@/lib/auth-client", () => ({ useSession: () => SESSION }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("@/components/settings/no-show-auto-block-card", () => ({
  NoShowAutoBlockCard: () => <div data-testid="stub-no-show" />,
}));
vi.mock("@/components/dashboard/back-link", () => ({
  BACK_TARGETS: { settings: { href: "/dashboard/settings", label: "Ustawienia" } },
  BackLink: () => null,
}));

const SALON = { id: "salon-1", name: "Salon Anna", phone: null, email: null, address: null, industryType: null };
const SAVED_URL = "https://salon-anna.example/klauzula";
const FIELD_LABEL = "Adres informacji o przetwarzaniu danych (klauzula RODO salonu)";

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

/** fetch: dane salonu zawsze; odpowiedź trasy klauzuli z parametru (albo wyjątek). */
async function renderPage(notice: Response | Error) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/salon/privacy-notice") {
        if (notice instanceof Error) throw notice;
        return notice;
      }
      return jsonResponse({ success: true, salon: SALON });
    })
  );
  render(<SalonSettingsPage />);
  await screen.findByLabelText("Nazwa salonu *");
}

function noticeOk(url: string | null) {
  return jsonResponse({ success: true, data: { privacyNoticeUrl: url } });
}

async function saveAndGetBody() {
  await userEvent.setup().click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));
  await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
  const [url, init] = vi.mocked(mutationFetch).mock.calls[0]!;
  expect(url).toBe("/api/salons/salon-1");
  return JSON.parse((init as RequestInit).body as string) as Record<string, unknown>;
}

describe("Ustawienia salonu: adres klauzuli RODO salonu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mutationFetch).mockResolvedValue(jsonResponse({ success: true, data: SALON }));
  });

  it("pokazuje zapisany adres i opis: bez adresu pole zgody przy rezerwacji jest ukryte", async () => {
    await renderPage(noticeOk(SAVED_URL));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(SAVED_URL));
    expect(input.disabled).toBe(false);
    expect(screen.getByText(/Bez adresu i bez tej informacji pole zgody przy rezerwacji jest ukryte/)).toBeTruthy();
    // Podpowiedź do pola: https:// i informacja salonu o przetwarzaniu danych; adres też do sprzedaży bonów.
    expect(screen.getByText(/Adres musi zaczynać się od https:\/\/ i prowadzić do informacji Twojego salonu o przetwarzaniu danych/)).toBeTruthy();
    expect(screen.getByText(/sprzedaż bonów online wyłączona/)).toBeTruthy();
  });

  it("adres bez zmian: zapis danych salonu nie wysyła pola klauzuli", async () => {
    await renderPage(noticeOk(SAVED_URL));
    await waitFor(() => expect((screen.getByLabelText(FIELD_LABEL) as HTMLInputElement).value).toBe(SAVED_URL));
    const body = await saveAndGetBody();
    expect(body).not.toHaveProperty("privacyNoticeUrl");
  });

  it("nowy adres https: wysyła przycięty adres i przyjmuje postać z serwera", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({ success: true, data: { ...SALON, privacyNoticeUrl: "https://nowy.example/" } })
    );
    await renderPage(noticeOk(null));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "  https://nowy.example  " } });
    const body = await saveAndGetBody();
    expect(body.privacyNoticeUrl).toBe("https://nowy.example");
    await waitFor(() => expect(input.value).toBe("https://nowy.example/"));
    expect(toast.success).toHaveBeenCalledWith("Dane salonu zapisane!");
  });

  it("wyczyszczone pole: wysyła null (usunięcie adresu)", async () => {
    await renderPage(noticeOk(SAVED_URL));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(SAVED_URL));
    fireEvent.change(input, { target: { value: "   " } });
    const body = await saveAndGetBody();
    expect(body.privacyNoticeUrl).toBeNull();
  });

  it.each([
    ["http", "http://salon.example/klauzula"],
    ["javascript:", "javascript:alert(1)"],
    ["bez schematu", "salon.example/klauzula"],
  ])("adres %s: bez zapisu, komunikat pola", async (_label, value) => {
    await renderPage(noticeOk(null));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value } });
    await userEvent.setup().click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE);
  });

  it("adres strony informacji MyHelper: bez zapisu, osobny komunikat", async () => {
    await renderPage(noticeOk(null));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "https://app.example/salons/abc/klauzula" } });
    await userEvent.setup().click(screen.getByRole("button", { name: /Zapisz dane salonu/ }));
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE);
  });

  it("odpowiedź z hosted: sekcja informacji MyHelper pod polem adresu; bez hosted jej nie ma", async () => {
    await renderPage(
      jsonResponse({
        success: true,
        data: {
          privacyNoticeUrl: null,
          hosted: {
            accepted: false,
            templateId: null,
            acceptedAt: null,
            publishable: false,
            missing: ["legalName"],
            currentTemplateId: "klauzula-salonu.v1",
            preview: null,
            lock: null,
          },
        },
      })
    );
    expect(await screen.findByTestId("hosted-salon-notice")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Używam klauzuli przygotowanej przez MyHelper" })).toBeTruthy();
  });

  it("odpowiedź bez hosted (starszy serwer): pole adresu działa, sekcji MyHelper nie ma", async () => {
    await renderPage(noticeOk(SAVED_URL));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(SAVED_URL));
    expect(screen.queryByTestId("hosted-salon-notice")).toBeNull();
  });

  it("400 z details.privacyNoticeUrl: komunikat pola z serwera", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse(
        { success: false, error: "Validation failed", details: { privacyNoticeUrl: "Zły adres z serwera" } },
        400
      )
    );
    await renderPage(noticeOk(null));
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "https://ok.example/k" } });
    await saveAndGetBody();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Zły adres z serwera"));
  });

  it("403 (nie właściciel): sekcji nie ma, zapis danych bez pola", async () => {
    await renderPage(jsonResponse({ success: false, error: "Brak uprawnien" }, 403));
    await waitFor(() => expect(screen.queryByLabelText(FIELD_LABEL)).toBeNull());
    const body = await saveAndGetBody();
    expect(body).not.toHaveProperty("privacyNoticeUrl");
  });

  it.each([
    ["500", () => jsonResponse({ success: false, error: "x" }, 500)],
    ["błąd sieci", () => new Error("offline")],
    ["obcy kształt odpowiedzi", () => jsonResponse({ success: true })],
  ])("odczyt nieudany (%s): pole zablokowane z komunikatem, zapis go nie wysyła", async (_label, make) => {
    await renderPage(make());
    const input = (await screen.findByLabelText(FIELD_LABEL)) as HTMLInputElement;
    await waitFor(() => expect(screen.getByText(/Nie udało się wczytać adresu/)).toBeTruthy());
    expect(input.disabled).toBe(true);
    const body = await saveAndGetBody();
    expect(body).not.toHaveProperty("privacyNoticeUrl");
  });
});
