"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { signUp } from "@/lib/auth-client"
import { sanitizeAuthError } from "@/lib/error-messages"
import {
  clientAccountLegalNotice,
  isClientAccountAcceptanceComplete,
  type ClientAccountLegalNotice,
} from "@/lib/legal/documents"
import { currentRegistrationParams, withRegistrationParams } from "@/lib/registration-params"
import { validatePhone } from "@/lib/validations"

interface SignUpFormProps {
  /** Where to redirect after successful signup */
  redirectTo?: string
  /** Show phone field (for client portal registration) */
  showPhone?: boolean
  /** Link for "Already have an account?" */
  loginHref?: string
  /**
   * Akceptacja regulaminu i polityki prywatności przy koncie klienta; domyślnie
   * stan z rejestru dokumentów. Przy `null` (przed publikacją) bez pola wyboru
   * i bez blokady przycisku. Akceptacja nie trafia do bazy.
   */
  legalNotice?: ClientAccountLegalNotice | null
}

export function SignUpForm({
  redirectTo = "/dashboard",
  showPhone = false,
  loginHref = "/login",
  legalNotice = clientAccountLegalNotice(),
}: SignUpFormProps = {}) {
  const router = useRouter()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [error, setError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [isPending, setIsPending] = useState(false)
  const [showVerificationMessage, setShowVerificationMessage] = useState(false)
  const [legalAccepted, setLegalAccepted] = useState(false)
  const legalAcceptanceComplete = isClientAccountAcceptanceComplete(legalNotice, legalAccepted)

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")

    // Przycisk jest wtedy zablokowany; warunek chroni przed wysłaniem formularza klawiszem Enter.
    if (!legalAcceptanceComplete) {
      return
    }

    // Validate required fields
    const errors: Record<string, string> = {}
    if (!name.trim()) {
      errors.name = "Wpisz swoje imię i nazwisko, np. Jan Kowalski"
    }
    if (!email.trim()) {
      errors.email = "Podaj adres email, np. jan@example.com"
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = "Nieprawidłowy format email. Wpisz adres w formacie: nazwa@domena.pl"
    }
    if (!password) {
      errors.password = "Podaj hasło (minimum 8 znaków)"
    } else if (password.length < 8) {
      errors.password = "Hasło jest za krótkie. Wpisz co najmniej 8 znaków"
    }
    if (!confirmPassword) {
      errors.confirmPassword = "Wpisz hasło ponownie w celu potwierdzenia"
    } else if (password !== confirmPassword) {
      errors.confirmPassword = "Hasła nie są identyczne. Upewnij się, że oba pola zawierają to samo hasło"
    }
    if (showPhone && phone.trim()) {
      const phoneError = validatePhone(phone)
      if (phoneError) {
        errors.phone = phoneError
      }
    }
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    setIsPending(true)

    try {
      const result = await signUp.email({
        name,
        email,
        password,
        // Parametry źródła z adresu strony (spec kreatora 1.1, 7.1), bez zapisu w urządzeniu.
        callbackURL: withRegistrationParams(redirectTo, currentRegistrationParams()),
        ...(showPhone && phone ? { phone } : {}),
      })

      if (result.error) {
        setError(sanitizeAuthError(result.error.message, "Nie udało się utworzyć konta. Spróbuj ponownie."))
      } else {
        // Show verification message instead of immediately redirecting
        setShowVerificationMessage(true)
      }
    } catch {
      setError("Wystąpił nieoczekiwany błąd. Spróbuj ponownie później.")
    } finally {
      setIsPending(false)
    }
  }

  if (showVerificationMessage) {
    return (
      <div className="space-y-4 w-full max-w-sm text-center">
        <div className="rounded-lg border border-success/30 bg-success/10 p-4">
          <h3 className="font-semibold text-success mb-2">
            Konto zostało utworzone!
          </h3>
          <p className="text-sm text-foreground">
            Wysłaliśmy email weryfikacyjny na adres <strong>{email}</strong>.
            Sprawdź skrzynkę pocztową i kliknij link, aby aktywować konto.
          </p>
        </div>
        <Button
          variant="outline"
          className="w-full"
          onClick={() => {
            router.replace(redirectTo)
            router.refresh()
          }}
        >
          Przejdź do aplikacji
        </Button>
        <div className="text-center text-sm text-muted-foreground">
          Email nie dotarł?{" "}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={async () => {
              try {
                const { sendVerificationEmail } = await import("@/lib/auth-client")
                await sendVerificationEmail({
                  email,
                  callbackURL: withRegistrationParams(redirectTo, currentRegistrationParams()),
                })
                setError("")
              } catch {
                setError("Nie udało się wysłać ponownie emaila weryfikacyjnego. Spróbuj później.")
              }
            }}
          >
            Wyślij ponownie
          </button>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 w-full max-w-sm">
      <div className="space-y-2">
        <Label htmlFor="name">Imię i nazwisko</Label>
        <Input
          id="name"
          type="text"
          placeholder="Twoje imię i nazwisko"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            clearFieldError("name")
          }}
          required
          aria-invalid={!!fieldErrors.name}
          disabled={isPending}
        />
        {fieldErrors.name && (
          <p className="text-sm text-destructive">{fieldErrors.name}</p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            clearFieldError("email")
          }}
          required
          aria-invalid={!!fieldErrors.email}
          disabled={isPending}
        />
        {fieldErrors.email && (
          <p className="text-sm text-destructive">{fieldErrors.email}</p>
        )}
      </div>
      {showPhone && (
        <div className="space-y-2">
          <Label htmlFor="phone">Telefon</Label>
          <Input
            id="phone"
            type="tel"
            placeholder="+48 123 456 789"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value)
              clearFieldError("phone")
            }}
            aria-invalid={!!fieldErrors.phone}
            disabled={isPending}
          />
          {fieldErrors.phone && (
            <p className="text-sm text-destructive">{fieldErrors.phone}</p>
          )}
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="password">Hasło</Label>
        <Input
          id="password"
          type="password"
          placeholder="Utwórz hasło"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            clearFieldError("password")
          }}
          required
          aria-invalid={!!fieldErrors.password}
          disabled={isPending}
        />
        {fieldErrors.password && (
          <p className="text-sm text-destructive">{fieldErrors.password}</p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Potwierdź hasło</Label>
        <Input
          id="confirmPassword"
          type="password"
          placeholder="Potwierdź hasło"
          value={confirmPassword}
          onChange={(e) => {
            setConfirmPassword(e.target.value)
            clearFieldError("confirmPassword")
          }}
          required
          aria-invalid={!!fieldErrors.confirmPassword}
          disabled={isPending}
        />
        {fieldErrors.confirmPassword && (
          <p className="text-sm text-destructive">{fieldErrors.confirmPassword}</p>
        )}
      </div>
      {legalNotice && (
        <div className="flex items-start gap-2" data-testid="client-account-legal-acceptance">
          <Checkbox
            id="client-accept-terms"
            checked={legalAccepted}
            onCheckedChange={(checked) => setLegalAccepted(checked === true)}
            disabled={isPending}
            required
            className="mt-0.5"
          />
          <label htmlFor="client-accept-terms" className="text-sm leading-snug">
            Akceptuję{" "}
            {/* Nowa karta: przejście do dokumentu nie kasuje wypełnionego formularza. */}
            <Link
              href={legalNotice.terms.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline-offset-2 hover:underline"
            >
              regulamin
            </Link>{" "}
            i{" "}
            <Link
              href={legalNotice.privacy.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline-offset-2 hover:underline"
            >
              politykę prywatności
            </Link>
          </label>
        </div>
      )}
      {error && (
        <p className="text-sm text-destructive">{error}</p>
      )}
      <Button type="submit" className="w-full" disabled={isPending || !legalAcceptanceComplete}>
        {isPending ? "Tworzenie konta..." : "Utwórz konto"}
      </Button>
      <div className="text-center text-sm text-muted-foreground">
        Masz już konto?{" "}
        <Link href={loginHref} className="text-primary hover:underline">
          Zaloguj się
        </Link>
      </div>
    </form>
  )
}
