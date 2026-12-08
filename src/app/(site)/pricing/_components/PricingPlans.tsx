"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Crown,
  Zap,
  Calendar,
  Users,
  BarChart3,
  ArrowRight,
  Sparkles,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { TRIAL_DAYS } from "@/lib/constants";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import { TERMS_VERSION_MISMATCH_CODE, checkoutTermsConsent } from "@/lib/legal/checkout-consent";
import { PLANS_ON_SALE, SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { PLAN_AI_FEATURE_ROWS, PRO_INCLUDES_BASIC, featuresFor } from "@/lib/plan-features";
import { currentRegistrationParams, withRegistrationParams } from "@/lib/registration-params";
import { PLAN_AFTER_TRIAL_TEXT, trialOfferText } from "@/lib/trial-offer";

/** Adres, pod który zalogowany salon pisze w sprawie dalszego dostępu, gdy zakup jest zamknięty. */
const CONTACT_EMAIL = "kontakt@nordsignal.cc";

const LOAD_ERROR = "Nie udało się załadować planów cenowych. Spróbuj ponownie później.";

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów). */
const TERMS_CONSENT = checkoutTermsConsent();

type Plan = {
  id: string;
  name: string;
  slug: string;
  priceMonthly: string;
  features: string[];
  isActive: boolean;
};

interface PricingPlansProps {
  /**
   * Czy wyłącznik `AI_IN_PLAN` jest otwarty (`isAIInPlanOpen()` z serwera,
   * odczyt przy każdym żądaniu). Przy zamkniętym każda karta, której lista ma
   * wiersz z `PLAN_AI_FEATURE_ROWS`, mówi, że funkcje AI są obecnie
   * wyłączone. Bez wartości: zastrzeżenie widoczne (fail-closed).
   */
  aiInPlanOpen?: boolean | undefined;
}

/**
 * Karty cennika `/pricing`: po jednej na plan z `PLANS_ON_SALE`, w jego
 * kolejności. Z `GET /api/subscription-plans` bierzemy tylko nazwę i cenę;
 * pełne listy funkcji (z wierszami AI) pochodzą z `featuresFor()`
 * (src/lib/plan-features.ts), cokolwiek zwróci API.
 */
