"use client";

import { useEffect, useState } from "react";
import { parseSmsMode, type SmsMode } from "@/lib/salon-phone-sms";

/**
 * Dane do przycisków SMS z telefonu salonu (GET /api/salon/sms-mode).
 * Tylko przy trybie "phone"; przy "off" hook zwraca `info: null`.
 */
export interface SmsFromPhoneInfo {
  smsMode: Extract<SmsMode, "phone">;
  /** Nazwa salonu do treści SMS. */
  salonName: string | null;
  /** Slug strony salonu `/s/<slug>` do linku w treści. */
  salonSlug: string | null;
  /**
   * null: wołający widzi przyciski przy każdej wizycie (właściciel, recepcja);
   * inaczej tylko przy wizytach tego pracownika (pusty tekst = przy żadnej).
   */
  restrictToEmployeeId: string | null;
}

interface SmsModeResponse {
  success?: boolean;
  data?: {
    smsMode?: unknown;
    salonName?: unknown;
    salonSlug?: unknown;
    restrictToEmployeeId?: unknown;
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Odpowiedź trasy → dane przycisków albo null. Fail-closed: błąd, nieznany
 * tryb albo brak pola zawężenia (`restrictToEmployeeId` musi być tekstem
 * albo null) → null, czyli brak przycisków.
 */
export function parseSmsModeResponse(body: unknown): SmsFromPhoneInfo | null {
  const data = (body as SmsModeResponse | null)?.data;
  if ((body as SmsModeResponse | null)?.success !== true || !data) return null;
  if (parseSmsMode(data.smsMode) !== "phone") return null;
  const restrict = data.restrictToEmployeeId;
  if (restrict !== null && typeof restrict !== "string") return null;
  return {
    smsMode: "phone",
    salonName: textOrNull(data.salonName),
    salonSlug: textOrNull(data.salonSlug),
    restrictToEmployeeId: restrict,
  };
}

/**
 * Tryb SMS salonu z sesji dla komponentów wizyty. Jedno pobranie na
 * zamontowanie; przerwane przy odmontowaniu (AbortController).
 * `info` = null, gdy tryb jest wyłączony, trwa ładowanie albo odczyt się nie
 * udał — przycisków SMS wtedy nie pokazujemy.
 */
export function useSmsMode(): { info: SmsFromPhoneInfo | null; loading: boolean } {
  const [info, setInfo] = useState<SmsFromPhoneInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const res = await fetch("/api/salon/sms-mode", { signal: controller.signal });
        const body: unknown = res.ok ? await res.json() : null;
        setInfo(parseSmsModeResponse(body));
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setInfo(null);
      }
      setLoading(false);
    }

    void load();
    return () => controller.abort();
  }, []);

  return { info, loading };
}
