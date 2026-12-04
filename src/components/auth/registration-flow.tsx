"use client"

import type { LegalAcceptanceForm } from "@/lib/legal/documents"
import { dashboardPathWithPlan } from "@/lib/registration-plan"
import { StepAccountDetails } from "./_components/StepAccountDetails"
import { StepConfirmation } from "./_components/StepConfirmation"
import { StepPlanSelection } from "./_components/StepPlanSelection"
import { useRegistration } from "./_hooks/use-registration"

interface RegistrationFlowProps {
  preselectedPlan: string | null
  /** Dokumenty akceptowane przy zakładaniu salonu; bez wartości stan z rejestru dokumentów. */
  legalForm?: LegalAcceptanceForm | null
  /** Stan wyłącznika `AI_IN_PLAN` z serwera; steruje zastrzeżeniem o AI na karcie Pro. */
  aiInPlanOpen?: boolean | undefined
}

export function RegistrationFlow({
  preselectedPlan,
  legalForm: legalFormOverride,
  aiInPlanOpen,
}: RegistrationFlowProps) {
  const {
    step,
    selectedPlan,
    selectedPlanData,
    plansLoading,
    plansError,
    retryPlans,
    basicPlan,
    proPlan,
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
    handleSelectPlan,
    handleContinueToAccount,
    handleBackToPlanSelection,
    clearFieldError,
    handleSubmit,
    handleRestoreForm,
    router,
  } = useRegistration(preselectedPlan, legalFormOverride)

  // Verification message after successful signup
  if (showVerificationMessage) {
    return (
      <StepConfirmation
        email={email}
        selectedPlan={selectedPlan}
        selectedPlanData={selectedPlanData}
        onNavigateToDashboard={() => {
          router.replace(dashboardPathWithPlan(selectedPlan))
          router.refresh()
        }}
        onSetError={setError}
      />
    )
  }

  // Step 1: Plan Selection
  if (step === 1) {
    return (
      <StepPlanSelection
        selectedPlan={selectedPlan}
        plansLoading={plansLoading}
        plansError={plansError}
        onRetryPlans={retryPlans}
        basicPlan={basicPlan}
        proPlan={proPlan}
        onSelectPlan={handleSelectPlan}
        onContinue={handleContinueToAccount}
        aiInPlanOpen={aiInPlanOpen}
      />
    )
  }

  // Step 2: Account Details
  return (
    <StepAccountDetails
      selectedPlan={selectedPlan}
      selectedPlanData={selectedPlanData}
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
      onBack={handleBackToPlanSelection}
      onSubmit={handleSubmit}
      onRestore={handleRestoreForm}
      onDismissRecovery={clearSavedForm}
    />
  )
}
