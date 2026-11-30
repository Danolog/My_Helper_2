"use client";

import { useEffect, useState } from "react";

/**
 * Dane do listy pierwszych kroków na ekranie „Dziś”, z istniejących
 * endpointów panelu (każdy czyta salon z sesji przez forSalon):
 * - `GET /api/services` — liczba usług,
 * - `GET /api/work-schedules/by-salon` — wpisy grafiku aktywnych pracowników,
 * - `GET /api/appointments?startDate=…&endDate=…` — wizyty od teraz do
 *   +60 dni; pytamy tylko wtedy, gdy statystyki pulpitu nie pokazały żadnej
 *   wizyty z ostatnich 30 dni.
 *
 * Salon „pracujący” (albo taki, który zrobił już wszystkie kroki na tym
 * urządzeniu) nie wysyła żadnego z tych zapytań — karta i tak by się nie
 * pokazała, a by-salon kosztuje po stronie serwera zapytanie na pracownika.
 */
export interface SalonSetupData {
  servicesCount: number;
  scheduleEntriesCount: number;
  hasUpcomingAppointment: boolean;
}

export interface UseSalonSetupResult {
  data: SalonSetupData | null;
  loading: boolean;
  /** Lista kroków jest pomocą, nie treścią ekranu — błąd ją tylko ukrywa. */
  failed: boolean;
  /** Salon nie potrzebuje listy kroków — nic nie pobieramy. */
  skipped: boolean;
}

export interface SalonSetupOptions {
  /** Z /api/dashboard/stats; null — statystyki się ładują (albo nie przyszły). */
  hasRecentAppointments: boolean | null;
  /** Salon ma wizyty i pracowników — pierwsze kroki ma za sobą. */
  isWorkingSalon: boolean;
}

interface ListResponse {
  success?: boolean;
  count?: number;
  data?: unknown[];
}

/** Okno „przyszłych wizyt” — ogranicza odpowiedź /api/appointments. */
export const UPCOMING_WINDOW_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

const FIRST_STEPS_DONE_KEY_PREFIX = "myhelper:first-steps-done:";

const SKIPPED_RESULT: UseSalonSetupResult = { data: null, loading: false, failed: false, skipped: true };

/** Czy na tym urządzeniu salon zrobił już wszystkie pierwsze kroki. */
export function isFirstStepsDone(salonId: string): boolean {
  try {
    return window.localStorage.getItem(FIRST_STEPS_DONE_KEY_PREFIX + salonId) === "1";
  } catch {
    // Prywatny tryb / zablokowany storage: po prostu pytamy jak dotąd.
    return false;
  }
}

/** Zapamiętuje komplet kroków, żeby kolejne wejścia na pulpit nie pytały o nie. */
export function markFirstStepsDone(salonId: string): void {
  try {
    window.localStorage.setItem(FIRST_STEPS_DONE_KEY_PREFIX + salonId, "1");
  } catch {
    // Brak zapisu kosztuje tylko powtórne zapytania przy następnym wejściu.
  }
}

async function fetchJson(url: string, signal: AbortSignal): Promise<ListResponse> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return (await res.json()) as ListResponse;
}

async function fetchCount(url: string, signal: AbortSignal): Promise<number> {
  const json = await fetchJson(url, signal);
  if (typeof json.count === "number") return json.count;
  return Array.isArray(json.data) ? json.data.length : 0;
}

/** Czy od teraz do +60 dni jest wizyta, która się odbędzie (anulowane nie liczą się). */
async function hasUpcomingAppointment(signal: AbortSignal): Promise<boolean> {
  const now = Date.now();
  const startDate = encodeURIComponent(new Date(now).toISOString());
  const endDate = encodeURIComponent(new Date(now + UPCOMING_WINDOW_DAYS * DAY_MS).toISOString());
  const json = await fetchJson(`/api/appointments?startDate=${startDate}&endDate=${endDate}`, signal);
  const rows = Array.isArray(json.data) ? json.data : [];
  return rows.some((row) => (row as { status?: unknown } | null)?.status !== "cancelled");
}

/**
 * @param salonId salon z /api/salons/mine; null — jeszcze nie wiadomo.
 */
export function useSalonSetup(
  salonId: string | null,
  { hasRecentAppointments, isWorkingSalon }: SalonSetupOptions,
): UseSalonSetupResult {
  const [result, setResult] = useState<UseSalonSetupResult>({
    data: null,
    loading: true,
    failed: false,
    skipped: false,
  });
  // localStorage czytamy dopiero przy znanym salonie — na serwerze salonId
  // jest zawsze null, więc hydratacja się zgadza.
  const skip = isWorkingSalon || (salonId !== null && isFirstStepsDone(salonId));

  useEffect(() => {
    if (!salonId || hasRecentAppointments === null || skip) return;
    const controller = new AbortController();
    const { signal } = controller;
    const salonQuery = `salonId=${encodeURIComponent(salonId)}`;

    async function load() {
      try {
        const [servicesCount, scheduleEntriesCount, upcoming] = await Promise.all([
          fetchCount(`/api/services?${salonQuery}`, signal),
          fetchCount(`/api/work-schedules/by-salon?${salonQuery}`, signal),
          hasRecentAppointments ? Promise.resolve(false) : hasUpcomingAppointment(signal),
        ]);
        setResult({
          data: { servicesCount, scheduleEntriesCount, hasUpcomingAppointment: upcoming },
          loading: false,
          failed: false,
          skipped: false,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setResult({ data: null, loading: false, failed: true, skipped: false });
      }
    }

    void load();
    return () => controller.abort();
  }, [salonId, hasRecentAppointments, skip]);

  return skip ? SKIPPED_RESULT : result;
}
