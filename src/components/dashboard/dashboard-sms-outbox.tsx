"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { SendSmsFromPhone, SMS_FROM_PHONE_TEXTS } from "@/components/appointments/send-sms-from-phone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useSmsMode, type SmsFromPhoneInfo } from "@/hooks/use-sms-mode";
import { useTabSync } from "@/hooks/use-tab-sync";
import { mutationFetch } from "@/lib/api-client";
import { buildPhoneReminderSms } from "@/lib/salon-phone-sms";
import { formatSalonDate, formatSalonTime, minutesOfDayInSalonZone, salonDayStart } from "@/lib/salon-clock";

/**
 * Karta pulpitu „SMS do wysłania”: przypomnienia o jutrzejszych wizytach,
 * które salon wysyła ze swojego telefonu (GET /api/sms-outbox). W wierszu imię,
 * godzina, „Otwórz SMS” i „Kopiuj treść” (`SendSmsFromPhone`) oraz „Wysłane”
 * — po nim wizyta znika z listy (POST …/reminder-sms-handled).
 *
 * Widoczna tylko w trybie SMS "phone" (`useSmsMode`); przy "off", w trakcie
 * ładowania trybu albo po błędzie jego odczytu karta nic nie renderuje i nie
 * pyta o listę. Teksty nie mogą mówić, że wiadomość wysyła MyHelper.
 */

export const SMS_OUTBOX_TEXTS = {
  title: "SMS do wysłania",
  description: "Przypomnienia o jutrzejszych wizytach. Wiadomości wyślesz ze swojego telefonu.",
  empty: "Na jutro nie ma przypomnień do wysłania.",
  loadError: "Nie udało się pobrać listy SMS do wysłania",
  markSent: "Wysłane",
  marked: "Oznaczono jako wysłane",
  alreadyHandled: "Ta wizyta jest już obsłużona albo odwołana",
  markFailed: "Nie udało się oznaczyć przypomnienia. Spróbuj ponownie.",
  // 21:00–24:00: lista pokazuje jutro, a o północy przełączy się na kolejny
  // dzień — „wróć po 8:00” zgubiłoby nieobsłużone wizyty z tej listy.
  quietHoursEvening:
    "Jest po 21:00. O północy lista przełączy się na kolejny dzień. Jeśli nie chcesz pisać tak późno, wyślij przypomnienie jutro po 8:00 ze szczegółów wizyty (przycisk „Przypomnienie”).",
  // 0:00–8:00: lista pokazuje już dzień, którego dotyczy poranna wysyłka.
  quietHoursNight: "Jest późno: SMS-y najlepiej wysłać po 8:00.",
  clientFallback: "Klient",
} as const;

/** Cisza nocna (21:00–8:00 czasu salonu): podpowiedź, nie blokada — wysyła człowiek. */
const QUIET_FROM_MINUTES = 21 * 60;
const QUIET_UNTIL_MINUTES = 8 * 60;

/** Wiersz listy z GET /api/sms-outbox. */
export interface SmsOutboxRow {
  id: string;
  startTime: string;
  clientName: string | null;
  phone: string;
}

interface OutboxData {
  day: string;
  appointments: SmsOutboxRow[];
}

type LoadResult = { ok: true; data: OutboxData } | { ok: false };

function isRow(value: unknown): value is SmsOutboxRow {
  const v = value as Partial<SmsOutboxRow> | null;
  return (
    typeof v?.id === "string" &&
    typeof v.startTime === "string" &&
    typeof v.phone === "string" &&
    (v.clientName === null || typeof v.clientName === "string")
  );
}

/** Odpowiedź trasy → dane albo null (zły kształt traktujemy jak błąd). */
export function parseSmsOutboxResponse(body: unknown): OutboxData | null {
  const b = body as { success?: unknown; data?: { day?: unknown; appointments?: unknown } } | null;
  if (b?.success !== true || !b.data) return null;
  const { day, appointments } = b.data;
  if (typeof day !== "string" || !Array.isArray(appointments) || !appointments.every(isRow)) return null;
  return { day, appointments };
}

/** null = zapytanie przerwane (odmontowanie albo nowsze pobranie). */
async function fetchOutbox(signal: AbortSignal): Promise<LoadResult | null> {
  try {
    const res = await fetch("/api/sms-outbox", { signal });
    const body: unknown = await res.json().catch(() => null);
    if (signal.aborted) return null;
    const data = res.ok ? parseSmsOutboxResponse(body) : null;
    return data ? { ok: true, data } : { ok: false };
  } catch {
    if (signal.aborted) return null;
    return { ok: false };
  }
}

/** Czy teraz (zegar salonu) jest cisza nocna. */
export function isQuietHours(now: Date): boolean {
  const minutes = minutesOfDayInSalonZone(now);
  return minutes >= QUIET_FROM_MINUTES || minutes < QUIET_UNTIL_MINUTES;
}