export function PricingPlans({ aiInPlanOpen = false }: PricingPlansProps) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null);
  // Zgoda na regulamin przy zakupie (zalogowany, zakup otwarty): bez niej przycisk
  // zakupu jest nieaktywny, a żądanie wysyła wersję regulaminu z pola zgody.
  const [termsAccepted, setTermsAccepted] = useState(false);
  const termsConsent = TERMS_CONSENT;

  const { data: session } = useSession();
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    async function fetchPlans() {
      try {
        const res = await fetch("/api/subscription-plans");
        if (!res.ok) throw new Error("Failed to fetch plans");
        const data = await res.json();
        if (data.success) {
          if (!cancelled) setPlans(data.data);
        } else {
          throw new Error(data.error || "Unknown error");
        }
      } catch {
        if (!cancelled) setError(LOAD_ERROR);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchPlans();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Initiates the checkout flow for the given plan.
   * Redirects unauthenticated users to registration (bez planu w adresie:
   * okres próbny zakłada serwer na `SOLD_PLAN_SLUG`), then
   * calls the checkout API and navigates to the Stripe session
   * URL (or the dev-mode fallback redirect).
   */
  const handleCheckout = useCallback(
    async (planSlug: string) => {
      if (!session?.user) {
        // Niezalogowany: rejestracja, a w niej okres próbny na planie SOLD_PLAN_SLUG.
        // Parametry źródła z adresu cennika jadą dalej (spec kreatora 1.1, 7.1).
        router.push(withRegistrationParams("/register", currentRegistrationParams()));
        return;
      }

      if (!termsConsent || !termsAccepted) return;

      setCheckoutLoading(planSlug);

      try {
        const res = await mutationFetch("/api/subscriptions/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ planSlug, acceptedTermsVersion: termsConsent.version }),
        });

        const data = await res.json();

        if (!res.ok || !data.success) {
          // Odmowa z trasy (m.in. 409 o wersji regulaminu i o umowie powierzenia) pokazana salonowi.
          toast.error(data.error || "Nie udało się rozpocząć płatności");
          // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
          if (data.code === TERMS_VERSION_MISMATCH_CODE) setTermsAccepted(false);
          return;
        }

        // Navigate to the checkout URL (Stripe or dev fallback)
        if (data.url) {
          window.location.href = data.url;
        }
      } catch {
        toast.error("Wystąpił błąd podczas łączenia z systemem płatności");
      } finally {
        setCheckoutLoading(null);
      }
    },
    [session, router, termsConsent, termsAccepted],
  );

  // Karty tylko wtedy, gdy API zwróciło każdy plan w sprzedaży: nie pokazujemy
  // oferty niepełnej (bez jednego z planów) jako całego cennika. Skutek: plan
  // z PLANS_ON_SALE nieaktywny w bazie (subscription_plans.is_active = false,
  // `ensurePlansExist()` zwraca tylko aktywne) zdejmuje karty z /pricing i ze
  // strony głównej (DlaSalonowPricing, ta sama reguła) — zamiast nich komunikat
  // błędu. Strona /admin/plany tego nie robi: zmienia plan salonu, nie katalog.
  const cards = PLANS_ON_SALE.map((slug) => plans.find((p) => p.slug === slug));
  const allPlansLoaded = cards.every((plan): plan is Plan => plan !== undefined);
  const purchaseOpen = isPlanPurchaseOpen();
  const isLoggedIn = Boolean(session?.user);
  // Niezalogowany widzi przycisk rejestracji tylko na karcie planu okresu
  // próbnego (SOLD_PLAN_SLUG); pozostałe karty mówią, że plan wybiera się po
  // okresie próbnym. Zalogowany widzi przycisk zakupu tylko przy otwartym zakupie.
  const showCheckoutButton = !isLoggedIn || purchaseOpen;
  // Zakup (zalogowany): przycisk aktywny dopiero po zaznaczeniu zgody na regulamin.
  const showTermsConsent = isLoggedIn && purchaseOpen;
  const purchaseBlockedByConsent = showTermsConsent && (termsConsent === null || !termsAccepted);

  if (loading) {
    return (
      <div className="container mx-auto px-4 py-16">
        <div className="max-w-5xl mx-auto text-center">
          <div className="animate-pulse space-y-8">
            <div className="h-10 bg-muted rounded w-64 mx-auto" />
            <div className="h-6 bg-muted rounded w-96 mx-auto" />
            <div className="grid gap-6 md:grid-cols-2 max-w-3xl mx-auto mt-12">
              <div className="h-96 bg-muted rounded-xl" />
              <div className="h-96 bg-muted rounded-xl" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !allPlansLoaded) {
    return (
      <div className="container mx-auto px-4 py-16">
        <div className="max-w-md mx-auto text-center space-y-4">
          <p className="text-destructive font-medium">{error ?? LOAD_ERROR}</p>
          <Button onClick={() => window.location.reload()}>Spróbuj ponownie</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="max-w-5xl mx-auto">
        {/* Header */}
        <div className="text-center space-y-4 mb-12">
          <Badge variant="secondary" className="text-sm px-4 py-1">
            <Sparkles className="h-3.5 w-3.5 mr-1.5" />
            Cennik
          </Badge>
          <h1 className="text-4xl md:text-5xl font-bold tracking-tight">
            Dwa plany. Wszystko z listy na karcie w cenie planu, bez ukrytych kosztów.
          </h1>
        </div>

        {showTermsConsent && (
          <div className="max-w-3xl mx-auto mb-6">
            <CheckoutTermsConsentField
              id="pricing-accept-terms"
              consent={termsConsent}
              checked={termsAccepted}
              onCheckedChange={setTermsAccepted}
              disabled={checkoutLoading !== null}
            />
          </div>
        )}

        {/* Plan Cards */}
        <div className="grid gap-6 md:grid-cols-2 max-w-3xl mx-auto">
          {cards.map((plan) => {
            // Pełna lista z wierszami AI.
            const features = featuresFor(plan.slug, null);
            // Plan rozszerzający Basic: jego dodatki to funkcje AI.
            const extendsBasic = features.includes(PRO_INCLUDES_BASIC);
            const PlanIcon = extendsBasic ? Crown : Zap;
            // Karta z wierszem AI: przy zamkniętym AI_IN_PLAN ma zastrzeżenie.
            const hasAIRows = features.some((row) => PLAN_AI_FEATURE_ROWS.includes(row));
            const isTrialPlan = plan.slug === SOLD_PLAN_SLUG;
            return (
              <Card
                key={plan.slug}
                className="relative flex flex-col border-2 hover:shadow-lg transition-shadow"
                data-testid={`plan-card-${plan.slug}`}
              >
                <CardHeader className="pb-4">
                  <div className="flex items-center gap-2 mb-2">
                    <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-blue-100 dark:bg-blue-950">
                      <PlanIcon className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                    </div>
                    <CardTitle className="text-2xl">{plan.name}</CardTitle>
                  </div>
                  {hasAIRows && !aiInPlanOpen && (
                    <p
                      className="text-sm font-medium text-muted-foreground"
                      data-testid="plan-extras-disabled-note"
                    >
                      {AI_DISABLED_MESSAGE}
                    </p>
                  )}
                </CardHeader>
                <CardContent className="flex-1 flex flex-col">
                  <div className="mb-6">
                    <PlanPriceHeadline price={plan.priceMonthly} className="text-3xl font-bold" />
                  </div>

                  <div className="space-y-3 flex-1">
                    {features.map((feature) => (
                      <div key={feature} className="flex items-start gap-2.5">
                        <Check className="h-5 w-5 text-green-600 shrink-0 mt-0.5" />
                        <span className="text-sm" data-testid="plan-feature">{feature}</span>
                      </div>
                    ))}
                  </div>

                  {!isLoggedIn && !isTrialPlan && (
                    <p
                      className="mt-8 text-center text-sm text-muted-foreground"
                      data-testid="plan-after-trial-note"
                    >
                      {PLAN_AFTER_TRIAL_TEXT}
                    </p>
                  )}
                  {showCheckoutButton && (isLoggedIn || isTrialPlan) && (
                    <Button
                      className="w-full mt-8"
                      size="lg"
                      disabled={checkoutLoading !== null || purchaseBlockedByConsent}
                      onClick={() => handleCheckout(plan.slug)}
                    >
                      {checkoutLoading === plan.slug ? (
                        <>
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          Przetwarzanie...
                        </>
                      ) : (
                        <>
                          {isLoggedIn ? "Wykup subskrypcję" : "Zacznij za darmo"}
                          <ArrowRight className="h-4 w-4 ml-2" />
                        </>
                      )}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        {/* Jeden przypis pod kartami: wszystkie ceny są brutto. */}
        <div className="max-w-3xl mx-auto mt-6 mb-16 space-y-2 text-center">
          <PlanPriceFootnote />
          <p className="text-sm text-muted-foreground" data-testid="plan-billing-note">
            {purchaseOpen ? "Płatność kartą co miesiąc." : PURCHASE_CLOSED_NO_CHARGE_TEXT}
          </p>
          {!showCheckoutButton && (
            <p className="text-sm text-muted-foreground" data-testid="plan-purchase-closed">
              W sprawie dalszego dostępu napisz na{" "}
              <a href={`mailto:${CONTACT_EMAIL}`} className="underline">
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          )}
          {!isLoggedIn && (
            <p className="text-xs text-muted-foreground" data-testid="trial-offer-note">
              {trialOfferText()}
            </p>
          )}
        </div>

        {/* Feature Highlights */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-16">
          <div className="flex flex-col items-center text-center p-4 rounded-lg border bg-card">
            <Calendar className="h-8 w-8 text-primary mb-2" />
            <span className="text-sm font-medium">Kalendarz</span>
            <span className="text-xs text-muted-foreground">i grafiki</span>
          </div>
          <div className="flex flex-col items-center text-center p-4 rounded-lg border bg-card">
            <Users className="h-8 w-8 text-primary mb-2" />
            <span className="text-sm font-medium">Rezerwacje</span>
            <span className="text-xs text-muted-foreground">online</span>
          </div>
          <div className="flex flex-col items-center text-center p-4 rounded-lg border bg-card">
            <BarChart3 className="h-8 w-8 text-primary mb-2" />
            <span className="text-sm font-medium">Raporty</span>
            <span className="text-xs text-muted-foreground">i statystyki</span>
          </div>
        </div>

        {/* CTA Section */}
        <div className="text-center space-y-6 py-12 border-t">
          <h2 className="text-2xl font-bold">
            Gotowy, żeby zacząć?
          </h2>
          <p className="text-muted-foreground max-w-lg mx-auto">
            Sprawdź MyHelper w swoim salonie: {trialOfferText()}
          </p>
          {showCheckoutButton && (
            <div className="flex items-center justify-center gap-4">
              <Button
                size="lg"
                disabled={checkoutLoading !== null || purchaseBlockedByConsent}
                onClick={() => handleCheckout(SOLD_PLAN_SLUG)}
              >
                {checkoutLoading === SOLD_PLAN_SLUG ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : null}
                {isLoggedIn ? "Wykup subskrypcję" : `Zacznij ${TRIAL_DAYS} dni za darmo`}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
