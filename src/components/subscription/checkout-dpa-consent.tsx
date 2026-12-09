"use client";

import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import type { CheckoutTermsConsent } from "@/lib/legal/checkout-consent";

interface CheckoutDpaConsentFieldProps {
  /** Pole z `checkoutDpaConsent()`; przy `null` komponent nic nie renderuje. */
  consent: CheckoutTermsConsent | null;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Identyfikator pola (cennik i okno zmiany planu mają własne). */
  id: string;
  disabled?: boolean;
}

/**
 * Akceptacja umowy powierzenia przy zakupie planu. Panel pokazuje to pole pod zgodą na
 * regulamin dopiero po odmowie 409 DPA_ACCEPTANCE_REQUIRED (salon bez DPA w bieżącej
 * wersji). Z zaznaczeniem żądanie wysyła wersję DPA (`acceptedDpaVersion`); bez niego
 * przycisk zakupu jest nieaktywny.
 */
export function CheckoutDpaConsentField({
  consent,
  checked,
  onCheckedChange,
  id,
  disabled = false,
}: CheckoutDpaConsentFieldProps) {
  if (consent === null) return null;
  return (
    // Cały wiersz jest etykietą (cel dotyku ≥ 44 px); odnośnik do treści umowy działa osobno.
    <label
      htmlFor={id}
      className="flex min-h-11 w-full cursor-pointer items-start gap-3 text-left text-sm leading-snug"
      data-testid="checkout-dpa-consent"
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
        {/* Nowa karta: przejście do umowy nie zamyka panelu ani okna. */}
        <Link
          href={consent.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          umowę powierzenia przetwarzania danych
        </Link>{" "}
        w wersji {consent.version}.
      </span>
    </label>
  );
}
