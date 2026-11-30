"use client";

import { useEffect, useState } from "react";

/**
 * Dane do listy pierwszych kroków na ekranie „Dziś”, z istniejących
 * endpointów panelu (każdy czyta salon z sesji przez forSalon):
 * - `GET /api/services` — liczba usług,
 * - `GET /api/work-schedules/by-salon` — wpisy grafiku aktywnych pracowników,
 * - `GET /api/appointments?startDate=…` — wizyty od teraz; pytamy tylko wtedy,
 *   gdy statystyki pulpitu nie pokazały żadnej wizyty z ostatnich 30 dni.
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
}

interface ListResponse {
  success?: boolean;
  count?: number;
  data?: unknown[];
}

async function fetchCount(url: string, signal: AbortSignal): Promise<number> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  const json = (await res.json()) as ListResponse;
  if (typeof json.count === "number") return json.count;
  return Array.isArray(json.data) ? json.data.length : 0;
}

/**
 * @param salonId salon z /api/salons/mine; null — jeszcze nie wiadomo.
 * @param hasRecentAppointments z /api/dashboard/stats; null — statystyki się ładują
 *        (albo nie przyszły), więc nie pytamy jeszcze o nic.
 */
export function useSalonSetup(salonId: string | null, hasRecentAppointments: boolean | null): UseSalonSetupResult {
  const [result, setResult] = useState<UseSalonSetupResult>({ data: null, loading: true, failed: false });

  useEffect(() => {
    if (!salonId || hasRecentAppointments === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const salonQuery = `salonId=${encodeURIComponent(salonId)}`;

    async function load() {
      try {
        const [servicesCount, scheduleEntriesCount, upcomingCount] = await Promise.all([
          fetchCount(`/api/services?${salonQuery}`, signal),
          fetchCount(`/api/work-schedules/by-salon?${salonQuery}`, signal),
          hasRecentAppointments
            ? Promise.resolve(0)
            : fetchCount(`/api/appointments?startDate=${encodeURIComponent(new Date().toISOString())}`, signal),
        ]);
        setResult({
          data: { servicesCount, scheduleEntriesCount, hasUpcomingAppointment: upcomingCount > 0 },
          loading: false,
          failed: false,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setResult({ data: null, loading: false, failed: true });
      }
    }

    void load();
    return () => controller.abort();
  }, [salonId, hasRecentAppointments]);

  return result;
}
