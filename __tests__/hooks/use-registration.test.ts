import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { REGISTRATION_CALLBACK_PATH, useRegistration } from "@/components/auth/_hooks/use-registration";
import { mutationFetch } from "@/lib/api-client";
import { signUp } from "@/lib/auth-client";
import { LEGAL_DOCUMENTS, legalAcceptanceForm } from "@/lib/legal/documents";

// Hak formularza rejestracji właściciela. Rejestracja nie ma wyboru planu:
// okres próbny zakłada serwer (zawsze SOLD_PLAN_SLUG), więc hak nie pobiera
// listy planów, nie ma kroków i nie niesie planu w adresie powrotu z e-maila.
// Sprawdzamy: adres powrotu, brak żądań poza signUp, walidację pól, błędy
// signUp, przywracanie formularza (także ze szkicu sprzed zmiany, z polami
// step i selectedPlan) i argument setDirty.

type Recovered = Record<string, unknown>;

const recovery = vi.hoisted(() => ({
  state: null as Record<string, unknown> | null,
  saveFormState: vi.fn(),
  setDirty: vi.fn(),
  clearSavedForm: vi.fn(),
}));

// Pola akceptacji regulaminu i DPA domyślnie wyłączone jawnie (flaga false do
// prawdziwej funkcji), niezależnie od wartości flagi w module.
vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/legal/documents")>();
  return {
    ...actual,
    legalAcceptanceForm: (
      published = false,
      documents: import("@/lib/legal/documents").LegalDocuments = actual.LEGAL_DOCUMENTS,
    ) => actual.legalAcceptanceForm(published, documents),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/hooks/use-form-recovery", () => ({
  useFormRecovery: () => ({
    wasRecovered: recovery.state !== null,
    getRecoveredState: () => recovery.state,
    saveFormState: recovery.saveFormState,
    clearSavedForm: recovery.clearSavedForm,
    setDirty: recovery.setDirty,
  }),
}));

