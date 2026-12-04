import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * „Zapisz i dodaj następną”: po udanym zapisie formularz jest pusty, dialog
 * zostaje otwarty, tost podaje imię i nazwisko. Po błędzie nic nie znika.
 * Dwa wywołania w trakcie zapisu = jeden POST.
 */

const recovery = {
  wasRecovered: false,
  isDirty: false,
  saveFormState: vi.fn(),
  getRecoveredState: vi.fn(() => null),
  clearSavedForm: vi.fn(),
  setDirty: vi.fn(),
};

vi.mock("@/hooks/use-form-recovery", () => ({
  useFormRecovery: () => recovery,
}));

vi.mock("@/hooks/use-tab-sync", () => ({
  useTabSync: () => ({ notifyChange: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/dashboard/clients",
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const mutationFetch = vi.fn();
vi.mock("@/lib/api-client", () => ({
  mutationFetch: (...args: unknown[]) => mutationFetch(...args),
}));

import { useClientsData } from "@/app/dashboard/clients/_hooks/use-clients-data";

function jsonResponse(body: unknown) {
  return { json: async () => body } as Response;
}

function renderFilledForm() {
  // salonId = null: hook nie pobiera listy, testujemy sam zapis formularza.
  const hook = renderHook(() => useClientsData(null));
  act(() => {
    hook.result.current.setDialogOpen(true);
    hook.result.current.setFormFirstName("Anna");
    hook.result.current.setFormLastName("Kowalska");
    hook.result.current.setFormPhone("");
    hook.result.current.setFormEmail("anna@example.com");
    hook.result.current.setFormNotes("Rano");
  });
  return hook;
}

describe("useClientsData — Zapisz i dodaj następną", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears the form, keeps the dialog open and names the saved client", async () => {
    mutationFetch.mockResolvedValue(jsonResponse({ success: true }));
    const { result } = renderFilledForm();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.handleSaveClient({ keepOpen: true });
    });

    expect(saved).toBe(true);
    expect(mutationFetch).toHaveBeenCalledTimes(1);
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.formFirstName).toBe("");
    expect(result.current.formLastName).toBe("");
    expect(result.current.formEmail).toBe("");
    expect(result.current.formNotes).toBe("");
    expect(result.current.saving).toBe(false);
    expect(toastSuccess).toHaveBeenCalledWith(
      "Zapisano: Anna Kowalska. Wpisz następną klientkę.",
    );
  });

  it("still closes the dialog on the plain save", async () => {
    mutationFetch.mockResolvedValue(jsonResponse({ success: true }));
    const { result } = renderFilledForm();

    await act(async () => {
      await result.current.handleSaveClient();
    });

    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.formFirstName).toBe("");
  });

  it("keeps the form filled when the API rejects the save", async () => {
    mutationFetch.mockResolvedValue(
      jsonResponse({ success: false, error: "Klient o tym numerze już istnieje" }),
    );
    const { result } = renderFilledForm();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.handleSaveClient({ keepOpen: true });
    });

    expect(saved).toBe(false);
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.formFirstName).toBe("Anna");
    expect(result.current.formLastName).toBe("Kowalska");
    expect(result.current.formEmail).toBe("anna@example.com");
    expect(result.current.formNotes).toBe("Rano");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("Klient o tym numerze już istnieje");
  });

  it("keeps the form filled when the network fails", async () => {
    mutationFetch.mockRejectedValue(new Error("boom"));
    const { result } = renderFilledForm();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.handleSaveClient({ keepOpen: true });
    });

    expect(saved).toBe(false);
    expect(result.current.formFirstName).toBe("Anna");
    expect(result.current.formNotes).toBe("Rano");
    expect(result.current.saving).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("sends one POST when called twice before the first save finishes", async () => {
    let resolveFetch: (r: Response) => void = () => {};
    mutationFetch.mockImplementation(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; }),
    );
    const { result } = renderFilledForm();

    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = result.current.handleSaveClient({ keepOpen: true });
      second = result.current.handleSaveClient({ keepOpen: true });
    });

    expect(mutationFetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFetch(jsonResponse({ success: true }));
      await first;
    });
    await expect(second).resolves.toBe(false);
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("does not send anything when required fields are empty", async () => {
    const { result } = renderHook(() => useClientsData(null));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.handleSaveClient({ keepOpen: true });
    });

    expect(saved).toBe(false);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(result.current.formErrors.firstName).toBeDefined();
  });
});
