import Link from "next/link"
import { redirect } from "next/navigation"
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles"
import { SignInButton } from "@/components/auth/sign-in-button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { isModuleFrozen } from "@/lib/features"
import { isGoogleAuthConfigured } from "@/lib/google-auth"
import { getOptionalSession } from "@/lib/session"

/**
 * Validate returnTo URL to prevent open redirects.
 * Only allows relative paths that start with "/" but not "//".
 */
function isSafeReturnTo(url: string | null | undefined): string {
  if (!url) return "/dashboard"
  if (url.startsWith("/") && !url.startsWith("//")) return url
  return "/dashboard"
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; returnTo?: string }>
}) {
  const session = await getOptionalSession()

  const { reset, returnTo } = await searchParams

  if (session) {
    redirect(isSafeReturnTo(returnTo))
  }

  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        <CardTitle className={AUTH_TITLE_CLASS}>Panel salonu</CardTitle>
        <CardDescription>Zaloguj się do panelu zarządzania salonem</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center">
        {reset === "success" && (
          <p role="status" className="mb-4 text-sm text-success">
            Hasło zostało zresetowane. Zaloguj się nowym hasłem.
          </p>
        )}
        <SignInButton
          returnTo={returnTo}
          defaultRedirect="/dashboard"
          registerHref="/register"
          googleEnabled={isGoogleAuthConfigured()}
        />
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Jesteś klientem?{" "}
          <Link href="/portal/login" className="text-primary hover:underline">
            Przejdź do portalu klienta
          </Link>
        </p>
        <div className="mt-3 flex flex-col items-center gap-1 text-sm text-muted-foreground">
          {/* Katalog salonów zamrożony (`salonCatalog`) — bez linku do listy. */}
          {!isModuleFrozen("salonCatalog") && (
            <Link href="/salons" className="text-primary hover:underline">
              Przeglądaj salony bez logowania
            </Link>
          )}
          <Link href="/" className="hover:underline">
            Powrót do strony głównej
          </Link>
        </div>
      </CardContent>
    </Card>
  )
}