// Domyślnie potwierdzanie e-maila wyłączone: better-auth zwraca token sesji.
vi.mock("@/lib/auth-client", () => ({
  signUp: { email: vi.fn(async () => ({ data: { token: "session-token" }, error: null })) },
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));

const mockFetch = vi.fn(async () => new Response("{}", { status: 200 }));

function renderRegistration(...args: Parameters<typeof useRegistration>) {
  return renderHook(() => useRegistration(...args));
}

function fill(
  result: { current: ReturnType<typeof useRegistration> },
  values: Partial<Record<"name" | "email" | "password" | "confirmPassword", string>> = {},
) {
  const v = {
    name: "Anna Nowak",
    email: "anna@example.com",
    password: "Haslo12345",
    confirmPassword: "Haslo12345",
    ...values,
  };
  act(() => {
    result.current.setName(v.name);
    result.current.setEmail(v.email);
    result.current.setPassword(v.password);
    result.current.setConfirmPassword(v.confirmPassword);
  });
}

async function submit(result: { current: ReturnType<typeof useRegistration> }) {
  await act(async () => {
    await result.current.handleSubmit({ preventDefault: () => {} } as unknown as React.FormEvent);
  });
}

async function fillAndSubmit(result: { current: ReturnType<typeof useRegistration> }) {
  fill(result);
  await submit(result);
}

/** Argument jedynego wywołania signUp.email. */
function sentSignUp(): Record<string, unknown> {
  const calls = vi.mocked(signUp.email).mock.calls;
  expect(calls).toHaveLength(1);
  return (calls[0]?.[0] ?? {}) as Record<string, unknown>;
}

beforeEach(() => {
  recovery.state = null;
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("useRegistration — bez wyboru planu", () => {
  it("adres powrotu to /dashboard, bez parametru planu", () => {
    expect(REGISTRATION_CALLBACK_PATH).toBe("/dashboard");
  });

  it("hak nie pobiera listy planów i nie zwraca pól planu ani kroku", () => {
    const { result } = renderRegistration();
    expect(mockFetch).not.toHaveBeenCalled();
    for (const key of ["step", "selectedPlan", "selectedPlanData", "basicPlan", "proPlan", "plansError", "retryPlans", "handleSelectPlan"]) {
      expect(key in result.current, key).toBe(false);
    }
  });

  it("poprawne dane: signUp z callbackURL /dashboard bez planu, bez /api/register-subscription", async () => {
    const { result } = renderRegistration();
    await fillAndSubmit(result);
    const sent = sentSignUp();
    expect(sent).toEqual({
      name: "Anna Nowak",
      email: "anna@example.com",
      password: "Haslo12345",
      callbackURL: "/dashboard",
    });
    expect(String(sent.callbackURL)).not.toMatch(/plan/);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(result.current.showVerificationMessage).toBe(true);
    expect(recovery.clearSavedForm).toHaveBeenCalled();
  });
});

describe("useRegistration — walidacja pól", () => {
  it("puste pola: cztery błędy i bez wywołania signUp", async () => {
    const { result } = renderRegistration();
    await submit(result);
    expect(Object.keys(result.current.fieldErrors).sort()).toEqual(["confirmPassword", "email", "name", "password"]);
    expect(signUp.email).not.toHaveBeenCalled();
    expect(result.current.showVerificationMessage).toBe(false);
  });

  it("zły format e-maila: błąd pola email", async () => {
    const { result } = renderRegistration();
    fill(result, { email: "anna-example.com" });
    await submit(result);
    expect(result.current.fieldErrors.email).toMatch(/format/i);
    expect(signUp.email).not.toHaveBeenCalled();
  });

  it("hasło 7 znaków: za krótkie; 8 znaków: przechodzi", async () => {
    const short = renderRegistration();
    fill(short.result, { password: "Haslo12", confirmPassword: "Haslo12" });
    await submit(short.result);
    expect(short.result.current.fieldErrors.password).toMatch(/za krótkie/);
    expect(signUp.email).not.toHaveBeenCalled();

    const ok = renderRegistration();
    fill(ok.result, { password: "Haslo123", confirmPassword: "Haslo123" });
    await submit(ok.result);
    expect(ok.result.current.fieldErrors).toEqual({});
    expect(signUp.email).toHaveBeenCalledTimes(1);
  });

  it("różne hasła: błąd potwierdzenia", async () => {
    const { result } = renderRegistration();
    fill(result, { confirmPassword: "Inne12345" });
    await submit(result);
    expect(result.current.fieldErrors.confirmPassword).toMatch(/nie są identyczne/);
    expect(signUp.email).not.toHaveBeenCalled();
  });

  it("imię z samych spacji: błąd pola name", async () => {
    const { result } = renderRegistration();
    fill(result, { name: "   " });
    await submit(result);
    expect(result.current.fieldErrors.name).toBeDefined();
  });

  it("clearFieldError usuwa tylko wskazany błąd", async () => {
    const { result } = renderRegistration();
    await submit(result);
    act(() => result.current.clearFieldError("email"));
    expect(Object.keys(result.current.fieldErrors).sort()).toEqual(["confirmPassword", "name", "password"]);
  });
});

describe("useRegistration — odpowiedź signUp", () => {
  const PUBLISHED_FORM = legalAcceptanceForm(true, {
    ...LEGAL_DOCUMENTS,
    privacy: { ...LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
    terms: { ...LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
    dpa: { ...LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
  });

  function signUpReturnsNoSession() {
    vi.mocked(signUp.email).mockResolvedValueOnce({
      data: { token: null, user: { email: "anna@example.com" } },
      error: null,
    } as never);
  }

  it("token null: ekran potwierdzenia bez błędów, bez /api/register-subscription", async () => {
    signUpReturnsNoSession();
    const { result } = renderRegistration();
    await fillAndSubmit(result);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(result.current.showVerificationMessage).toBe(true);
    expect(result.current.error).toBe("");
    expect(result.current.isPending).toBe(false);
  });

  it("token null dwa razy (nowy i zajęty adres dają tę samą odpowiedź): ten sam stan haka", async () => {
    signUpReturnsNoSession();
    const first = renderRegistration();
    await fillAndSubmit(first.result);
    signUpReturnsNoSession();
    const second = renderRegistration();
    await fillAndSubmit(second.result);
    const pick = (r: ReturnType<typeof useRegistration>) => ({
      showVerificationMessage: r.showVerificationMessage,
      error: r.error,
    });
    expect(pick(second.result.current)).toEqual(pick(first.result.current));
  });

  it("opublikowane dokumenty: rejestracja bez zaznaczeń i bez wersji dokumentów w żądaniu", async () => {
    expect(PUBLISHED_FORM).not.toBeNull();
    const { result } = renderRegistration(PUBLISHED_FORM);
    expect(result.current.legalForm).toEqual(PUBLISHED_FORM);
    await fillAndSubmit(result);
    expect(JSON.stringify(sentSignUp())).not.toMatch(/termsVersion|dpaVersion/);
    expect(result.current.showVerificationMessage).toBe(true);
  });

  it("dokumenty nieopublikowane (domyślny stan atrapy): legalForm null", () => {
    const { result } = renderRegistration();
    expect(result.current.legalForm).toBeNull();
  });

  it("błąd signUp: komunikat błędu, bez ekranu potwierdzenia, szkic zostaje", async () => {
    vi.mocked(signUp.email).mockResolvedValueOnce({
      data: null,
      error: { message: "Invalid email", status: 400, statusText: "Bad Request" },
    } as never);
    const { result } = renderRegistration();
    await fillAndSubmit(result);
    expect(result.current.showVerificationMessage).toBe(false);
    expect(result.current.error).not.toBe("");
    expect(result.current.isPending).toBe(false);
    expect(recovery.clearSavedForm).not.toHaveBeenCalled();
  });

  it("signUp rzuca wyjątek: komunikat nieoczekiwanego błędu", async () => {
    vi.mocked(signUp.email).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderRegistration();
    await fillAndSubmit(result);
    expect(result.current.showVerificationMessage).toBe(false);
    expect(result.current.error).toBe("Wystąpił nieoczekiwany błąd");
    expect(result.current.isPending).toBe(false);
  });

  it("odpowiedź bez pola token (data: {}): ekran potwierdzenia", async () => {
    vi.mocked(signUp.email).mockResolvedValueOnce({ data: {}, error: null } as never);
    const { result } = renderRegistration();
    await fillAndSubmit(result);
    expect(result.current.showVerificationMessage).toBe(true);
  });
});

describe("useRegistration — przywracanie formularza", () => {
  it("brak zapisanego stanu: wasRecovered false; setDirty false, po setName true", () => {
    const { result } = renderRegistration();
    expect(result.current.wasRecovered).toBe(false);
    expect(recovery.setDirty).toHaveBeenLastCalledWith(false);
    act(() => result.current.setName("Anna"));
    expect(recovery.setDirty).toHaveBeenLastCalledWith(true);
  });

  it("zapis formularza ma tylko imię i e-mail (bez hasła i planu)", () => {
    const { result } = renderRegistration();
    act(() => {
      result.current.setName("Anna");
      result.current.setEmail("anna@example.com");
      result.current.setPassword("Haslo12345");
    });
    expect(recovery.saveFormState).toHaveBeenLastCalledWith({ name: "Anna", email: "anna@example.com" });
  });

  it("zapisany stan z danymi: wasRecovered true, handleRestoreForm przywraca imię i e-mail", () => {
    recovery.state = { name: "Anna Nowak", email: "anna@example.com" } satisfies Recovered;
    const { result } = renderRegistration();
    expect(result.current.wasRecovered).toBe(true);
    act(() => result.current.handleRestoreForm());
    expect(result.current.name).toBe("Anna Nowak");
    expect(result.current.email).toBe("anna@example.com");
  });

  it("szkic sprzed zmiany ({ step, selectedPlan: \"pro\", name, email }): przywraca dane, plan pomija", async () => {
    recovery.state = { step: 2, selectedPlan: "pro", name: "Anna Nowak", email: "anna@example.com" };
    const { result } = renderRegistration();
    expect(result.current.wasRecovered).toBe(true);
    act(() => result.current.handleRestoreForm());
    expect(result.current.name).toBe("Anna Nowak");
    expect("selectedPlan" in result.current).toBe(false);
    fill(result);
    await submit(result);
    expect(sentSignUp().callbackURL).toBe("/dashboard");
  });

  it("szkic bez danych ({ step: 1, selectedPlan: \"pro\", name: \"\", email: \"\" }): wasRecovered false", () => {
    recovery.state = { step: 1, selectedPlan: "pro", name: "", email: "" };
    const { result } = renderRegistration();
    expect(result.current.wasRecovered).toBe(false);
  });

  it("szkic z polem innego typu (name: 5): handleRestoreForm go pomija", () => {
    recovery.state = { name: 5, email: "anna@example.com" };
    const { result } = renderRegistration();
    act(() => result.current.handleRestoreForm());
    expect(result.current.name).toBe("");
    expect(result.current.email).toBe("anna@example.com");
  });
});

describe("useRegistration — parametry źródła w adresie powrotu (spec kreatora 7.1)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("parametry z adresu /register jadą w callbackURL po filtrze; inne parametry odpadają; ścieżka względna", async () => {
    window.history.replaceState(null, "", "/register?ref=partner-anna&utm_source=fb&email=a%40b.pl&code=%3Cx%3E");
    const { result } = renderRegistration();
    await fillAndSubmit(result);

    const callback = String(sentSignUp().callbackURL);
    expect(callback).toBe("/dashboard?ref=partner-anna&utm_source=fb");
    expect(callback.startsWith("/") && !callback.startsWith("//")).toBe(true);
  });

  it("registrationCallbackPath: bez parametrów → sam REGISTRATION_CALLBACK_PATH", async () => {
    const { registrationCallbackPath } = await import("@/components/auth/_hooks/use-registration");
    expect(registrationCallbackPath({})).toBe(REGISTRATION_CALLBACK_PATH);
    expect(registrationCallbackPath({ utm_campaign: "zima" })).toBe("/dashboard?utm_campaign=zima");
  });
});
