"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { MapPin } from "lucide-react";
import { SOCIAL_GUIDES, type SocialGuideKey } from "@/components/dashboard/booking-link-guides";
import { downloadBookingLinkQrPng } from "@/components/dashboard/booking-link-qr";
import { useClientImportEnabled } from "@/components/dashboard/client-import-flag-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useStickyFooterScrollPadding } from "@/hooks/use-sticky-footer-scroll-padding";
import { trackOnboardingEvent } from "@/lib/onboarding/track-event";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import { READY_SCREEN_COPY } from "@/lib/onboarding/wizard-copy";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE, usePublicAppOrigin } from "@/lib/public-app-origin";
import type { SalonIndustryType } from "@/lib/salon-industry";
import { salonShortUrl } from "@/lib/salon-slug";

const ID = "wizard-ready";
const COPY = READY_SCREEN_COPY;

/** Jak długo przycisk pokazuje „Skopiowano ✓” (spec: 2 s). */
export const COPIED_FEEDBACK_MS = 2000;

/** Tytuły instrukcji IG i FB na tym ekranie (4.6); kroki z `SOCIAL_GUIDES`. */
const GUIDE_TITLES: Record<SocialGuideKey, string> = {
  instagram: COPY.instagramTitle,
  facebook: COPY.facebookTitle,
};

interface ReadySalon {
  slug: string | null;
  industryType: SalonIndustryType | null;
}

const subscribeNever = () => () => {};
const canShareNow = () => typeof navigator !== "undefined" && typeof navigator.share === "function";
const cannotShareOnServer = () => false;

/** Systemowe okno udostępniania (bez obsługi w przeglądarce przycisk jest ukryty). */
function useCanShare(): boolean {
  return useSyncExternalStore(subscribeNever, canShareNow, cannotShareOnServer);
}

const SUMMARY_CLASS =
  "flex min-h-13 cursor-pointer list-none items-center gap-3 px-4 py-3 font-medium [&::-webkit-details-marker]:hidden " +
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary focus-visible:ring-inset";

export interface WizardReadyScreenProps {
  /** Ekran 2 pominięty („Ustawię później”): ostrzeżenie 4.8 nad linkiem. */
  hoursSkipped: boolean;
  /** „Ustaw godziny” z ostrzeżenia — powrót na ekran 2. */
  onSetHours: () => void;
  /** Fokus na tytule po wejściu z innego ekranu. */
  focusHeading?: boolean;
}

/**
 * Ekran 4 kreatora 4.0 — „Gotowe” (spec 1.1, sekcja 3; aneks A 4.1–4.8,
 * G1–G4).
 *
 * Link: `salonShortUrl` z końcówki salonu (`GET /api/salons/mine`) i adresu
 * publicznego (`usePublicAppOrigin`), jak strona „Link do rezerwacji”;
 * brak adresu → `PUBLIC_LINK_UNAVAILABLE_MESSAGE`. Hierarchia (Z3): „Kopiuj
 * link” to przycisk główny, „Udostępnij” i „Pobierz kod QR” drugorzędne,
 * „Przejdź do panelu” drugorzędny w stopce (z ciasteczkiem pominięcia:
 * salon bez usług odesłałby inaczej z „Dziś” z powrotem do kreatora).
 * Kopiowanie i kod QR działają bez sieci (nie pytają serwera).
 */
