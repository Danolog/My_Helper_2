"use client";

import { createContext, useContext } from "react";
import { isPilotRunning } from "@/lib/subscription-predicates";

/**
 * Rabat pilotażowy przy zakupie planu (`pilotDiscount` z
 * `/api/subscriptions/current`, liczony tą samą funkcją co kupon w trasie
 * zakupu): koniec pilotażu i koniec okna rabatu (ISO). `null` — salon nie ma
 * prawa do rabatu i panel pokazuje zwykłe ceny.
 */
export type PilotDiscountOffer = { pilotEndsAt: string; until: string };

const PilotDiscountContext = createContext<PilotDiscountOffer | null>(null);

/**
 * Rabat pilotażowy dla wszystkich miejsc zakupu i karty planu na stronie
 * subskrypcji bez przekazywania go przez każdą kartę po drodze (jak limit osób
 * planu Basic).
 */
export function PilotDiscountProvider({
  value,
  children,
}: {
  value: PilotDiscountOffer | null;
  children: React.ReactNode;
}) {
  return <PilotDiscountContext.Provider value={value}>{children}</PilotDiscountContext.Provider>;
}

export function usePilotDiscount(): PilotDiscountOffer | null {
  return useContext(PilotDiscountContext);
}

/** Czy pilotaż salonu z rabatem jeszcze trwa w chwili `now` (ta sama reguła co `resolveSalonAccess`). */
export function pilotOfferRunning(offer: PilotDiscountOffer | null, now: Date = new Date()): boolean {
  return offer !== null && isPilotRunning(offer.pilotEndsAt, now);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(new Date(value).getTime());
}

/**
 * Pole `pilotDiscount` z odpowiedzi serwera → oferta rabatu albo null. Rabat
 * tylko przy `eligible === true` i obu poprawnych datach; brak pola, inna
 * wartość albo sprzeczne pola → null (panel nie obiecuje rabatu, którego serwer
 * nie doda).
 */
export function parsePilotDiscount(value: unknown): PilotDiscountOffer | null {
  if (value === null || typeof value !== "object") return null;
  const { eligible, pilotEndsAt, until } = value as { eligible?: unknown; pilotEndsAt?: unknown; until?: unknown };
  if (eligible !== true || !isIsoDate(pilotEndsAt) || !isIsoDate(until)) return null;
  return { pilotEndsAt, until };
}
