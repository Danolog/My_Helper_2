"use client";

import { useSyncExternalStore } from "react";
import { bookingSourceFromSearch, type BookingSource } from "@/lib/booking-source";

/** Adres strony nie zmienia się bez nawigacji, więc subskrypcja nic nie robi. */
const subscribeToNothing = () => () => {};
const readFromLocation = () => bookingSourceFromSearch(window.location.search);
const readOnServer = () => null;

/**
 * Źródło rezerwacji z adresu bieżącej strony (`?zrodlo=…`) albo null.
 * Tylko odczyt adresu — bez zapisu w przeglądarce (patrz src/lib/booking-source.ts).
 * window.location zamiast useSearchParams, żeby strona nie potrzebowała granicy
 * Suspense (ten sam wzór co motyw wizytówki); na serwerze i przy hydratacji — null.
 */
export function useBookingSource(): BookingSource | null {
  return useSyncExternalStore(subscribeToNothing, readFromLocation, readOnServer);
}
