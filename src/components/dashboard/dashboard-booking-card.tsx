"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, ExternalLink, Link2 } from "lucide-react";
import { toast } from "sonner";
import { BookingLinkQr } from "@/components/dashboard/booking-link-qr";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE, usePublicAppOrigin } from "@/lib/public-app-origin";
import { OWNER_ONLINE_BOOKING_PAUSED_MESSAGE } from "@/lib/salon-read-only";
import { salonShortUrl } from "@/lib/salon-slug";

/** Kotwica kafelka — krok „Pobierz wizytówkę z kodem QR” w kafelku „Przeprowadzka”. */
export const BOOKING_CARD_ANCHOR = "wizytowka";

/** Jak długo przycisk pokazuje „Skopiowano” po kliknięciu. */
const COPIED_FEEDBACK_MS = 2000;

interface DashboardBookingCardProps {
  /** Salon z ekranu „Dziś”; null = brak salonu, kafelka nie ma. */
  salon: { slug?: string | null } | null;
  /** Panel tylko do odczytu: link działa jak wizytówka, ale salon nie przyjmuje rezerwacji. */
  readOnly?: boolean;
}

/**
 * Stały kafelek „Twoja wizytówka” na ekranie „Dziś”: link do publicznej strony
 * rezerwacji, kopiowanie, kod QR i otwarcie w nowej karcie. Adres i kod QR
 * pochodzą z tych samych funkcji co strona ustawień linku do rezerwacji;
 * domena wyłącznie z `usePublicAppOrigin()` (NEXT_PUBLIC_APP_URL).
 */
export function DashboardBookingCard({ salon, readOnly = false }: DashboardBookingCardProps) {
  // undefined na serwerze i przy hydratacji, null = brak poprawnego adresu publicznego.
  const origin = usePublicAppOrigin();
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!salon) return null;

  const slug = salon.slug ?? null;
  const url = slug && origin ? salonShortUrl(origin, slug) : null;

  const handleCopy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Skopiowano");
    } catch {
      // Brak schowka (np. stara przeglądarka albo http): zaznaczamy link, żeby dało się skopiować ręcznie.
      inputRef.current?.focus();
      inputRef.current?.select();
      toast.error("Nie udało się skopiować. Link jest zaznaczony, skopiuj go ręcznie.");
    }
  };

  return (
    <Card id={BOOKING_CARD_ANCHOR} className="mb-6 scroll-mt-4" data-testid="dashboard-booking-card">
      <CardHeader>
        <div className="flex items-center gap-3">
          <Link2 className="h-5 w-5 shrink-0 text-primary" />
          <div>
            <CardTitle className="text-lg">Twoja wizytówka</CardTitle>
            <CardDescription>Wyślij ten link klientom albo dodaj go do profilu w mediach społecznościowych.</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {slug ? (
          <>
            {readOnly ? (
              <p className="text-sm text-muted-foreground" data-testid="dashboard-booking-card-read-only">
                {OWNER_ONLINE_BOOKING_PAUSED_MESSAGE}
              </p>
            ) : null}
            {url ? (
              <>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    ref={inputRef}
                    readOnly
                    value={url}
                    aria-label="Link do wizytówki"
                    data-testid="dashboard-booking-card-url"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" onClick={handleCopy} data-testid="dashboard-booking-card-copy">
                      {copied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                      {copied ? "Skopiowano" : "Kopiuj"}
                    </Button>
                    <Button asChild type="button" variant="outline">
                      <a href={url} target="_blank" rel="noopener noreferrer" data-testid="dashboard-booking-card-open">
                        <ExternalLink className="h-4 w-4 mr-2" />
                        Otwórz
                      </a>
                    </Button>
                  </div>
                </div>
                <BookingLinkQr url={url} slug={slug} />
              </>
            ) : origin === null ? (
              <p role="status" className="text-sm text-muted-foreground" data-testid="dashboard-booking-card-no-origin">
                {PUBLIC_LINK_UNAVAILABLE_MESSAGE}
              </p>
            ) : null}
          </>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link href="/dashboard/settings/booking-link" data-testid="dashboard-booking-card-set-slug">
              Ustaw adres wizytówki
              <ArrowRight className="h-4 w-4 ml-1" />
            </Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
