import { redirect } from "next/navigation"
import { RegistrationFlow } from "@/components/auth/registration-flow"
import { hasActiveSession } from "@/lib/session"

/**
 * Rejestracja właściciela, bez wyboru planu: okres próbny zakłada serwer na
 * planie `SOLD_PLAN_SLUG`. Stary parametr `?plan=` z linków sprzed zmiany
 * jest pomijany.
 */
export default async function RegisterPage() {
  const isLoggedIn = await hasActiveSession()

  if (isLoggedIn) {
    redirect("/dashboard")
  }

  return <RegistrationFlow />
}
