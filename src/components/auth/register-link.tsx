"use client"

import { useSyncExternalStore, type ComponentProps } from "react"
import Link from "next/link"
import {
  hasRegistrationParams,
  pickRegistrationParams,
  withRegistrationParams,
  type RegistrationParams,
} from "@/lib/registration-params"

/** Adres strony nie zmienia się bez nawigacji, więc subskrypcja nic nie robi. */
const subscribeToNothing = () => () => {}
const readSearch = () => window.location.search
const readOnServer = () => ""

/**
 * Odnośnik do rejestracji, który niesie parametry źródła (`ref`, `utm_*`,
 * `code`) z adresu bieżącej strony (spec kreatora 1.1, 7.1). Bez zapisu
 * w urządzeniu — tylko odczyt adresu. `window.location` zamiast
 * `useSearchParams`, żeby strona nie potrzebowała granicy Suspense (wzór
 * `useBookingSource`); na serwerze i przy hydratacji — sam `href`
 * (z parametrami domyślnymi, jeśli są).
 *
 * `defaultParams` — źródło strony, na której stoi odnośnik (np. darmowe
 * narzędzie: `ref=narzedzie-cennik`). Gdy adres bieżącej strony ma
 * jakikolwiek parametr źródła (`ref`, `utm_*`, `code`), wygrywa w całości
 * i domyślne nie są doklejane: kampania albo kod partnera są ważniejsze od
 * strony, przez którą ktoś przeszedł, a mieszanie dałoby źródło, którego
 * nie było (np. `utm` kampanii z `ref` narzędzia liczone jako `ref`).
 * Domyślne też przechodzą przez filtr źródła.
 */
export function RegisterLink({
  href = "/register",
  defaultParams,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & { href?: string; defaultParams?: RegistrationParams }) {
  const search = useSyncExternalStore(subscribeToNothing, readSearch, readOnServer)
  const fromAddress = pickRegistrationParams(search)
  const params = hasRegistrationParams(fromAddress) ? fromAddress : pickRegistrationParams(defaultParams ?? null)
  return <Link {...props} href={withRegistrationParams(href, params)} />
}
