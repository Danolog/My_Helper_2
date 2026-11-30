import { Suspense } from "react"
import { redirect } from "next/navigation"
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles"
import { ResetPasswordForm } from "@/components/auth/reset-password-form"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { hasActiveSession } from "@/lib/session"

export default async function ResetPasswordPage() {
  const isLoggedIn = await hasActiveSession()

  if (isLoggedIn) {
    redirect("/dashboard")
  }

  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        <CardTitle className={AUTH_TITLE_CLASS}>Ustaw nowe hasło</CardTitle>
        <CardDescription>Wpisz nowe hasło i powtórz je w drugim polu.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center">
        <Suspense fallback={<p className="text-sm text-muted-foreground">Ładowanie...</p>}>
          <ResetPasswordForm />
        </Suspense>
      </CardContent>
    </Card>
  )
}
