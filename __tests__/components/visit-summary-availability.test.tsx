/**
 * Przycisk „Generuj podsumowanie AI” w obu oknach wizyty (okno zakończenia
 * wizyty i notatki na stronie wizyty) zależnie od opcji salonu.
 *
 * - `enabled: false`: przycisk nieaktywny dla każdej roli, klik nie woła
 *   trasy podsumowania; link „Włącz w ustawieniach” do karty opcji widzi
 *   tylko właściciel, recepcja i pracownik dostają zdanie bez linku.
 * - `enabled: true`: przycisk aktywny i stała linia o danych wysyłanych
 *   do Google.
 * - Błąd odczytu opcji: przycisk nieaktywny.
 * - 403 `AI_VISIT_SUMMARY_DISABLED` z trasy podsumowania: toast z tekstem
 *   serwera i przycisk nieaktywny (w notatkach także „Generuj ponownie”).
 * - POST trasy podsumowania idzie przez `mutationFetch` (nagłówek CSRF).
 * - Hook: ponowna aktywacja zaczyna od „loading”, odmontowanie przerywa odczyt.
 *
 * Mutacje kontrolne: link pokazywany bez sprawdzenia roli → czerwony test
 * „… nie widzi linku do ustawień”; POST podsumowania zwykłym `fetch` →
 * czerwone testy kliknięcia w obu oknach.
 */
import type { ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompleteAppointmentDialog } from "@/components/appointments/complete-appointment-dialog";
import { AppointmentNotes } from "@/components/appointments/detail/appointment-notes";
import type { AppointmentDetail } from "@/components/appointments/detail/types";
import {
  AI_VISIT_SUMMARY_SETTINGS_HREF,
  VISIT_SUMMARY_CHECK_FAILED_TEXT,
  VISIT_SUMMARY_DISABLED_STAFF_TEXT,
  VISIT_SUMMARY_DISABLED_TEXT,
  VISIT_SUMMARY_ENABLE_LINK_TEXT,
  VISIT_SUMMARY_GENERATE_NOTICE,
  useVisitSummaryAvailability,
} from "@/components/appointments/visit-summary-availability";
import { RoleProvider } from "@/components/dashboard/role-provider";
import {
  AI_VISIT_SUMMARY_DISABLED,
  AI_VISIT_SUMMARY_DISABLED_MESSAGE,
} from "@/lib/ai/visit-summary-option";
import type { SalonRole } from "@/lib/salon-context";

const mutationFetch = vi.fn();
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => mutationFetch(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const OPTION_URL = "/api/salon/ai-visit-summary";
const SUMMARY_URL = "/api/ai/appointments/auto-summary";
const ROLES: SalonRole[] = ["owner", "receptionist", "employee"];

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const SUMMARY = {
  keyPoints: ["Koloryzacja"],
  productRecommendations: [],
  followUpTiming: "za 6 tygodni",
  fullSummary: "Wizyta przebiegła bez uwag.",
};

const fetchMock = vi.fn();

const COMPLETE_URL = "/api/appointments/appt-1/complete";

/**
 * GET opcji idzie zwykłym `fetch`, a POST trasy podsumowania (jak zakończenie
 * wizyty) przez `mutationFetch`, który dokłada nagłówek CSRF — bez niego proxy
 * odpowiada 403 `CSRF_MISSING`. Trasa podsumowania przez globalny `fetch`
 * rzuca błąd, więc powrót do zwykłego `fetch` daje czerwony wynik.
 */
function routeFetch(option: Response | Error, summary: Response = jsonResponse(200, { success: true, summary: SUMMARY })) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === OPTION_URL) {
      if (option instanceof Error) throw option;
      return option;
    }
    throw new Error(`nieoczekiwany adres zwykłego fetch: ${url}`);
  });
  mutationFetch.mockImplementation(async (url: string) => {
    if (url === COMPLETE_URL) return jsonResponse(200, { success: true });
    if (url === SUMMARY_URL) return summary;
    throw new Error(`nieoczekiwany adres mutationFetch: ${url}`);
  });
}

const optionResponse = (enabled: boolean) => jsonResponse(200, { success: true, data: { enabled } });

function summaryCalls() {
  return mutationFetch.mock.calls.filter(([url]) => url === SUMMARY_URL);
}

function plainFetchSummaryCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === SUMMARY_URL);
}

