import { redirect } from "next/navigation"
import { RegistrationFlow } from "@/components/auth/registration-flow"
import { isAIInPlanOpen } from "@/lib/features"
import { hasActiveSession } from "@/lib/session"

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>
}) {
  const isLoggedIn = await hasActiveSession()

  if (isLoggedIn) {
    redirect("/dashboard")
  }

  const params = await searchParams
  const preselectedPlan = params.plan || null

  // Wyłącznik AI czytany na serwerze przy każdym żądaniu (strona jest dynamiczna:
  // sesja i searchParams), więc karta Pro pokazuje bieżący stan, nie stan z buildu.
  return (
    <RegistrationFlow preselectedPlan={preselectedPlan} aiInPlanOpen={isAIInPlanOpen()} />
  )
}
