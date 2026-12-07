"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { BuyVoucherLink } from "@/components/vouchers/buy-voucher-link";
import { useBookingSource } from "@/hooks/use-booking-source";
import { withBookingSource } from "@/lib/booking-source";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";
import { HEADING_FONT_CLASS } from "../_lib/salon-profile";
import type { SalonDetail } from "../_types";

interface SalonVisitPanelProps {
  salon: SalonDetail;
}

/** Kroki rezerwacji pokazywane klientce przed przejściem do formularza. */
export const VISIT_STEPS = [
  { title: "Wybierz usługę", hint: "z cennika salonu" },
  { title: "Wybierz termin", hint: "osobę i wolną godzinę" },
  { title: "Potwierdź", hint: "dostaniesz potwierdzenie wizyty" },
] as const;

/**
 * Panel „Twoja wizyta” (makiety 3.1: układ A z panelem kroków z B).
 * Komputer: przyklejony obok cennika. Telefon: kroki w treści strony, a przycisk
 * rezerwacji przyklejony do dołu ekranu. Przycisk jest jeden (zmienia tylko
 * położenie), więc czytnik ekranu i testy E2E widzą jeden link „Zarezerwuj wizytę”.
 */
export function SalonVisitPanel({ salon }: SalonVisitPanelProps) {
  // Salon w trybie tylko do odczytu (D2): rezerwacje online wstrzymane.
  const bookingClosed = salon.onlineBookingOpen === false;
  // Źródło z linku, którym klientka weszła na wizytówkę, jedzie dalej w adresie
  // formularza rezerwacji (bez zapisu w przeglądarce).
  const bookingSource = useBookingSource();
  const phoneHref = salon.phone ? `tel:${salon.phone.replace(/[^\d+]/g, "")}` : null;
  const contact = [
    salon.address ? { label: "Adres", value: salon.address, href: null } : null,
    // Przy wstrzymanych rezerwacjach telefon stoi przy komunikacie, więc nie powtarzamy go w kontakcie.
    salon.phone && !bookingClosed ? { label: "Telefon", value: salon.phone, href: phoneHref } : null,
    salon.email ? { label: "E-mail", value: salon.email, href: `mailto:${salon.email}` } : null,
  ].filter((item) => item !== null);

  return (
    <aside
      aria-labelledby="salon-twoja-wizyta"
      className="rounded-[20px] border bg-card p-5 md:sticky md:top-6 md:p-6"
      data-testid="salon-visit-panel"
    >
      <h2 id="salon-twoja-wizyta" className={`${HEADING_FONT_CLASS} text-2xl`}>
        Twoja wizyta
      </h2>

      {/* Kroki rezerwacji tylko, gdy salon przyjmuje rezerwacje online. */}
      {!bookingClosed && (
        <ol className="mt-4 space-y-3" data-testid="salon-visit-steps">
          {VISIT_STEPS.map((step, index) => (
            <li key={step.title} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-sm font-bold text-secondary-foreground tabular-nums"
              >
                {index + 1}
              </span>
              <span>
                <span className="block font-semibold">{step.title}</span>
                <span className="block text-sm text-muted-foreground">{step.hint}</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      {/* Salon w trybie tylko do odczytu (D2): komunikat zamiast kroków i przycisku,
          z telefonem salonu, jeśli go podał; reszta kontaktu zostaje niżej. */}
      {bookingClosed ? (
        <div
          role="status"
          className="mt-4 rounded-lg border bg-muted px-4 py-3 text-sm"
          data-testid="salon-booking-unavailable"
        >
          <p>{ONLINE_BOOKING_UNAVAILABLE_MESSAGE}</p>
          {salon.phone && phoneHref && (
            <p className="mt-2" data-testid="salon-booking-unavailable-phone">
              Telefon:{" "}
              <a href={phoneHref} className="font-semibold underline-offset-4 hover:underline">
                {salon.phone}
              </a>
            </p>
          )}
        </div>
      ) : (
        <div data-sticky-cta className="fixed inset-x-0 bottom-0 z-40 border-t bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:static md:z-auto md:mt-5 md:border-0 md:bg-transparent md:p-0">
          <Button asChild size="lg" className="w-full text-base">
            <Link href={withBookingSource(`/salons/${salon.id}/book`, bookingSource)} data-testid="salon-book-cta">
              Zarezerwuj wizytę
            </Link>
          </Button>
        </div>
      )}

      {!bookingClosed && <BuyVoucherLink salonId={salon.id} />}

      {contact.length > 0 && (
        <dl className="mt-5 text-sm" data-testid="salon-contact">
          {contact.map((item) => (
            <div key={item.label} className="flex justify-between gap-4 border-t py-2">
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className="text-right">
                {item.href ? (
                  <a href={item.href} className="underline-offset-4 hover:underline">
                    {item.value}
                  </a>
                ) : (
                  item.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </aside>
  );
}
