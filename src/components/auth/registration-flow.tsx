"use client"

import type { LegalAcceptanceForm } from "@/lib/legal/documents"
import { StepAccountDetails } from "./_components/StepAccountDetails"
import { StepConfirmation } from "./_components/StepConfirmation"
import { REGISTRATION_CALLBACK_PATH, useRegistration } from "./_hooks/use-registration"

interface RegistrationFlowProps {
  /** Dokumenty akceptowane przy zakładaniu salonu; bez wartości stan z rejestru dokumentów. */
  legalForm?: LegalAcceptanceForm | null
}

/**
 * Rejestracja właściciela: dane konta, potem ekran potwierdzenia. Bez wyboru
 * planu — okres próbny zakłada serwer na planie `SOLD_PLAN_SLUG`.
 */
export function RegistrationFlow({ legalForm: legalFormOverride }: RegistrationFlowProps) {
  const {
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
    legalForm,
    wasRecovered,
    clearSavedForm,
    clearFieldError,
    handleSubmit,
    handleRestoreForm,
    router,
  } = useRegistration(legalFormOverride)

  // Verification message after successful signup
  if (showVerificationMessage) {
    return (
      <StepConfirmation
        email={email}
        onNavigateToDashboard={() => {
          router.replace(REGISTRATION_CALLBACK_PATH)
          router.refresh()
        }}
        onSetError={setError}
      />
    )
  }

  return (
    <StepAccountDetails
      name={name}
      email={email}
      password={password}
      confirmPassword={confirmPassword}
      error={error}
      fieldErrors={fieldErrors}
      isPending={isPending}
      wasRecovered={wasRecovered}
      legalForm={legalForm}
      onNameChange={setName}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onConfirmPasswordChange={setConfirmPassword}
      onClearFieldError={clearFieldError}
      onSubmit={handleSubmit}
      onRestore={handleRestoreForm}
      onDismissRecovery={clearSavedForm}
    />
  )
}
