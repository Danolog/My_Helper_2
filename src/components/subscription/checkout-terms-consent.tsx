"use client";

import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import {
  PILOT_DISCOUNT_CONSENT_TEXT,
  PILOT_FORFEIT_ON_PURCHASE_TEXT,
  TRIAL_FORFEIT_ON_PURCHASE_TEXT,
  checkoutTermsConsentRest,
  type CheckoutTermsConsent,
} from "@/lib/legal/checkout-consent";

interface CheckoutTermsConsentFieldProps {
  /** Pole z `checkoutTermsConsent()`; przy `null` komponent nic nie renderuje. */
  consent: CheckoutTermsConsent | null;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Identyfikator pola (cennik i okno zmiany planu mają własne). */
  id: string;
  disabled?: boolean;
  /** Salon w trwającym okresie próbnym (`trialForfeitApplies`): zdanie o utracie pozostałych dni. */
  trialActive?: boolean;
  /** Zakup z rabatem pilotażowym (serwer doda kupon): zgoda obejmuje też cenę po rabacie. */
  pilotDiscount?: boolean;
  /**
   * Pilotaż salonu jeszcze trwa: przy trwającym okresie próbnym zdanie o
   * przepadających dniach mówi o dniach pilotażu i o rabacie od tej płatności.
   */
  pilotRunning?: boolean;
}

/**
 * Zgoda na regulamin przy zakupie planu: cena, odnowienie co miesiąc i skutki
 * braku płatności. Bez zaznaczenia przycisk zakupu jest nieaktywny, a z
 * zaznaczeniem żądanie wysyła wersję regulaminu (`acceptedTermsVersion`).
 */
export function CheckoutTermsConsentField({
  consent,
  checked,
  onCheckedChange,
  id,
  disabled = false,
  trialActive = false,
  pilotDiscount = false,
  pilotRunning = false,
}: CheckoutTermsConsentFieldProps) {
  if (consent === null) return null;
  return (
    // Cały wiersz jest etykietą (cel dotyku ≥ 44 px); odnośnik do regulaminu działa osobno.
    <label
      htmlFor={id}
      className="flex min-h-11 w-full cursor-pointer items-start gap-3 text-left text-sm leading-snug"
      data-testid="checkout-terms-consent"
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        disabled={disabled}
        required
        className="mt-0.5 h-5 w-5"
      />
      <span>
        Akceptuję{" "}
        {/* Nowa karta: przejście do regulaminu nie zamyka cennika ani okna. */}
        <Link
          href={consent.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          regulamin
        </Link>
        {checkoutTermsConsentRest(consent.version)}
        {pilotDiscount && (
          <span className="mt-1 block" data-testid="checkout-pilot-discount-consent">
            {PILOT_DISCOUNT_CONSENT_TEXT}
          </span>
        )}
        {trialActive && (
          <span className="mt-1 block" data-testid="checkout-trial-forfeit">
            {pilotDiscount && pilotRunning ? PILOT_FORFEIT_ON_PURCHASE_TEXT : TRIAL_FORFEIT_ON_PURCHASE_TEXT}
          </span>
        )}
      </span>
    </label>
  );
}
