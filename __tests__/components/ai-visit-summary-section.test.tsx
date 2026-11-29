/**
 * Karta „Podsumowanie wizyty (AI)” w ustawieniach funkcji AI.
 *
 * - Ostrzeżenie i etykieta pola dokładnie ze stałych serwera.
 * - Bez zaznaczenia pola przycisk włączenia jest nieaktywny i żadne żądanie
 *   PUT nie wychodzi. Po zaznaczeniu PUT niesie wersję ze stałej
 *   `AI_VISIT_SUMMARY_NOTICE_VERSION` — nawet gdy serwer w GET zwrócił
 *   coś innego.
 * - 409 `NOTICE_OUTDATED` pokazuje komunikat serwera i prośbę o odświeżenie.
 * - Włączona opcja pokazuje „Włączone [data]” i wyłączenie bez wersji.
 * - Strona jest tylko dla właściciela (recepcja i pracownik nie widzą karty).
 *
 * Mutacja kontrolna: `noticeVersion` wysłana bez zaznaczenia pola (usunięty
 * warunek `!confirmed` w `handleEnable` i `disabled` przycisku) → czerwony
 * test „bez zaznaczenia pola…”.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiVisitSummarySection } from "@/app/dashboard/settings/ai/_components/ai-visit-summary-section";
import AiSettingsPage from "@/app/dashboard/settings/ai/page";
import { RoleProvider } from "@/components/dashboard/role-provider";
import {
  AI_VISIT_SUMMARY_CONFIRM_LABEL,
  AI_VISIT_SUMMARY_NOTICE,
  AI_VISIT_SUMMARY_NOTICE_OUTDATED,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
} from "@/lib/ai/visit-summary-option";
import type { SalonRole } from "@/lib/salon-context";

const { toastMock, mutationFetchMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn() },
  mutationFetchMock: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/api-client", () => ({
  mutationFetch: (...args: unknown[]) => mutationFetchMock(...args),
}));

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const DISABLED = { enabled: false, current: false, changedAt: null };
const ENABLED_AT = "2026-11-29T18:00:00.000Z";
const ENABLED = { enabled: true, current: true, changedAt: ENABLED_AT };

function getOk(data: unknown) {
  return jsonResponse(200, { success: true, data });
}

function putBodies(): unknown[] {
  return mutationFetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

function enableButton() {
  return screen.getByRole("button", { name: "Włącz podsumowanie wizyty" });
}

beforeEach(() => {
  fetchMock.mockReset();
  mutationFetchMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AiVisitSummarySection — opcja wyłączona", () => {
  it("pokazuje ostrzeżenie i etykietę pola dokładnie ze stałych", async () => {
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    render(<AiVisitSummarySection />);

    expect((await screen.findByTestId("ai-visit-summary-notice")).textContent).toBe(AI_VISIT_SUMMARY_NOTICE);
    expect(screen.getByText(AI_VISIT_SUMMARY_CONFIRM_LABEL).tagName).toBe("LABEL");
    expect(fetchMock).toHaveBeenCalledWith("/api/salon/ai-visit-summary");
  });

  it("bez zaznaczenia pola przycisk jest nieaktywny, a klik nie wysyła żądania", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    render(<AiVisitSummarySection />);

    const checkbox = await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL);
    expect(checkbox).not.toBeChecked();
    expect(enableButton()).toBeDisabled();

    await user.click(enableButton());
    expect(mutationFetchMock).not.toHaveBeenCalled();

    // Zaznaczenie i odznaczenie: przycisk znowu nieaktywny, dalej bez żądania.
    await user.click(checkbox);
    await user.click(checkbox);
    expect(enableButton()).toBeDisabled();
    await user.click(enableButton());
    expect(mutationFetchMock).not.toHaveBeenCalled();
  });

  it("po zaznaczeniu pola PUT niesie enabled i wersję ze stałej", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    mutationFetchMock.mockResolvedValueOnce(getOk(ENABLED));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL));
    expect(enableButton()).toBeEnabled();
    await user.click(enableButton());

    await waitFor(() => expect(mutationFetchMock).toHaveBeenCalledTimes(1));
    expect(mutationFetchMock.mock.calls[0]![0]).toBe("/api/salon/ai-visit-summary");
    expect((mutationFetchMock.mock.calls[0]![1] as RequestInit).method).toBe("PUT");
    expect(putBodies()[0]).toEqual({ enabled: true, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION });
    expect(await screen.findByTestId("ai-visit-summary-enabled")).toHaveTextContent(/^Włączone /);
    expect(toastMock.success).toHaveBeenCalledWith("Podsumowanie wizyty włączone.");
  });

  it("wersja nie pochodzi z odpowiedzi serwera, nawet gdy GET zwraca dodatkowe pole wersji", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk({ ...DISABLED, noticeVersion: "1999-01-01" }));
    mutationFetchMock.mockResolvedValueOnce(getOk(ENABLED));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL));
    await user.click(enableButton());

    await waitFor(() => expect(mutationFetchMock).toHaveBeenCalledTimes(1));
    expect(putBodies()[0]).toEqual({ enabled: true, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION });
  });

  it("409 NOTICE_OUTDATED: komunikat serwera, prośba o odświeżenie, pole odznaczone, opcja dalej wyłączona", async () => {
    const user = userEvent.setup();
    const serverMessage = "Treść ostrzeżenia została zmieniona. Odśwież stronę i przeczytaj ją ponownie";
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    mutationFetchMock.mockResolvedValueOnce(
      jsonResponse(409, { success: false, code: AI_VISIT_SUMMARY_NOTICE_OUTDATED, error: serverMessage })
    );
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL));
    await user.click(enableButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(serverMessage);
    expect(screen.getByRole("button", { name: "Odśwież stronę" })).toBeInTheDocument();
    expect(screen.getByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeChecked();
    expect(enableButton()).toBeDisabled();
    expect(screen.queryByTestId("ai-visit-summary-enabled")).not.toBeInTheDocument();
  });

  it.each([
    [403, "Podsumowanie wizyty może włączyć lub wyłączyć tylko właściciel salonu."],
    [401, "Sesja wygasła. Zaloguj się ponownie."],
    [500, "Nie udało się włączyć podsumowania wizyty. Spróbuj ponownie."],
  ])("PUT %i: toast z komunikatem, opcja zostaje wyłączona", async (status, message) => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    mutationFetchMock.mockResolvedValueOnce(jsonResponse(status, { success: false, error: "x" }));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL));
    await user.click(enableButton());

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
    expect(screen.queryByTestId("ai-visit-summary-enabled")).not.toBeInTheDocument();
  });

  it("zapis przy starszej wersji ostrzeżenia: informacja o zmianie treści i ponowne potwierdzenie", async () => {
    fetchMock.mockResolvedValueOnce(getOk({ enabled: false, current: false, changedAt: ENABLED_AT }));
    render(<AiVisitSummarySection />);

    expect(await screen.findByRole("status")).toHaveTextContent("Treść ostrzeżenia się zmieniła");
    expect(screen.getByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeChecked();
    expect(enableButton()).toBeDisabled();
  });
});

describe("AiVisitSummarySection — opcja włączona", () => {
  it("pokazuje „Włączone [data]” i wyłącza bez wersji ostrzeżenia", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    mutationFetchMock.mockResolvedValueOnce(getOk({ enabled: false, current: true, changedAt: ENABLED_AT }));
    render(<AiVisitSummarySection />);

    const date = new Date(ENABLED_AT).toLocaleString("pl-PL", { dateStyle: "long", timeStyle: "short" });
    expect(await screen.findByTestId("ai-visit-summary-enabled")).toHaveTextContent(`Włączone ${date}`);
    expect(screen.queryByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Wyłącz podsumowanie wizyty" }));

    await waitFor(() => expect(mutationFetchMock).toHaveBeenCalledTimes(1));
    expect(putBodies()[0]).toEqual({ enabled: false });
    expect(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeChecked();
    expect(toastMock.success).toHaveBeenCalledWith("Podsumowanie wizyty wyłączone.");
  });
});

describe("AiVisitSummarySection — odczyt", () => {
  it("błąd odczytu: komunikat i ponowna próba", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { success: false }));
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByRole("button", { name: "Spróbuj ponownie" }));
    expect(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).toBeInTheDocument();
  });

  it("404: brak salonu", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { success: false }));
    render(<AiVisitSummarySection />);
    expect(await screen.findByText("Nie znaleziono salonu.")).toBeInTheDocument();
  });

  it("odpowiedź w obcym kształcie traktuje jak błąd, bez przycisku włączenia", async () => {
    fetchMock.mockResolvedValueOnce(getOk({ enabled: "true" }));
    render(<AiVisitSummarySection />);
    expect(await screen.findByRole("button", { name: "Spróbuj ponownie" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Włącz podsumowanie wizyty" })).not.toBeInTheDocument();
  });
});

describe("Strona „Funkcje AI” — tylko właściciel", () => {
  function renderPage(role: SalonRole) {
    return render(
      <RoleProvider role={role}>
        <AiSettingsPage />
      </RoleProvider>
    );
  }

  it("właściciel widzi kartę", async () => {
    fetchMock.mockResolvedValue(getOk(DISABLED));
    renderPage("owner");
    expect(await screen.findByTestId("ai-visit-summary-section")).toBeInTheDocument();
    expect(screen.getByTestId("ai-visit-summary-section").id).toBe("podsumowanie-wizyty");
  });

  it.each<SalonRole>(["receptionist", "employee"])("%s nie widzi karty i nie czyta opcji", async (role) => {
    fetchMock.mockResolvedValue(getOk(DISABLED));
    renderPage(role);
    expect(screen.queryByTestId("ai-visit-summary-section")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