beforeEach(() => {
  fetchMock.mockReset();
  mutationFetch.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// -------------------------------------------------------
// Okno zakończenia wizyty
// -------------------------------------------------------

const dialogAppointment = {
  id: "appt-1",
  employeeId: "emp-1",
  status: "scheduled",
  service: { id: "svc-1", name: "Strzyżenie", basePrice: "120.00", baseDuration: 60 },
  employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak" },
  client: { id: "cli-1", firstName: "Ewa", lastName: "Kowalska" },
};

function wrap(role: SalonRole, children: ReactNode) {
  return <RoleProvider role={role}>{children}</RoleProvider>;
}

/** Okno po zakończeniu wizyty — dopiero wtedy jest przycisk podsumowania. */
async function renderCompletedDialog(role: SalonRole) {
  render(
    wrap(
      role,
      <CompleteAppointmentDialog
        open
        onOpenChange={vi.fn()}
        appointment={dialogAppointment}
        materials={[]}
        onCompleted={vi.fn()}
      />
    )
  );
  fireEvent.click(screen.getByTestId("payment-method-cash"));
  fireEvent.click(screen.getByTestId("confirm-complete-btn"));
  return screen.findByTestId("generate-summary-btn");
}

// -------------------------------------------------------
// Notatki na stronie wizyty
// -------------------------------------------------------

function notesAppointment(status: string): AppointmentDetail {
  return { id: "appt-1", status, notes: "Notatka" } as unknown as AppointmentDetail;
}

function renderNotes(role: SalonRole, status = "completed") {
  render(wrap(role, <AppointmentNotes appointment={notesAppointment(status)} onNotesSaved={vi.fn()} />));
  return screen.findByTestId("generate-ai-summary-btn");
}

const DIALOGS = [
  ["okno zakończenia wizyty", renderCompletedDialog],
  ["notatki wizyty", (role: SalonRole) => renderNotes(role)],
] as const;

describe.each(DIALOGS)("%s — opcja salonu", (_name, renderButton) => {
  describe.each(ROLES)("rola %s", (role) => {
    it("enabled: false — przycisk nieaktywny, klik nie woła trasy podsumowania", async () => {
      routeFetch(optionResponse(false));
      const button = await renderButton(role);

      await waitFor(() => expect(screen.getByTestId("visit-summary-disabled")).toBeInTheDocument());
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(summaryCalls()).toHaveLength(0);
      expect(screen.queryByText(VISIT_SUMMARY_GENERATE_NOTICE)).not.toBeInTheDocument();
      expect(screen.getByTestId("visit-summary-disabled")).toHaveTextContent(VISIT_SUMMARY_DISABLED_TEXT);
    });

    if (role === "owner") {
      it("enabled: false — właściciel widzi link do karty opcji w ustawieniach", async () => {
        routeFetch(optionResponse(false));
        await renderButton(role);

        const link = await screen.findByRole("link", { name: VISIT_SUMMARY_ENABLE_LINK_TEXT });
        expect(link).toHaveAttribute("href", AI_VISIT_SUMMARY_SETTINGS_HREF);
        expect(AI_VISIT_SUMMARY_SETTINGS_HREF).toBe("/dashboard/settings/ai#podsumowanie-wizyty");
      });
    } else {
      it("enabled: false — nie widzi linku do ustawień, tylko informację o właścicielu", async () => {
        routeFetch(optionResponse(false));
        await renderButton(role);

        const note = await screen.findByTestId("visit-summary-disabled");
        expect(note).toHaveTextContent(VISIT_SUMMARY_DISABLED_STAFF_TEXT);
        expect(screen.queryByRole("link", { name: VISIT_SUMMARY_ENABLE_LINK_TEXT })).not.toBeInTheDocument();
        expect(note.querySelector("a")).toBeNull();
      });
    }

    it("enabled: true — przycisk aktywny, stała linia pod przyciskiem, klik woła trasę", async () => {
      routeFetch(optionResponse(true));
      const button = await renderButton(role);

      expect(await screen.findByTestId("visit-summary-notice")).toHaveTextContent(VISIT_SUMMARY_GENERATE_NOTICE);
      expect(button).toBeEnabled();
      expect(screen.queryByRole("link", { name: VISIT_SUMMARY_ENABLE_LINK_TEXT })).not.toBeInTheDocument();

      fireEvent.click(button);
      await waitFor(() => expect(summaryCalls()).toHaveLength(1));
      expect(summaryCalls()[0]![1]).toMatchObject({ method: "POST" });
      expect(plainFetchSummaryCalls()).toHaveLength(0);
      // Odpowiedź przyszła przez mutationFetch: podsumowanie na ekranie, bez błędu.
      expect(await screen.findByText(SUMMARY.fullSummary)).toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("403 AI_VISIT_SUMMARY_DISABLED z trasy — toast z tekstem serwera, przycisk nieaktywny", async () => {
      routeFetch(
        optionResponse(true),
        jsonResponse(403, { code: AI_VISIT_SUMMARY_DISABLED, error: AI_VISIT_SUMMARY_DISABLED_MESSAGE })
      );
      const button = await renderButton(role);
      await waitFor(() => expect(button).toBeEnabled());

      fireEvent.click(button);

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(AI_VISIT_SUMMARY_DISABLED_MESSAGE));
      expect(await screen.findByTestId("visit-summary-disabled")).toBeInTheDocument();
      expect(button).toBeDisabled();
      expect(screen.queryByText(VISIT_SUMMARY_GENERATE_NOTICE)).not.toBeInTheDocument();
    });
  });

  it("błąd odczytu opcji — przycisk nieaktywny z informacją", async () => {
    routeFetch(new Error("sieć"));
    const button = await renderButton("owner");

    expect(await screen.findByText(VISIT_SUMMARY_CHECK_FAILED_TEXT)).toBeInTheDocument();
    expect(button).toBeDisabled();
  });

  it("odpowiedź bez jawnego enabled: true (np. 403) — przycisk nieaktywny", async () => {
    routeFetch(jsonResponse(403, { success: false, error: "Brak uprawnień" }));
    const button = await renderButton("employee");

    expect(await screen.findByText(VISIT_SUMMARY_CHECK_FAILED_TEXT)).toBeInTheDocument();
    expect(button).toBeDisabled();
  });
});

describe("kiedy okna czytają opcję", () => {
  it("okno zakończenia wizyty nie czyta opcji przed zakończeniem wizyty", () => {
    routeFetch(optionResponse(true));
    render(
      wrap(
        "owner",
        <CompleteAppointmentDialog
          open
          onOpenChange={vi.fn()}
          appointment={dialogAppointment}
          materials={[]}
          onCompleted={vi.fn()}
        />
      )
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("notatki niezakończonej wizyty nie czytają opcji i nie mają przycisku", () => {
    routeFetch(optionResponse(true));
    render(wrap("owner", <AppointmentNotes appointment={notesAppointment("scheduled")} onNotesSaved={vi.fn()} />));
    expect(screen.queryByTestId("generate-ai-summary-btn")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("notatki: przycisk „Generuj ponownie” też zależy od opcji", async () => {
    routeFetch(optionResponse(true));
    const button = await renderNotes("receptionist");
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    const regenerate = await screen.findByTestId("regenerate-ai-summary-btn");
    expect(regenerate).toBeEnabled();
    expect(screen.getByTestId("visit-summary-notice")).toHaveTextContent(VISIT_SUMMARY_GENERATE_NOTICE);
  });

  it("notatki: „Generuj ponownie” nieaktywny, gdy opcję wyłączono (403 z trasy)", async () => {
    routeFetch(optionResponse(true));
    const button = await renderNotes("employee");
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const regenerate = await screen.findByTestId("regenerate-ai-summary-btn");
    await waitFor(() => expect(regenerate).toBeEnabled());

    // Właściciel wyłączył opcję po wygenerowaniu pierwszego podsumowania.
    routeFetch(
      optionResponse(true),
      jsonResponse(403, { code: AI_VISIT_SUMMARY_DISABLED, error: AI_VISIT_SUMMARY_DISABLED_MESSAGE })
    );
    fireEvent.click(regenerate);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(AI_VISIT_SUMMARY_DISABLED_MESSAGE));
    expect(regenerate).toBeDisabled();
    expect(screen.getByTestId("visit-summary-disabled")).toHaveTextContent(VISIT_SUMMARY_DISABLED_TEXT);

    const callsBefore = summaryCalls().length;
    fireEvent.click(regenerate);
    expect(summaryCalls()).toHaveLength(callsBefore);
  });
});

describe("useVisitSummaryAvailability", () => {
  it("ponowna aktywacja wraca do „loading”, zanim przyjdzie nowa odpowiedź", async () => {
    routeFetch(optionResponse(true));
    const { result, rerender } = renderHook(({ active }) => useVisitSummaryAvailability(active), {
      initialProps: { active: true },
    });
    await waitFor(() => expect(result.current.state).toBe("enabled"));

    rerender({ active: false });
    expect(result.current.canGenerate).toBe(false);

    // Drugi odczyt czeka na odpowiedź: przycisk nie może działać na starym stanie.
    let resolveOption: (res: Response) => void = () => {};
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => { resolveOption = resolve; })
    );
    rerender({ active: true });
    expect(result.current.state).toBe("loading");
    expect(result.current.canGenerate).toBe(false);

    await act(async () => resolveOption(optionResponse(false)));
    expect(result.current.state).toBe("disabled");
  });

  it("po markDisabled i ponownej aktywacji stan nie zostaje „disabled” do odpowiedzi", async () => {
    routeFetch(optionResponse(true));
    const { result, rerender } = renderHook(({ active }) => useVisitSummaryAvailability(active), {
      initialProps: { active: true },
    });
    await waitFor(() => expect(result.current.state).toBe("enabled"));
    act(() => result.current.markDisabled());
    expect(result.current.state).toBe("disabled");

    rerender({ active: false });
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    rerender({ active: true });
    expect(result.current.state).toBe("loading");
  });

  it("odmontowanie w trakcie odczytu przerywa żądanie (AbortController)", () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const { unmount } = renderHook(() => useVisitSummaryAvailability(true));
    const signal = (fetchMock.mock.calls[0]![1] as RequestInit).signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });
});
