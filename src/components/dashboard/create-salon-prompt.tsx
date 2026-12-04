"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Building2, Crown, Loader2, Zap } from "lucide-react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { LegalAcceptanceFields } from "@/components/legal/legal-acceptance-fields";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { mutationFetch } from "@/lib/api-client";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE } from "@/lib/beta-access";
import { PLANS, TRIAL_DAYS } from "@/lib/constants";
import {
  LEGAL_ACCEPTANCE_REQUIRED_CODE,
  LEGAL_ACCEPTANCE_REQUIRED_MESSAGE,
  isLegalAcceptanceComplete,
  legalAcceptanceForm,
  legalAcceptanceRequestFields,
  type LegalAcceptanceChecks,
  type LegalAcceptanceForm,
} from "@/lib/legal/documents";
import { isPlanOnSale } from "@/lib/plan-catalog";
import { planHighlights } from "@/lib/plan-features";
import { REGISTRATION_PLAN_PARAM, registrationPlanFromParam } from "@/lib/registration-plan";
import { SALON_NAME_MAX_LENGTH, SALON_NAME_MIN_LENGTH, isValidSalonName } from "@/lib/salon-name";

interface CreateSalonPromptProps {
  /**
   * Po założeniu salonu; domyślnie `router.refresh()`. Layout panelu (komponent
   * serwerowy) nie może przekazać funkcji, a odświeżenie każe mu policzyć
   * dostęp na nowo i pokazać panel zamiast tego okna.
   */
  onCreated?: () => void;
  /**
   * Pola akceptacji regulaminu i DPA; domyślnie stan z rejestru dokumentów
   * (przed publikacją `null`: bez pól). To jedyne miejsce akceptacji obu
   * dokumentów: umowę z salonem zawieramy przy zakładaniu salonu (regulamin
   * pkt 6.3, umowa powierzenia § 1 ust. 4), a trasa zapisuje tu dowód
   * akceptacji. Formularz rejestracji tylko o tym informuje.
   */
  legalForm?: LegalAcceptanceForm | null;
  /**
   * Czy wyłącznik `AI_IN_PLAN` jest otwarty (`isAIInPlanOpen()` z layoutu
   * panelu). Przy zamkniętym karta Pro mówi, że funkcje AI są obecnie
   * wyłączone — jej skrót listy to wiersze AI. Bez wartości (np. okno
   * otwarte ze strony klienckiej): zastrzeżenie widoczne. Plakietka „AI”
   * na karcie Pro tylko przy otwartym wyłączniku.
   */
  aiInPlanOpen?: boolean | undefined;
}

