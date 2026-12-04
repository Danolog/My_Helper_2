"use client";

import { useEffect, useState } from "react";
import type { SmsMode } from "@/lib/salon-phone-sms";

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
  /**
   * Linki „Twoja wizyta” włączone na serwerze (flaga VISIT_LINK_ENABLED):
   * karta SMS prosi serwer o link do treści. Pole tylko przy `true`.
   */
  visitLinkEnabled?: true;
}

interface SmsModeResponse {
  success?: boolean;
  data?: {
    smsMode?: unknown;
    salonName?: unknown;
    salonSlug?: unknown;
    restrictToEmployeeId?: unknown;
    visitLinkEnabled?: unknown;
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Odpowiedź trasy → dane przycisków albo null. Fail-closed: błąd, tryb inny
 * niż jawne "phone" (także brak pola — domyślny tryb nowego salonu rozstrzyga
 * serwer, nie ta funkcja) albo brak pola zawężenia (`restrictToEmployeeId` musi być tekstem
 * albo null) → null, czyli brak przycisków.
 */
export function parseSmsModeResponse(body: unknown): SmsFromPhoneInfo | null {
  const data = (body as SmsModeResponse | null)?.data;
  if ((body as SmsModeResponse | null)?.success !== true || !data) return null;
  if (data.smsMode !== "phone") return null;
  const restrict = data.restrictToEmployeeId;
  if (restrict !== null && typeof restrict !== "string") return null;
  return {
    smsMode: "phone",
    salonName: textOrNull(data.salonName),
    salonSlug: textOrNull(data.salonSlug),
    restrictToEmployeeId: restrict,
    ...(data.visitLinkEnabled === true ? { visitLinkEnabled: true as const } : {}),
  };
}

/**
 * Czy serwer zgłasza włączone linki „Twoja wizyta” — w KAŻDYM trybie SMS
 * (także "off"): przycisk „Unieważnij linki” w szczegółach wizyty nie zależy
 * od trybu. Tylko poprawna odpowiedź z dokładnie `true`.
 */
export function parseVisitLinkEnabled(body: unknown): boolean {
  const parsed = body as SmsModeResponse | null;
  return parsed?.success === true && parsed.data?.visitLinkEnabled === true;
}

/** Wynik jednego odczytu trybu: dane przycisków SMS i flaga linków wizyty. */
interface SmsModeState {
  info: SmsFromPhoneInfo | null;
  visitLinkEnabled: boolean;
}

const SMS_MODE_URL = "/api/salon/sms-mode";

/** Jeden odczyt trybu dzielony przez wszystkie komponenty na stronie. */
interface SharedSmsModeLoad {
  promise: Promise<SmsModeState>;
  controller: AbortController;
  subscribers: number;
}

/**
 * Odczyt trwający albo zakończony, dopóki na stronie jest choć jeden
 * komponent z `useSmsMode`. Gdy ostatni się odmontuje (np. przejście do
 * ustawień), odczyt jest przerywany i zapominany — kolejna strona pobierze
 * tryb od nowa, więc zmiana trybu w ustawieniach jest widoczna od razu.
 */
let sharedLoad: SharedSmsModeLoad | null = null;

function subscribeSmsModeLoad(): SharedSmsModeLoad {
  if (!sharedLoad) {
    const controller = new AbortController();
    const promise = fetch(SMS_MODE_URL, { signal: controller.signal }).then(async (res) => {
      const body: unknown = res.ok ? await res.json() : null;
      return { info: parseSmsModeResponse(body), visitLinkEnabled: parseVisitLinkEnabled(body) };
    });
    sharedLoad = { promise, controller, subscribers: 0 };
  }
  sharedLoad.subscribers += 1;
  return sharedLoad;
}

function unsubscribeSmsModeLoad(load: SharedSmsModeLoad): void {
  load.subscribers -= 1;
  if (load.subscribers > 0) return;
  load.controller.abort();
  if (sharedLoad === load) sharedLoad = null;
}

/**
 * Tryb SMS salonu z sesji dla komponentów wizyty. Jedno pobranie na stronę:
 * karty, okno odwołania i kalendarz korzystają z tego samego odczytu.
 * Przerwane, gdy odmontuje się ostatni komponent (AbortController).
 * `info` = null, gdy tryb jest wyłączony, trwa ładowanie albo odczyt się nie
 * udał — przycisków SMS wtedy nie pokazujemy. `visitLinkEnabled` — linki
 * „Twoja wizyta” włączone na serwerze, niezależnie od trybu (false przy
 * ładowaniu i błędzie).
 */
export function useSmsMode(): { info: SmsFromPhoneInfo | null; loading: boolean; visitLinkEnabled: boolean } {
  const [info, setInfo] = useState<SmsFromPhoneInfo | null>(null);
  const [visitLinkEnabled, setVisitLinkEnabled] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = subscribeSmsModeLoad();

    load.promise.then(
      (value) => {
        if (!active) return;
        setInfo(value.info);
        setVisitLinkEnabled(value.visitLinkEnabled);
        setLoading(false);
      },
      () => {
        // Błąd sieci albo przerwanie: fail-closed, bez przycisków.
        if (!active) return;
        setInfo(null);
        setVisitLinkEnabled(false);
        setLoading(false);
      }
    );

    return () => {
      active = false;
      unsubscribeSmsModeLoad(load);
    };
  }, []);

  return { info, loading, visitLinkEnabled };
}
