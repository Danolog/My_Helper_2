"use client"

import { useSyncExternalStore, type ComponentProps } from "react"
import Link from "next/link"
import { pickRegistrationParams, withRegistrationParams } from "@/lib/registration-params"

/** Adres strony nie zmienia się bez nawigacji, więc subskrypcja nic nie robi. */
const subscribeToNothing = () => () => {}
const readSearch = () => window.location.search
const readOnServer = () => ""

/**
 * Odnośnik do rejestracji, który niesie parametry źródła (`ref`, `utm_*`,
 * `code`) z adresu bieżącej strony (spec kreatora 1.1, 7.1). Bez zapisu
 * w urządzeniu — tylko odczyt adresu. `window.location` zamiast
 * `useSearchParams`, żeby strona nie potrzebowała granicy Suspense (wzór
 * `useBookingSource`); na serwerze i przy hydratacji — sam `href`.
 */
export function RegisterLink({ href = "/register", ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href?: string }) {
  const search = useSyncExternalStore(subscribeToNothing, readSearch, readOnServer)
  return <Link {...props} href={withRegistrationParams(href, pickRegistrationParams(search))} />
}
