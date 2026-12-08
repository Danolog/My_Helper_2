"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, Copy, Download, Loader2, Mail, Share2 } from "lucide-react";
import { toast } from "sonner";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE, usePublicAppOrigin } from "@/lib/public-app-origin";
import type { FreeDay } from "@/lib/slot-announcements/free-slots";
import {
  renderSlotGraphicPng,
  slotGraphicContent,
  slotGraphicFileName,
  slotShareText,
} from "@/lib/slot-announcements/slot-graphic";
import { displayTime, slotDayLabel } from "@/lib/slot-announcements/slot-labels";
import { slotAnnouncementUrl, type SlotRequest } from "@/lib/slot-announcements/slot-link";

/** Wartość listy usług dla „dowolnej, która się zmieści” (Radix nie przyjmuje pustej). */
const ANY_SERVICE = "any";

/** Po ilu ms zwalniamy adres pobieranego pliku (część przeglądarek zaczyna pobieranie po kliknięciu). */
const OBJECT_URL_REVOKE_DELAY_MS = 1000;

interface ServiceOption {
  id: string;
  name: string;
  duration: number;
}

interface AnnouncementsData {
  salon: { id: string; name: string; slug: string | null };
  service: ServiceOption | null;
  services: ServiceOption[];
  days: FreeDay[];
}

interface Graphic {
  slot: SlotRequest;
  url: string;
  blob: Blob;
  previewUrl: string;
  fileName: string;
  shareText: string;
}

/** Wynik `POST /api/slot-announcements/notify`: same liczby. */
export interface SlotNotifyResult {
  candidates: number;
  sent: number;
  skippedNoConsent: number;
  skippedLimit: number;
  failed: number;
  /** Nieobsłużone, bo w trakcie wysyłki zaczęła się cisza 21:00–8:00. */
  skippedQuietHours: number;
}

/** Kto dostanie wiadomość — wyjaśnienie pod przyciskiem. */
export const SLOT_NOTIFY_HELP =
  "Wiadomość dostaną tylko osoby z listy oczekujących na tę usługę albo z salonem w ulubionych, które zgodziły się na wiadomości o wolnych terminach. Jedna osoba dostaje najwyżej 1 taką wiadomość dziennie i 2 w tygodniu.";

/** Jedno zdanie o wyniku wysyłki dla personelu. */
export function slotNotifyResultText(result: SlotNotifyResult): string {
  if (result.candidates === 0) return "Nikt nie czeka na ten termin — nie wysłano wiadomości.";
  const parts = [`Wysłano: ${result.sent}`];
  if (result.skippedNoConsent > 0) parts.push(`bez zgody: ${result.skippedNoConsent}`);
  if (result.skippedLimit > 0) parts.push(`limit wiadomości wykorzystany: ${result.skippedLimit}`);
  if (result.failed > 0) parts.push(`nie doszło: ${result.failed}`);
  if (result.skippedQuietHours > 0) parts.push(`wstrzymane o 21:00: ${result.skippedQuietHours}`);
  return `${parts.join(", ")}.`;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  // Firefox pobiera tylko z linku podpiętego do dokumentu.
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_REVOKE_DELAY_MS);
}

/** Czy przeglądarka udostępni plik systemowo (telefon: Instagram, WhatsApp…). */
function canShareFile(file: File): boolean {
  return typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
}

/**
 * Ekran „Ogłoś okienko”: wolne godziny salonu dziś, jutro i pojutrze (te same
 * reguły co rezerwacja online). Dotknięcie godziny tworzy grafikę 9:16 z nazwą
 * salonu, dniem, godziną i krótkim adresem; salon udostępnia ją systemowo
 * albo pobiera PNG. Link z grafiki otwiera rezerwację z zaznaczonym terminem
 * i źródłem „okienko”. Sama grafika niczego nie zapisuje ani nie wysyła.
 *
 * `canNotify` (flaga SLOT_NOTIFICATIONS, właściciel albo recepcja): w oknie
 * grafiki przycisk „Powiadom klientki” — e-mail o tym terminie do klientek ze
 * zgodą na wiadomości o wolnych terminach (`POST /api/slot-announcements/notify`).
 */
