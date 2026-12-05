"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SwitchProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange"> {
  onCheckedChange?: (checked: boolean) => void;
  checked?: boolean;
}

const Switch = React.forwardRef<HTMLInputElement, SwitchProps>(
  ({ className, onCheckedChange, checked = false, disabled, id, ...props }, ref) => {
    const handleChange = () => {
      if (!disabled) {
        onCheckedChange?.(!checked);
      }
    };

    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        // `id` MUSI byc na widocznym przycisku (nie na ukrytym sr-only input):
        // <Label htmlFor> i testy E2E (np. locator('#edit-active').click())
        // celuja w id — ukryty input nigdy nie jest "visible" dla Playwrighta.
        id={id}
        className={cn(
          "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50",
          // Wyłączony: ścieżka w kolorze ramki pól (--field, ≥ 3:1 do tła — WCAG 1.4.11);
          // --input zlewał się z tłem. Kontrast pilnowany w theme-contrast.test.ts.
          checked ? "bg-primary" : "bg-field",
          className
        )}
        onClick={handleChange}
      >
        <input
          type="checkbox"
          className="sr-only"
          ref={ref}
          checked={checked}
          onChange={() => onCheckedChange?.(!checked)}
          disabled={disabled}
          {...props}
        />
        <span
          className={cn(
            "pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg ring-0 transition-transform",
            checked ? "translate-x-4" : "translate-x-0"
          )}
        />
      </button>
    );
  }
);
Switch.displayName = "Switch";

export { Switch };
