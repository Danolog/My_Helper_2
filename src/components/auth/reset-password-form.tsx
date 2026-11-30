"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { resetPassword } from "@/lib/auth-client"
import { sanitizeAuthError } from "@/lib/error-messages"

/**
 * Usuwa parametr `token` z paska adresu bez nawigacji (bez fetchu RSC).
 * Adres z tokenem nie zostaje w historii przeglądarki (współdzielony komputer
 * w salonie) ani w nagłówku Referer kolejnych żądań.
 *
 * Stan `null`: Next.js przejmuje wtedy wywołanie (zachowuje swój stan historii
 * i przepisuje adres do stanu routera). Przekazanie stanu routera (`__NA`)
 * ominęłoby tę synchronizację, a router przy najbliższej zmianie stanu
 * przywróciłby w pasku adres z tokenem.
 */
function removeTokenFromAddressBar() {
  const url = new URL(window.location.href)
  if (!url.searchParams.has("token")) return
  url.searchParams.delete("token")
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}

export function ResetPasswordForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  // Token czytany RAZ, przy pierwszym renderze. W Next 16 history.replaceState
  // aktualizuje useSearchParams, więc po usunięciu tokenu z adresu
  // searchParams.get("token") dałoby null i formularz pokazałby „Brak tokenu”.
  const [token] = useState(() => searchParams.get("token"))
  // Better Auth przekierowuje wygasły albo nieznany link z `error=INVALID_TOKEN`
  // (wielkie litery); porównanie bez względu na wielkość liter.
  const invalidLink = searchParams.get("error")?.toUpperCase() === "INVALID_TOKEN"

  useEffect(() => {
    removeTokenFromAddressBar()
  }, [])

  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [formError, setFormError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [isPending, setIsPending] = useState(false)

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  if (invalidLink || !token) {
    return (
      <div className="space-y-4 w-full max-w-sm text-center">
        <p className="text-sm text-destructive">
          {invalidLink
            ? "Ten link do resetowania hasła jest nieprawidłowy lub wygasł."
            : "Brak tokenu resetowania. Użyj linku z wiadomości email."}
        </p>
        <Link href="/forgot-password">
          <Button variant="outline" className="w-full">
            Wyślij nowy link
          </Button>
        </Link>
      </div>
    )
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError("")

    // Validate required fields
    const errors: Record<string, string> = {}
    if (!password) {
      errors.password = "Podaj nowe hasło (minimum 8 znaków)"
    } else if (password.length < 8) {
      errors.password = "Hasło jest za krótkie. Wpisz co najmniej 8 znaków"
    }
    if (!confirmPassword) {
      errors.confirmPassword = "Wpisz hasło ponownie w celu potwierdzenia"
    } else if (password !== confirmPassword) {
      errors.confirmPassword = "Hasła nie są identyczne. Upewnij się, że oba pola zawierają to samo hasło"
    }
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    setIsPending(true)

    try {
      const result = await resetPassword({
        newPassword: password,
        token,
      })

      if (result.error) {
        setFormError(sanitizeAuthError(result.error.message, "Nie udało się zresetować hasła. Spróbuj ponownie."))
      } else {
        router.replace("/login?reset=success")
      }
    } catch {
      setFormError("Wystąpił nieoczekiwany błąd. Spróbuj ponownie później.")
    } finally {
      setIsPending(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 w-full max-w-sm">
      <div className="space-y-2">
        <Label htmlFor="password">Nowe hasło</Label>
        <Input
          id="password"
          type="password"
          placeholder="Wprowadź nowe hasło"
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
        <Label htmlFor="confirmPassword">Potwierdź nowe hasło</Label>
        <Input
          id="confirmPassword"
          type="password"
          placeholder="Potwierdź nowe hasło"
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
      {formError && (
        <p className="text-sm text-destructive">{formError}</p>
      )}
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Resetowanie..." : "Zresetuj hasło"}
      </Button>
    </form>
  )
}
