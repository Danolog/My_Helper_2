import { redirect } from "next/navigation"
import { RegistrationFlow } from "@/components/auth/registration-flow"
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

  return <RegistrationFlow preselectedPlan={preselectedPlan} />
}