export function WizardReadyScreen({ hoursSkipped, onSetHours, focusHeading = false }: WizardReadyScreenProps) {
  const origin = usePublicAppOrigin();
  const clientImportEnabled = useClientImportEnabled();
  const canShare = useCanShare();
  const footerRef = useStickyFooterScrollPadding<HTMLDivElement>();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [salon, setSalon] = useState<ReadySalon | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "error" | "ready">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (focusHeading) headingRef.current?.focus();
  }, [focusHeading]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      setLoadState("loading");
      try {
        const res = await fetch("/api/salons/mine", { signal });
        const body = (await res.json()) as { success?: boolean; salon?: Partial<ReadySalon> | null };
        if (!res.ok || !body.success || !body.salon) throw new Error(`salons/mine ${res.status}`);
        setSalon({ slug: body.salon.slug ?? null, industryType: body.salon.industryType ?? null });
        setLoadState("ready");
      } catch {
        if (!signal.aborted) setLoadState("error");
      }
    }

    void load();
    return () => controller.abort();
  }, [reloadKey]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const industry = salon?.industryType ?? null;
  const slug = salon?.slug ?? null;
  const url = slug && origin ? salonShortUrl(origin, slug) : null;

  const handleCopy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailed(false);
      setCopied(true);
      trackOnboardingEvent({ name: "link_copied" });
    } catch {
      // Brak uprawnień do schowka — link nadal widać w polu.
      setCopyFailed(true);
    }
  };

  const handleShare = async () => {
    if (!url) return;
    try {
      await navigator.share({ url });
      trackOnboardingEvent({ name: "link_shared" });
    } catch {
      // Zamknięte okno udostępniania (AbortError) albo odmowa — nic do zrobienia.
    }
  };

  return (
    <>
      <div className="flex-1 space-y-6 px-4 py-6">
        <div className="space-y-2">
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {COPY.title}
          </h1>
          {loadState === "ready" && <p className="text-muted-foreground">{COPY.subtitle(industry)}</p>}
        </div>

        {hoursSkipped && (
          <div className="space-y-3 rounded-lg border border-warning bg-warning/10 p-4" data-testid="wizard-ready-hours-skipped">
            <p className="font-medium text-foreground">{COPY.hoursSkipped(industry)}</p>
            <Button type="button" variant="outline" className="min-h-11" onClick={onSetHours}>
              {COPY.setHours}
            </Button>
          </div>
        )}

        {loadState === "loading" && (
          <div aria-busy="true" className="space-y-3">
            <p className="sr-only" role="status">
              {COPY.loading}
            </p>
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-full" />
          </div>
        )}

        {loadState === "error" && (
          <div className="space-y-3">
            <p role="alert" className="text-sm font-medium text-destructive">
              {COPY.loadError}
            </p>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setReloadKey((k) => k + 1)}>
              {COPY.retry}
            </Button>
          </div>
        )}

        {loadState === "ready" && (
          <>
            {url && slug ? (
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor={`${ID}-link`}>{COPY.linkLabel}</Label>
                  <Input
                    id={`${ID}-link`}
                    readOnly
                    value={url}
                    className="font-mono text-base"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </div>
                <Button type="button" size="lg" className="w-full" aria-live="polite" onClick={handleCopy}>
                  {copied ? COPY.copied : COPY.copy}
                </Button>
                {copyFailed && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {COPY.copyFailed}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {canShare && (
                    <Button type="button" variant="outline" className="min-h-11" onClick={handleShare}>
                      {COPY.share}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    className={canShare ? "min-h-11" : "col-span-2 min-h-11"}
                    onClick={() => {
                      trackOnboardingEvent({ name: "qr_downloaded" });
                      void downloadBookingLinkQrPng(url, slug);
                    }}
                  >
                    {COPY.downloadQr}
                  </Button>
                </div>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  {COPY.preview(industry)}
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            ) : origin === undefined && slug ? null : (
              <p role="status" className="text-sm text-muted-foreground" data-testid="wizard-ready-no-link">
                {PUBLIC_LINK_UNAVAILABLE_MESSAGE}
              </p>
            )}

            <section aria-labelledby={`${ID}-guides`} className="space-y-3">
              <h2 id={`${ID}-guides`} className="text-lg font-semibold">
                {COPY.guidesTitle(industry)}
              </h2>
              <div className="divide-y rounded-lg border">
                {SOCIAL_GUIDES.map((guide) => {
                  const Icon = guide.icon;
                  return (
                    <details key={guide.key} data-testid={`wizard-ready-guide-${guide.key}`}>
                      <summary className={SUMMARY_CLASS}>
                        <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
                        {GUIDE_TITLES[guide.key]}
                      </summary>
                      <ol className="list-decimal space-y-1 pb-4 pl-9 pr-4 text-sm">
                        {guide.steps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                    </details>
                  );
                })}
                <details open data-testid="wizard-ready-guide-google">
                  <summary className={SUMMARY_CLASS}>
                    <MapPin aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
                    {COPY.googleTitle}
                  </summary>
                  <div className="space-y-2 px-4 pb-4 text-sm">
                    <ol className="list-decimal space-y-1 pl-5">
                      {COPY.googleSteps(industry).map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                    <p className="text-muted-foreground">{COPY.googleNoProfile}</p>
                  </div>
                </details>
              </div>
            </section>

            {clientImportEnabled && (
              <Link
                href="/dashboard/clients/import"
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                {COPY.importClients(industry)}
              </Link>
            )}

            <p className="text-sm text-muted-foreground">{COPY.closing(industry)}</p>
          </>
        )}
      </div>

      <div ref={footerRef} className="sticky bottom-0 border-t bg-background px-4 pt-3 pb-[max(1.125rem,env(safe-area-inset-bottom))]">
        <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => exitWizardToPanel()}>
          {COPY.goToPanel}
        </Button>
      </div>
    </>
  );
}
