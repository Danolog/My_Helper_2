"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useFormRecovery } from "@/hooks/use-form-recovery";
import { signUp } from "@/lib/auth-client";
import { sanitizeAuthError } from "@/lib/error-messages";
import { legalAcceptanceForm, type LegalAcceptanceForm } from "@/lib/legal/documents";
import {
  currentRegistrationParams,
  withRegistrationParams,
  type RegistrationParams,
} from "@/lib/registration-params";

/** Adres panelu po potwierdzeniu e-maila: konto bez salonu widzi tam ekran zakładania salonu. */
export const REGISTRATION_CALLBACK_PATH = "/dashboard";

/**
 * Adres powrotu z e-maila z parametrami źródła rejestracji z adresu strony
 * (`ref`, `utm_*`, `code` po filtrze; spec kreatora 1.1, 7.1). Bez
 * zapisu w urządzeniu: parametry jadą w adresie do ekranu zakładania salonu.
 */
export function registrationCallbackPath(params: RegistrationParams = currentRegistrationParams()): string {
  return withRegistrationParams(REGISTRATION_CALLBACK_PATH, params);
}

// Form has data when name or email is filled.
function hasFormData(state: { name?: unknown; email?: unknown }): boolean {
  return !!state.name || !!state.email;
}

/**
 * Rejestracja właściciela zakłada tylko konto. Salon, z nazwą oraz akceptacją
 * regulaminu i umowy powierzenia, powstaje w oknie zakładania salonu w panelu
 * (ekran 1 kreatora, SalonSetupScreen). Tam konto ma już sesję z potwierdzonym
 * e-mailem, a regulamin (pkt 6.3) i umowa powierzenia (§ 1 ust. 4) mówią, że
 * umowę z salonem zawieramy przy zakładaniu salonu. Każdy dokument akceptuje
 * się więc raz, w miejscu, gdzie powstaje dowód akceptacji (`legal_acceptances`).
 *
 * Rejestracja nie ma wyboru planu: okres próbny zakłada serwer, zawsze na
 * planie `SOLD_PLAN_SLUG` (spec kreatora 1.1, B1). Stary parametr `?plan=`
 * w adresie strony rejestracji nic nie zmienia.
 *
 * @param legalForm dokumenty do zaakceptowania przy zakładaniu salonu; domyślnie
 * stan z rejestru dokumentów (przed publikacją `null`). Formularz pokazuje tylko
 * informację, gdzie nastąpi akceptacja. Parametr istnieje, żeby test sprawdzał
 * oba stany bez atrapy modułu.
 */
export function useRegistration(
  legalForm: LegalAcceptanceForm | null = legalAcceptanceForm()
) {
  const router = useRouter();

  // Account form state
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [isPending, setIsPending] = useState(false);
  const [showVerificationMessage, setShowVerificationMessage] = useState(false);

  // Form recovery after page refresh. Szkic sprzed usunięcia wyboru planu może
  // mieć jeszcze pola `step` i `selectedPlan` — hak ich nie czyta.
  const {
    wasRecovered,
    getRecoveredState,
    saveFormState,
    clearSavedForm,
    setDirty,
  } = useFormRecovery<{
    name: string;
    email: string;
  }>({
    storageKey: "registration-form",
    warnOnUnload: true,
  });

  // Recovery banner only when the saved state contains form data
  const recoveredState = wasRecovered ? getRecoveredState() : null;
  const recoveredWithData = recoveredState !== null && hasFormData(recoveredState);

  // Recovery handler: restores form fields from localStorage
  const handleRestoreForm = () => {
    const saved = getRecoveredState();
    if (saved) {
      if (typeof saved.name === "string" && saved.name) setName(saved.name);
      if (typeof saved.email === "string" && saved.email) setEmail(saved.email);
    }
  };

  // Save form state on every change (debounced inside hook)
  useEffect(() => {
    saveFormState({ name, email });
    setDirty(hasFormData({ name, email }));
  }, [name, email, saveFormState, setDirty]);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const validateFields = (): boolean => {
    const errors: Record<string, string> = {};

    if (!name.trim()) {
      errors.name = "Wpisz swoje imie i nazwisko, np. Jan Kowalski";
    }
    if (!email.trim()) {
      errors.email = "Podaj adres email, np. jan@example.com";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = "Nieprawidlowy format email. Wpisz adres w formacie: nazwa@domena.pl";
    }
    if (!password) {
      errors.password = "Podaj hasło (minimum 8 znaków)";
    } else if (password.length < 8) {
      errors.password = "Hasło jest za krótkie. Wpisz co najmniej 8 znaków";
    }
    if (!confirmPassword) {
      errors.confirmPassword = "Wpisz hasło ponownie w celu potwierdzenia";
    } else if (password !== confirmPassword) {
      errors.confirmPassword = "Hasła nie są identyczne. Upewnij się, że oba pola zawierają to samo hasło";
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!validateFields()) {
      return;
    }

    setIsPending(true);

    try {
      const result = await signUp.email({
        name,
        email,
        password,
        // Link z e-maila prowadzi do panelu, gdzie konto bez salonu zakłada salon;
        // parametry źródła z adresu strony rejestracji jadą razem z nim.
        callbackURL: registrationCallbackPath(),
      });

      if (result.error) {
        setError(sanitizeAuthError(result.error.message, "Nie udało się utworzyć konta"));
      } else {
        // Salonu tu nie zakładamy (nawet gdy better-auth od razu daje sesję):
        // powstaje w panelu razem z nazwą i akceptacją dokumentów. Ekran
        // potwierdzenia jest ten sam przy nowym i przy zajętym adresie e-mail.
        clearSavedForm();
        setShowVerificationMessage(true);
      }
    } catch {
      setError("Wystąpił nieoczekiwany błąd");
    } finally {
      setIsPending(false);
    }
  };

  return {
    // Form state
    name,
    setName,
    email,
    setEmail,
    password,
    setPassword,
    confirmPassword,
    setConfirmPassword,
    error,
    setError,
    fieldErrors,
    isPending,
    showVerificationMessage,

    // Dokumenty akceptowane przy zakładaniu salonu (przed publikacją legalForm = null)
    legalForm,

    // Form recovery
    wasRecovered: recoveredWithData,
    clearSavedForm,

    // Actions
    clearFieldError,
    handleSubmit,
    handleRestoreForm,
    router,
  };
}
