import { redirect } from "next/navigation"
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles"
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { hasActiveSession } from "@/lib/session"

export default async function ForgotPasswordPage() {
  const isLoggedIn = await hasActiveSession()

  if (isLoggedIn) {
    redirect("/dashboard")
  }

  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        <CardTitle className={AUTH_TITLE_CLASS}>Nie pamiętasz hasła?</CardTitle>
        <CardDescription>
          Podaj adres email konta, a wyślemy link do ustawienia nowego hasła.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center">
        <ForgotPasswordForm />
      </CardContent>
    </Card>
  )
}