export function CreateSalonPrompt({
  onCreated,
  legalForm = legalAcceptanceForm(),
  aiInPlanOpen = false,
}: CreateSalonPromptProps) {
  const router = useRouter();
  // Plan wybrany przy rejestracji (adres z linku potwierdzającego e-mail,
  // src/lib/registration-plan.ts): okno nie pyta o plan drugi raz.
  const registrationPlan = registrationPlanFromParam(
    useSearchParams()?.get(REGISTRATION_PLAN_PARAM)
  );
  // Listy funkcji pochodza z src/lib/plan-features.ts — tu nie wpisujemy
  // wlasnych pozycji (pilnuje PlanFeaturesSingleSource.test.tsx).
  // Karty sa tylko dla planow, dla ktorych isPlanOnSale zwraca true.
  const plans = [
    {
      slug: PLANS.basic.slug,
      name: PLANS.basic.name,
      price: PLANS.basic.priceMonthly,
      features: planHighlights("basic", 4),
    },
    {
      slug: PLANS.pro.slug,
      name: PLANS.pro.name,
      price: PLANS.pro.priceMonthly,
      features: planHighlights("pro", 4),
    },
  ].filter((plan) => isPlanOnSale(plan.slug));

  const [selectedPlan, setSelectedPlan] = useState<string | null>(
    registrationPlan ?? (plans.length === 1 ? (plans[0]?.slug ?? null) : null)
  );
  // Karty planów tylko wtedy, gdy plan nie przyszedł z rejestracji albo
  // właściciel sam chce go zmienić („Zmień plan”).
  const [choosingPlan, setChoosingPlan] = useState(registrationPlan === null);
  const chosenPlan = plans.find((plan) => plan.slug === selectedPlan);
  const showPlanCards = choosingPlan || chosenPlan === undefined;
  // Nazwa salonu wpisana przez właściciela: tytuł wizytówki i adres /s/<slug>.
  // Granice jak w walidacji serwera (registerSubscriptionSchema).
  const [salonName, setSalonName] = useState("");
  const salonNameValid = isValidSalonName(salonName);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState("");
  const [legalChecks, setLegalChecks] = useState<LegalAcceptanceChecks>({
    terms: false,
    dpa: false,
  });
  const legalAcceptanceComplete = isLegalAcceptanceComplete(legalForm, legalChecks);

  const handleCreate = async () => {
    if (!selectedPlan || !salonNameValid || !legalAcceptanceComplete) return;
    setIsCreating(true);
    setError("");

    try {
      const res = await mutationFetch("/api/register-subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planSlug: selectedPlan,
          salonName: salonName.trim(),
          ...legalAcceptanceRequestFields(legalForm, legalChecks, "create_salon"),
        }),
      });

      const data = await res.json();
      if (data.success) {
        if (onCreated) onCreated();
        else router.refresh();
      } else if (data.code === LEGAL_ACCEPTANCE_REQUIRED_CODE) {
        setError(LEGAL_ACCEPTANCE_REQUIRED_MESSAGE);
      } else if (data.code === BETA_INVITE_ONLY_CODE) {
        // Beta na zaproszenie: e-mail konta spoza listy, komunikat z kontaktem.
        setError(BETA_INVITE_ONLY_MESSAGE);
      } else {
        setError(data.error || "Nie udało się utworzyć salonu");
      }
    } catch {
      setError("Wystąpił błąd połączenia");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="container mx-auto p-6">
      <div className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold">Dashboard</h1>
        {/* Ten widok nie ma nawigacji panelu, więc wylogowanie jest tutaj. */}
        <SignOutButton />
      </div>
      <div className="max-w-2xl mx-auto space-y-6">
        <Card>
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
              <Building2 className="h-8 w-8 text-muted-foreground" />
            </div>
            <CardTitle>Utwórz swój salon</CardTitle>
            <p className="text-muted-foreground text-sm">
              {plans.length === 1 || !showPlanCards
                ? `Rozpocznij ${TRIAL_DAYS}-dniowy okres próbny`
                : `Wybierz plan i rozpocznij ${TRIAL_DAYS}-dniowy okres próbny`}
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="create-salon-name">Nazwa salonu</Label>
              <Input
                id="create-salon-name"
                value={salonName}
                onChange={(e) => setSalonName(e.target.value)}
                required
                minLength={SALON_NAME_MIN_LENGTH}
                maxLength={SALON_NAME_MAX_LENGTH}
                autoComplete="organization"
                aria-describedby="create-salon-name-hint"
                disabled={isCreating}
              />
              <p id="create-salon-name-hint" className="text-xs text-muted-foreground">
                Nazwa pojawi się na wizytówce salonu. Z niej powstaje też adres strony salonu, który nie zmienia się po późniejszej zmianie nazwy.
              </p>
            </div>
            {!showPlanCards && chosenPlan && (
              <div
                className="flex items-start justify-between gap-4 rounded-lg border-2 border-primary bg-primary/5 p-4"
                data-testid="registration-plan-summary"
              >
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">Plan wybrany przy rejestracji</p>
                  <p className="font-semibold">
                    {chosenPlan.name} <PlanPriceHeadline price={chosenPlan.price} />
                  </p>
                  {chosenPlan.slug === "pro" && !aiInPlanOpen && (
                    <p
                      className="text-sm font-medium text-muted-foreground"
                      data-testid="plan-ai-disabled-note"
                    >
                      {AI_DISABLED_MESSAGE}
                    </p>
                  )}
                </div>
                {plans.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setChoosingPlan(true)}
                    disabled={isCreating}
                  >
                    Zmień plan
                  </Button>
                )}
              </div>
            )}
            {showPlanCards && (
              <div className={`grid grid-cols-1 gap-4${plans.length > 1 ? " sm:grid-cols-2" : ""}`}>
                {plans.map((plan) => (
                  <button
                    key={plan.slug}
                    type="button"
                    onClick={() => setSelectedPlan(plan.slug)}
                    className={`text-left p-4 rounded-lg border-2 transition-colors ${
                      selectedPlan === plan.slug
                        ? "border-primary bg-primary/5"
                        : "border-border hover:border-primary/50"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-semibold">{plan.name}</span>
                      {plan.slug === "pro" && aiInPlanOpen && (
                        <Badge variant="secondary">
                          <Crown className="h-3 w-3 mr-1" />
                          AI
                        </Badge>
                      )}
                    </div>
                    <p className="text-lg font-bold mb-3">
                      <PlanPriceHeadline price={plan.price} />
                    </p>
                    {plan.slug === "pro" && !aiInPlanOpen && (
                      <p
                        className="text-sm font-medium text-muted-foreground mb-2"
                        data-testid="plan-ai-disabled-note"
                      >
                        {AI_DISABLED_MESSAGE}
                      </p>
                    )}
                    <ul className="text-sm text-muted-foreground space-y-1">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-center gap-2">
                          <Zap className="h-3 w-3 text-primary shrink-0" />
                          {f}
                        </li>
                      ))}
                    </ul>
                  </button>
                ))}
              </div>
            )}
            {/* Przypis poza przyciskami kart: nie trafia do ich nazwy dostępnej. */}
            <PlanPriceFootnote />
            <LegalAcceptanceFields
              form={legalForm}
              checks={legalChecks}
              onChange={setLegalChecks}
              idPrefix="create-salon"
              disabled={isCreating}
            />
            {error && <p className="text-sm text-destructive text-center">{error}</p>}
            <Button
              className="w-full"
              disabled={!selectedPlan || !salonNameValid || isCreating || !legalAcceptanceComplete}
              onClick={handleCreate}
            >
              {isCreating ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Tworzenie salonu...
                </>
              ) : (
                <>
                  <Building2 className="h-4 w-4 mr-2" />
                  Utwórz salon z {TRIAL_DAYS}-dniowym trialem
                </>
              )}
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
