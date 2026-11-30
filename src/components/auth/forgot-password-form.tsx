"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { requestPasswordReset } from "@/lib/auth-client"
import { sanitizeAuthError } from "@/lib/error-messages"

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("")
  const [error, setError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [success, setSuccess] = useState(false)
  const [isPending, setIsPending] = useState(false)
  // Przycisk aktywny dopiero PO hydratacji: klik przed podpieciem handlerow
  // Reacta wykonywalby natywny GET-submit formularza (przeladowanie strony,
  // utrata stanu, zero komunikatu) — realny bug UX i zrodlo flakow E2E.
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")

    // Validate required fields
    const errors: Record<string, string> = {}
    if (!email.trim()) {
      errors.email = "Podaj adres email przypisany do konta"
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = "Nieprawidłowy format email. Wpisz adres w formacie: nazwa@domena.pl"
    }
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    setIsPending(true)

    try {
      const result = await requestPasswordReset({
        email,
        redirectTo: "/reset-password",
      })

      if (result.error) {
        setError(sanitizeAuthError(result.error.message, "Nie udało się wysłać linku resetowania hasła. Spróbuj ponownie."))
      } else {
        setSuccess(true)
      }
    } catch {
      setError("Wystąpił nieoczekiwany błąd. Spróbuj ponownie później.")
    } finally {
      setIsPending(false)
    }
  }

  if (success) {
    return (
      <div className="space-y-4 w-full max-w-sm text-center">
        <p className="text-sm text-muted-foreground">
          Jeśli konto z tym adresem email istnieje, link do resetowania hasła został wysłany.
          Sprawdź skrzynkę pocztową.
        </p>
        <Link href="/login">
          <Button variant="outline" className="w-full">
            Powrót do logowania
          </Button>
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 w-full max-w-sm">
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            setFieldErrors({})
          }}
          required
          aria-invalid={!!fieldErrors.email}
          disabled={isPending}
        />
        {fieldErrors.email && (
          <p className="text-sm text-destructive">{fieldErrors.email}</p>
        )}
      </div>
      {error && (
        <p className="text-sm text-destructive">{error}</p>
      )}
      <Button type="submit" className="w-full" disabled={!hydrated || isPending}>
        {isPending ? "Wysyłanie..." : "Wyślij link resetowania"}
      </Button>
      <div className="text-center text-sm text-muted-foreground">
        Pamiętasz hasło?{" "}
        <Link href="/login" className="text-primary hover:underline">
          Zaloguj się
        </Link>
      </div>
    </form>
  )
}
