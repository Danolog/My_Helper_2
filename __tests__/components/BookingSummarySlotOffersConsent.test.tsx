/**
 * BookingSummary — pole zgody na wiadomości o wolnych terminach (rejestr zgód).
 * Pole widoczne tylko z propem `slotOffersConsent` (strona rezerwacji podaje go
 * przy włączonej fladze i bez zadatku), domyślnie niezaznaczone, z treścią
 * okienka.zgoda.v1 i nazwą salonu.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookingSummary } from "@/components/booking/booking-summary";
import type { ServiceItem } from "@/components/booking/types";

afterEach(cleanup);

const SERVICE: ServiceItem = {
  id: "svc-1",
  name: "Strzyzenie",
  basePrice: "100.00",
  baseDuration: 60,
  description: null,
  categoryId: null,
  categoryName: null,
  depositRequired: false,
  depositPercentage: 0,
  variants: [],
};

type Props = Parameters<typeof BookingSummary>[0];

function props(extra: Partial<Props> = {}): Props {
  return {
    canShow: true,
    hasVariants: false,
    stepNumber: 4,
    salon: { name: "Salon Ania" },
    selectedService: SERVICE,
    selectedVariant: null,
    assignedEmployees: [],
    selectedEmployeeId: "",
    selectedDate: "2026-11-25",
    selectedTimeSlot: "10:00",
    effectiveDuration: 60,
    isLoggedIn: false,
    isBooking: false,
    isProcessingPayment: false,
    promotion: {
      activePromoType: "none",
      bestDiscountAmount: 0,
      baseEffectivePrice: 100,
      effectivePrice: 100,
      happyHoursPromo: null,
      firstVisitPromo: null,
    },
    deposit: { depositRequired: false, depositAmount: 0, depositPercentage: 0 },
    guest: {
      guestName: "",
      guestPhone: "",
      guestEmail: "",
      onGuestNameChange: () => {},
      onGuestPhoneChange: () => {},
      onGuestEmailChange: () => {},
    },
    payment: {
      selectedPaymentMethod: "stripe",
      blikPhoneNumber: "",
      blikPhoneError: "",
      onPaymentMethodChange: () => {},
      onBlikPhoneChange: () => {},
      onBlikPhoneErrorClear: () => {},
    },
    onBackToDateTime: () => {},
    onBook: () => {},
    legalNotice: null,
    ...extra,
  };
}

const LABEL = "Chcę dostawać wiadomości o wolnych terminach w tym salonie";

describe("pole zgody na wiadomości o wolnych terminach", () => {
  it("bez propa (flaga wyłączona albo zadatek) → brak pola", () => {
    render(<BookingSummary {...props()} />);
    expect(screen.queryByTestId("slot-offers-consent")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: LABEL })).toBeNull();
  });

  it("z propem → pole niezaznaczone, treść z nazwą salonu", () => {
    render(<BookingSummary {...props({ slotOffersConsent: { checked: false, onChange: () => {} } })} />);
    const box = screen.getByRole("checkbox", { name: LABEL });
    expect(box).not.toBeChecked();
    expect(screen.getByTestId("slot-offers-consent").textContent).toContain(
      "Chcę dostawać od Salon Ania SMS-y i e-maile o wolnych terminach"
    );
  });

  it("kliknięcie → onChange(true)", () => {
    const onChange = vi.fn();
    render(<BookingSummary {...props({ slotOffersConsent: { checked: false, onChange } })} />);
    fireEvent.click(screen.getByRole("checkbox", { name: LABEL }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("zalogowany klient też widzi pole (zgoda na e-mail konta)", () => {
    render(<BookingSummary {...props({ isLoggedIn: true, slotOffersConsent: { checked: true, onChange: () => {} } })} />);
    expect(screen.getByRole("checkbox", { name: LABEL })).toBeChecked();
  });
});