export function SlotAnnouncementsScreen({ canNotify = false }: { canNotify?: boolean }) {
  const origin = usePublicAppOrigin();
  const [serviceId, setServiceId] = useState<string>(ANY_SERVICE);
  const [data, setData] = useState<AnnouncementsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [graphic, setGraphic] = useState<Graphic | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [notifying, setNotifying] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const query = serviceId === ANY_SERVICE ? "" : `?serviceId=${encodeURIComponent(serviceId)}`;
        const res = await fetch(`/api/slot-announcements${query}`, { signal: controller.signal, cache: "no-store" });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          setError(json?.error ?? "Nie udało się pobrać wolnych terminów");
          return;
        }
        setData(json.data as AnnouncementsData);
      } catch {
        if (controller.signal.aborted) return;
        setError("Nie udało się pobrać wolnych terminów");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [serviceId]);

  // Podgląd grafiki to adres obiektu w pamięci — zwalniamy go przy zamknięciu i zmianie.
  useEffect(() => {
    if (!graphic) return;
    return () => URL.revokeObjectURL(graphic.previewUrl);
  }, [graphic]);

  const openGraphic = useCallback(
    async (slot: SlotRequest) => {
      if (!data || !origin) return;
      const key = `${slot.date}T${slot.time}`;
      setPreparing(key);
      try {
        const url = slotAnnouncementUrl(origin, data.salon, slot);
        const content = slotGraphicContent({
          salonName: data.salon.name,
          date: slot.date,
          time: slot.time,
          serviceName: data.service?.name ?? null,
          url,
        });
        const blob = await renderSlotGraphicPng(content);
        setGraphic({
          slot,
          url,
          blob,
          previewUrl: URL.createObjectURL(blob),
          fileName: slotGraphicFileName(slot.date, slot.time),
          shareText: slotShareText(content, url),
        });
      } catch {
        toast.error("Nie udało się przygotować grafiki. Spróbuj ponownie.");
      } finally {
        setPreparing(null);
      }
    },
    [data, origin],
  );

  const graphicFile = graphic ? new File([graphic.blob], graphic.fileName, { type: "image/png" }) : null;
  const shareSupported = graphicFile ? canShareFile(graphicFile) : false;

  const handleShare = async () => {
    if (!graphic || !graphicFile) return;
    try {
      await navigator.share({ files: [graphicFile], title: "Wolne okienko", text: graphic.shareText });
    } catch (e) {
      // Zamknięcie okna udostępniania to nie błąd.
      if (e instanceof Error && e.name === "AbortError") return;
      toast.error("Nie udało się udostępnić. Pobierz grafikę i dodaj ją ręcznie.");
    }
  };

  const handleNotify = async () => {
    if (!graphic || notifying) return;
    setNotifying(true);
    try {
      const res = await fetch("/api/slot-announcements/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(graphic.slot),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(typeof json?.error === "string" ? json.error : "Nie udało się wysłać powiadomień");
        return;
      }
      toast.success(slotNotifyResultText(json.data as SlotNotifyResult));
    } catch {
      toast.error("Nie udało się wysłać powiadomień");
    } finally {
      setNotifying(false);
    }
  };

  const handleCopy = async () => {
    if (!graphic) return;
    try {
      await navigator.clipboard.writeText(graphic.url);
      toast.success("Link skopiowany");
    } catch {
      toast.error("Nie udało się skopiować linku");
    }
  };

  const serviceSelect = (
    <div className="max-w-sm">
      <label htmlFor="slot-announcement-service" className="mb-1 block text-sm font-medium">
        Usługa
      </label>
      <Select value={serviceId} onValueChange={setServiceId}>
        <SelectTrigger id="slot-announcement-service" className="min-h-11 w-full" data-testid="slot-announcement-service">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY_SERVICE}>Dowolna, która się zmieści</SelectItem>
          {data?.services.map((s) => (
            <SelectItem key={s.id} value={s.id}>
              {s.name} ({s.duration} min)
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  const hasFreeSlots = data?.days.some((d) => d.slots.length > 0) ?? false;

  return (
    <PageShell
      title="Ogłoś okienko"
      description="Dotknij wolnej godziny — dostaniesz grafikę do relacji z linkiem do rezerwacji tego terminu."
      icon={CalendarClock}
      width="narrow"
      titleTestId="slot-announcements-title"
    >
      <div className="space-y-6">
        {serviceSelect}

        {origin === null && <p className="text-sm text-muted-foreground">{PUBLIC_LINK_UNAVAILABLE_MESSAGE}</p>}

        {data && !data.salon.slug && (
          <p className="text-sm text-muted-foreground">
            Salon nie ma jeszcze krótkiego adresu, więc grafika pokaże dłuższy link.{" "}
            <Link href="/dashboard/settings/booking-link" className="underline underline-offset-4">
              Ustaw krótki adres
            </Link>
          </p>
        )}

        {loading && <p className="text-sm text-muted-foreground">Ładowanie wolnych terminów…</p>}

        {!loading && error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {!loading && !error && data && !hasFreeSlots && (
          <EmptyState
            icon={CalendarClock}
            title="Brak wolnych terminów"
            description="Dziś, jutro i pojutrze grafik jest pełny albo nikt nie pracuje. Sprawdź grafiki pracowników."
          />
        )}

        {!loading && !error && data && hasFreeSlots && (
          <div className="space-y-5" data-testid="slot-announcement-days">
            {data.days.map((day) => (
              <section key={day.date} aria-label={slotDayLabel(day.date)}>
                <h2 className="mb-2 text-base font-semibold">{slotDayLabel(day.date)}</h2>
                {day.slots.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Brak wolnych godzin</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {day.slots.map((slot) => {
                      const key = `${day.date}T${slot.time}`;
                      return (
                        <Button
                          key={slot.time}
                          type="button"
                          variant="outline"
                          className="min-h-11 min-w-16"
                          disabled={!origin || preparing !== null}
                          aria-label={`Ogłoś okienko: ${slotDayLabel(day.date)}, ${displayTime(slot.time)}`}
                          onClick={() =>
                            openGraphic({
                              date: day.date,
                              time: slot.time,
                              serviceId: data.service?.id ?? null,
                              employeeId: slot.employeeId,
                            })
                          }
                          data-testid="slot-announcement-slot"
                        >
                          {preparing === key ? "…" : displayTime(slot.time)}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </div>

      <Dialog open={graphic !== null} onOpenChange={(open) => !open && setGraphic(null)}>
        <DialogContent className="max-h-[95vh] overflow-y-auto sm:max-w-md" data-testid="slot-announcement-dialog">
          <DialogHeader>
            <DialogTitle>Grafika okienka</DialogTitle>
            <DialogDescription>
              {graphic ? `${slotDayLabel(graphic.slot.date)}, ${displayTime(graphic.slot.time)}` : ""}
            </DialogDescription>
          </DialogHeader>
          {graphic && (
            // eslint-disable-next-line @next/next/no-img-element -- podgląd obrazu z pamięci przeglądarki (blob:)
            <img
              src={graphic.previewUrl}
              alt="Podgląd grafiki wolnego terminu"
              className="mx-auto h-auto max-h-[55vh] w-auto rounded-md border"
              data-testid="slot-announcement-preview"
            />
          )}
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            {shareSupported && (
              <Button type="button" className="min-h-11 w-full" onClick={handleShare} data-testid="slot-announcement-share">
                <Share2 className="mr-2 h-4 w-4" aria-hidden="true" />
                Udostępnij
              </Button>
            )}
            <Button
              type="button"
              variant={shareSupported ? "outline" : "default"}
              className="min-h-11 w-full"
              onClick={() => graphic && downloadBlob(graphic.blob, graphic.fileName)}
              data-testid="slot-announcement-download"
            >
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              Pobierz PNG
            </Button>
            <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={handleCopy} data-testid="slot-announcement-copy">
              <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
              Kopiuj link
            </Button>
            {canNotify && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full"
                  onClick={handleNotify}
                  disabled={notifying}
                  data-testid="slot-announcement-notify"
                >
                  {notifying ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Mail className="mr-2 h-4 w-4" aria-hidden="true" />
                  )}
                  Powiadom klientki e-mailem
                </Button>
                <p className="text-xs text-muted-foreground" data-testid="slot-announcement-notify-help">
                  {SLOT_NOTIFY_HELP}
                </p>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
