"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useFormRecovery } from "@/hooks/use-form-recovery";
import { signUp } from "@/lib/auth-client";
import { sanitizeAuthError } from "@/lib/error-messages";
import { legalAcceptanceForm, type LegalAcceptanceForm } from "@/lib/legal/documents";
import { PLANS_ON_SALE, isPlanOnSale, planOnSaleOr } from "@/lib/plan-catalog";
import { dashboardPathWithPlan } from "@/lib/registration-plan";

export type Plan = {
  id: string;
  name: string;
  slug: string;
  priceMonthly: string;
  features: string[];
  isActive: boolean;
};

// Form has data when name or email is filled, or — only when PLANS_ON_SALE
// does not hold exactly one plan — a plan is selected.
function hasFormData(
  state: { selectedPlan: string | null; name: string; email: string },
  singlePlanOnSale: boolean
): boolean {
  return !!state.name || !!state.email || (!singlePlanOnSale && !!state.selectedPlan);
}

/** Komunikat kroku wyboru planu, gdy listy planów nie udało się pobrać. */
export const PLANS_FETCH_ERROR =
  "Nie udało się wczytać planów. Spróbuj ponownie za chwilę.";

/**
 * Rejestracja właściciela zakłada tylko konto. Salon, z nazwą, planem oraz
 * akceptacją regulaminu i umowy powierzenia, powstaje w oknie zakładania salonu
 * w panelu (ekran 1 kreatora, SalonSetupScreen). Tam konto ma już sesję z potwierdzonym e-mailem,
 * a regulamin (pkt 6.3) i umowa powierzenia (§ 1 ust. 4) mówią, że umowę z salonem
 * zawieramy przy zakładaniu salonu. Każdy dokument akceptuje się więc raz,
 * w miejscu, gdzie powstaje dowód akceptacji (`legal_acceptances`).
 *
 * Plan wybrany tutaj trafia jeszcze do adresu panelu (`dashboardPathWithPlan`),
 * ale ekran 1 kreatora go nie czyta: plan okresu próbnego ustawia serwer
 * (spec kreatora 1.1, B1). Krok wyboru planu znika z rejestracji osobno.
 *
 * @param legalForm dokumenty do zaakceptowania przy zakładaniu salonu; domyślnie
 * stan z rejestru dokumentów (przed publikacją `null`). Formularz pokazuje tylko
 * informację, gdzie nastąpi akceptacja. Parametr istnieje, żeby test sprawdzał
 * oba stany bez atrapy modułu.
 */
export function useRegistration(
  preselectedPlan: string | null,
  legalForm: LegalAcceptanceForm | null = legalAcceptanceForm()
) {
  const router = useRouter();

  // Step management: 1 = plan selection, 2 = account details
  const singlePlanOnSale = PLANS_ON_SALE.length === 1;
  const [step, setStep] = useState(singlePlanOnSale || preselectedPlan ? 2 : 1);
  const [selectedPlan, setSelectedPlan] = useState<string | null>(
    singlePlanOnSale || preselectedPlan ? planOnSaleOr(preselectedPlan) : null
  );

  // Plans data
  const [plans, setPlans] = useState<Plan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState<string | null>(null);
  // Zwiększany przez retryPlans: każda zmiana pobiera listę planów od nowa.
  const [plansRequest, setPlansRequest] = useState(0);

  // Account form state
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [isPending, setIsPending] = useState(false);
  const [showVerificationMessage, setShowVerificationMessage] = useState(false);

  // Form recovery after page refresh
  const {
    wasRecovered,
    getRecoveredState,
    saveFormState,
    clearSavedForm,
    setDirty,
  } = useFormRecovery<{
    step: number;
    selectedPlan: string | null;
    name: string;
    email: string;
  }>({
    storageKey: "registration-form",
    warnOnUnload: true,
  });

  // Recovery banner only when the saved state contains form data
  const recoveredState = wasRecovered ? getRecoveredState() : null;
  const recoveredWithData =
    recoveredState !== null && hasFormData(recoveredState, singlePlanOnSale);

  // Recovery handler: restores form fields from localStorage
  const handleRestoreForm = () => {
    const saved = getRecoveredState();
    if (saved) {
      if (saved.name) setName(saved.name);
      if (saved.email) setEmail(saved.email);
      if (saved.selectedPlan) setSelectedPlan(planOnSaleOr(saved.selectedPlan));
      if (saved.step) setStep(saved.step);
    }
  };

  // Save form state on every change (debounced inside hook)
  useEffect(() => {
    const hasData = hasFormData({ selectedPlan, name, email }, singlePlanOnSale);
    saveFormState({ step, selectedPlan, name, email });
    setDirty(hasData);
  }, [step, selectedPlan, name, email, singlePlanOnSale, saveFormState, setDirty]);

  // Lista planów do kroku wyboru planu. Bez niej krok 1 nie ma kart, a „Dalej”
  // zostaje nieaktywne — rejestracja bez planu w adresie by utknęła. Dlatego
  // błąd (sieć, odpowiedź inna niż 2xx, brak success albo brak planu
  // w sprzedaży na liście) daje komunikat i ponowienie (retryPlans). Krok 2
  // (plan z adresu albo jedyny w sprzedaży) nie potrzebuje listy: trasa
  // salonu dostaje slug, a brakuje tylko ceny w podsumowaniu planu.
  useEffect(() => {
    let cancelled = false;
    async function fetchPlans() {
      try {
        const res = await fetch("/api/subscription-plans");
        if (!res.ok) throw new Error("Failed to fetch plans");
        const data: unknown = await res.json();
        const list =
          typeof data === "object" && data !== null && (data as { success?: unknown }).success
            ? (data as { data?: unknown }).data
            : undefined;
        if (!Array.isArray(list) || !list.some((p) => isPlanOnSale(p?.slug))) {
          throw new Error("No plan on sale in response");
        }
        if (!cancelled) setPlans(list as Plan[]);
      } catch {
        if (!cancelled) setPlansError(PLANS_FETCH_ERROR);
      } finally {
        if (!cancelled) setPlansLoading(false);
      }
    }
    fetchPlans();
    return () => {
      cancelled = true;
    };
  }, [plansRequest]);

  const retryPlans = useCallback(() => {
    setPlansError(null);
    setPlansLoading(true);
    setPlansRequest((n) => n + 1);
  }, []);

  const basicPlan = plans.find((p) => p.slug === "basic");
  const proPlan = isPlanOnSale("pro")
    ? plans.find((p) => p.slug === "pro")
    : undefined;
  const selectedPlanData = plans.find((p) => p.slug === selectedPlan);

  const handleSelectPlan = (slug: string) => {
    setSelectedPlan(slug);
  };

  const handleContinueToAccount = () => {
    if (selectedPlan) {
      setStep(2);
    }
  };

  const handleBackToPlanSelection = () => {
    setStep(1);
  };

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
        // Link z e-maila prowadzi do zakładania salonu z planem wybranym tutaj
        // (plan spoza sprzedaży zamieniony na plan w sprzedaży, jak dotąd).
        callbackURL: dashboardPathWithPlan(selectedPlan ? planOnSaleOr(selectedPlan) : null),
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
    // Step state
    step,
    selectedPlan,
    selectedPlanData,

    // Plans data
    plans,
    plansLoading,
    plansError,
    retryPlans,
    basicPlan,
    proPlan,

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
    handleSelectPlan,
    handleContinueToAccount,
    handleBackToPlanSelection,
    clearFieldError,
    handleSubmit,
    handleRestoreForm,
    router,
  };
}
