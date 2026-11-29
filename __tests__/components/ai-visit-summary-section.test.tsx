/**
 * Karta „Podsumowanie wizyty (AI)” w ustawieniach funkcji AI.
 *
 * - Ostrzeżenie i etykieta pola dokładnie ze stałych serwera.
 * - Bez zaznaczenia pola przycisk włączenia jest nieaktywny i żadne żądanie
 *   PUT nie wychodzi. Po zaznaczeniu PUT niesie wersję ze stałej
 *   `AI_VISIT_SUMMARY_NOTICE_VERSION` — nawet gdy serwer w GET zwrócił
 *   coś innego.
 * - 409 `NOTICE_OUTDATED` pokazuje komunikat serwera i prośbę o odświeżenie.
 * - Informacja o zmianie treści ostrzeżenia tylko po włączeniu zapisanym przy
 *   starszej wersji; po ręcznym wyłączeniu „Wyłączone [data]”.
 * - Włączona opcja pokazuje „Włączone [data]”, wyłączenie bez wersji i zdanie
 *   o skutku wyłączenia; błędy wyłączenia (409/500/sieć) zostawiają opcję włączoną.
 * - W trakcie zapisu pole i przycisk są nieaktywne; odczyt ma AbortController.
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

const DISABLED = { enabled: false, current: false, storedEnabled: false, changedAt: null };
const ENABLED_AT = "2026-11-29T18:00:00.000Z";
const ENABLED = { enabled: true, current: true, storedEnabled: true, changedAt: ENABLED_AT };
const DISABLED_NOW = { enabled: false, current: true, storedEnabled: false, changedAt: ENABLED_AT };
const AT_LABEL = new Date(ENABLED_AT).toLocaleString("pl-PL", { dateStyle: "long", timeStyle: "short" });

const DISABLE_NOTE =
  "Wyłączenie działa od następnego użycia. Nie usuwa zapytań, które Google już przechowuje (do 90 dni).";
const DISABLE_ERROR = "Nie udało się wyłączyć podsumowania wizyty. Spróbuj ponownie.";
const ENABLE_ERROR = "Nie udało się włączyć podsumowania wizyty. Spróbuj ponownie.";

function disableButton() {
  return screen.getByRole("button", { name: "Wyłącz podsumowanie wizyty" });
}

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
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/salon/ai-visit-summary",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("pole potwierdzenia wskazuje tekst ostrzeżenia (aria-describedby)", async () => {
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    render(<AiVisitSummarySection />);

    const checkbox = await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL);
    const describedBy = checkbox.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toBe(screen.getByTestId("ai-visit-summary-notice"));
    expect(checkbox).toHaveAccessibleDescription(AI_VISIT_SUMMARY_NOTICE);
  });

  it("nigdy niezmieniana: bez etykiety „Wyłączone” i bez informacji o zmianie treści", async () => {
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    render(<AiVisitSummarySection />);

    await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL);
    expect(screen.queryByTestId("ai-visit-summary-disabled")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("wyłączona z datą zmiany: „Wyłączone [data]” nad polem potwierdzenia", async () => {
    fetchMock.mockResolvedValueOnce(getOk(DISABLED_NOW));
    render(<AiVisitSummarySection />);

    expect(await screen.findByTestId("ai-visit-summary-disabled")).toHaveTextContent(`Wyłączone ${AT_LABEL}`);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("pole potwierdzenia i przycisk nieaktywne w trakcie zapisu", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    let resolvePut: (res: Response) => void = () => {};
    mutationFetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolvePut = resolve; })
    );
    render(<AiVisitSummarySection />);

    const checkbox = await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL);
    await user.click(checkbox);
    await user.click(enableButton());

    const saving = await screen.findByRole("button", { name: "Zapisywanie…" });
    expect(saving).toBeDisabled();
    expect(checkbox).toBeDisabled();

    resolvePut(getOk(ENABLED));
    expect(await screen.findByTestId("ai-visit-summary-enabled")).toBeInTheDocument();
  });

  it("wyjątek sieci przy włączeniu: toast, opcja dalej wyłączona", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(DISABLED));
    mutationFetchMock.mockRejectedValueOnce(new Error("sieć"));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL));
    await user.click(enableButton());

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(ENABLE_ERROR));
    expect(screen.queryByTestId("ai-visit-summary-enabled")).not.toBeInTheDocument();
    expect(enableButton()).toBeInTheDocument();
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

  it("włączenie przy starszej wersji ostrzeżenia: informacja o zmianie treści i ponowne potwierdzenie", async () => {
    fetchMock.mockResolvedValueOnce(
      getOk({ enabled: false, current: false, storedEnabled: true, changedAt: ENABLED_AT })
    );
    render(<AiVisitSummarySection />);

    expect(await screen.findByRole("status")).toHaveTextContent("Treść ostrzeżenia się zmieniła");
    expect(screen.getByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeChecked();
    expect(enableButton()).toBeDisabled();
  });

  it("ręczne wyłączenie przy starszej wersji: bez informacji o zmianie treści, etykieta „Wyłączone [data]”", async () => {
    fetchMock.mockResolvedValueOnce(
      getOk({ enabled: false, current: false, storedEnabled: false, changedAt: ENABLED_AT })
    );
    render(<AiVisitSummarySection />);

    expect(await screen.findByTestId("ai-visit-summary-disabled")).toHaveTextContent(`Wyłączone ${AT_LABEL}`);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Treść ostrzeżenia się zmieniła/)).not.toBeInTheDocument();
  });
});

describe("AiVisitSummarySection — opcja włączona", () => {
  it("pokazuje „Włączone [data]” i wyłącza bez wersji ostrzeżenia", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    mutationFetchMock.mockResolvedValueOnce(getOk(DISABLED_NOW));
    render(<AiVisitSummarySection />);

    expect(await screen.findByTestId("ai-visit-summary-enabled")).toHaveTextContent(`Włączone ${AT_LABEL}`);
    expect(screen.queryByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeInTheDocument();

    await user.click(disableButton());

    await waitFor(() => expect(mutationFetchMock).toHaveBeenCalledTimes(1));
    expect(putBodies()[0]).toEqual({ enabled: false });
    expect(await screen.findByLabelText(AI_VISIT_SUMMARY_CONFIRM_LABEL)).not.toBeChecked();
    expect(toastMock.success).toHaveBeenCalledWith("Podsumowanie wizyty wyłączone.");
    // Po ręcznym wyłączeniu: etykieta stanu, bez informacji o zmianie treści.
    expect(screen.getByTestId("ai-visit-summary-disabled")).toHaveTextContent(`Wyłączone ${AT_LABEL}`);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("przy przycisku wyłączenia stoi zdanie o skutku wyłączenia (dosłownie)", async () => {
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    render(<AiVisitSummarySection />);

    expect(await screen.findByTestId("ai-visit-summary-disable-note")).toHaveTextContent(DISABLE_NOTE);
    expect(screen.getByTestId("ai-visit-summary-disable-note").textContent).toBe(DISABLE_NOTE);
    expect(disableButton()).toHaveAccessibleDescription(DISABLE_NOTE);
  });

  it("wyłączenie: 500 — toast, opcja dalej włączona", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    mutationFetchMock.mockResolvedValueOnce(jsonResponse(500, { success: false, error: "x" }));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByRole("button", { name: "Wyłącz podsumowanie wizyty" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(DISABLE_ERROR));
    expect(screen.getByTestId("ai-visit-summary-enabled")).toHaveTextContent(`Włączone ${AT_LABEL}`);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(disableButton()).toBeEnabled();
  });

  it("wyłączenie: wyjątek sieci — toast, opcja dalej włączona", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    mutationFetchMock.mockRejectedValueOnce(new Error("sieć"));
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByRole("button", { name: "Wyłącz podsumowanie wizyty" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(DISABLE_ERROR));
    expect(screen.getByTestId("ai-visit-summary-enabled")).toBeInTheDocument();
    expect(disableButton()).toBeEnabled();
  });

  it("wyłączenie: 409 NOTICE_OUTDATED — komunikat serwera, opcja dalej włączona", async () => {
    const user = userEvent.setup();
    const serverMessage = "Treść ostrzeżenia została zmieniona. Odśwież stronę i przeczytaj ją ponownie";
    fetchMock.mockResolvedValueOnce(getOk(ENABLED));
    mutationFetchMock.mockResolvedValueOnce(
      jsonResponse(409, { success: false, code: AI_VISIT_SUMMARY_NOTICE_OUTDATED, error: serverMessage })
    );
    render(<AiVisitSummarySection />);

    await user.click(await screen.findByRole("button", { name: "Wyłącz podsumowanie wizyty" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(serverMessage);
    expect(screen.getByTestId("ai-visit-summary-enabled")).toBeInTheDocument();
    expect(toastMock.success).not.toHaveBeenCalled();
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

  it("odmontowanie w trakcie odczytu przerywa żądanie (AbortController)", async () => {
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const { unmount } = render(<AiVisitSummarySection />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = (fetchMock.mock.calls[0]![1] as RequestInit).signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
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