/**
 * Podpowiedź ciszy nocnej dla chwili `now` (zegar salonu) albo null w dzień.
 * Wieczór (21–24) i noc (0–8) mają różne teksty: wieczorem lista dotyczy dnia,
 * który o północy z niej zniknie.
 */
export function quietHoursHint(now: Date): string | null {
  if (!isQuietHours(now)) return null;
  return minutesOfDayInSalonZone(now) >= QUIET_FROM_MINUTES
    ? SMS_OUTBOX_TEXTS.quietHoursEvening
    : SMS_OUTBOX_TEXTS.quietHoursNight;
}

/** „czwartek, 3 grudnia” z klucza dnia (północ salonu). */
function formatDay(day: string): string {
  try {
    return formatSalonDate(salonDayStart(day), { weekday: "long", day: "numeric", month: "long" });
  } catch {
    return "";
  }
}

export function DashboardSmsOutbox() {
  const { info } = useSmsMode();
  if (!info) return null;
  return <SmsOutboxCard info={info} />;
}

function SmsOutboxCard({ info }: { info: SmsFromPhoneInfo }) {
  const [data, setData] = useState<OutboxData | null>(null);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  // Chwila otwarcia karty — podpowiedź o ciszy nocnej stabilna między renderami.
  const [openedAt] = useState(() => new Date());
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    // Nowe pobranie przerywa poprzednie, żeby starsza odpowiedź nie nadpisała nowszej.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return fetchOutbox(controller.signal).then((result) => {
      if (result === null || controller.signal.aborted) return;
      if (result.ok) {
        setError(false);
        setData(result.data);
      } else {
        setError(true);
      }
    });
  }, []);

  useEffect(() => {
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  // Odwołanie albo przeniesienie wizyty w innej karcie przeglądarki odświeża listę.
  useTabSync("appointments", load);

  const removeRow = (id: string) =>
    setData((prev) => (prev ? { ...prev, appointments: prev.appointments.filter((a) => a.id !== id) } : prev));

  const markSent = async (id: string) => {
    setPending((prev) => new Set(prev).add(id));
    try {
      const res = await mutationFetch(`/api/appointments/${encodeURIComponent(id)}/reminder-sms-handled`, {
        method: "POST",
      });
      if (res.ok) {
        removeRow(id);
        toast.success(SMS_OUTBOX_TEXTS.marked);
      } else if (res.status === 409 || res.status === 404) {
        // Obsłużona gdzie indziej, odwołana albo już niedostępna — i tak nie należy do listy.
        removeRow(id);
        toast.info(SMS_OUTBOX_TEXTS.alreadyHandled);
      } else {
        toast.error(SMS_OUTBOX_TEXTS.markFailed);
      }
    } catch {
      toast.error(SMS_OUTBOX_TEXTS.markFailed);
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const rows = data?.appointments ?? [];
  const dayLabel = data ? formatDay(data.day) : "";
  const quietHint = quietHoursHint(openedAt);

  return (
    <Card className="mb-6" data-testid="sms-outbox">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <MessageSquare className="h-5 w-5 text-primary" aria-hidden="true" />
          {SMS_OUTBOX_TEXTS.title}
          {data && !error && (
            <Badge variant="secondary" className="text-xs" data-testid="sms-outbox-count">
              {rows.length}
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          {SMS_OUTBOX_TEXTS.description}
          {dayLabel && <span className="block mt-1">Jutro: {dayLabel}</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <p className="text-sm text-destructive" data-testid="sms-outbox-error">
            {SMS_OUTBOX_TEXTS.loadError}
          </p>
        ) : !data ? null : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="sms-outbox-empty">
            {SMS_OUTBOX_TEXTS.empty}
          </p>
        ) : (
          <>
            {quietHint && (
              <p className="text-sm text-muted-foreground" data-testid="sms-outbox-quiet-hours">
                {quietHint}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{SMS_FROM_PHONE_TEXTS.senderNotice}</p>
            <ul className="space-y-3">
              {rows.map((row) => {
                const startTime = new Date(row.startTime);
                const body = buildPhoneReminderSms({
                  clientName: row.clientName,
                  salonName: info.salonName,
                  salonSlug: info.salonSlug,
                  startTime,
                });
                return (
                  <li
                    key={row.id}
                    className="rounded-lg border bg-card p-3 space-y-2"
                    data-testid="sms-outbox-row"
                    data-appointment-id={row.id}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-sm mr-2">{formatSalonTime(startTime)}</span>
                        <span className="text-sm truncate">{row.clientName || SMS_OUTBOX_TEXTS.clientFallback}</span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending.has(row.id)}
                        onClick={() => void markSent(row.id)}
                        data-testid="sms-outbox-mark-sent"
                      >
                        <Check aria-hidden="true" />
                        {SMS_OUTBOX_TEXTS.markSent}
                      </Button>
                    </div>
                    <SendSmsFromPhone phone={row.phone} body={body} hideSenderNotice />
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
