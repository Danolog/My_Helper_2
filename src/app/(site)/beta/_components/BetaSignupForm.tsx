"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mutationFetch } from "@/lib/api-client";
import {
  BETA_CONSENT_TEXT,
  BETA_PRIVACY_HREF,
  BETA_SIGNUP_HONEYPOT_FIELD,
  BETA_SIGNUP_LIMITS,
} from "@/lib/beta-signup";

const ENDPOINT = "/api/beta-signup";

export const BETA_SIGNUP_GENERIC_ERROR = "Nie udało się wysłać zgłoszenia. Proszę spróbować ponownie za chwilę.";
export const BETA_SIGNUP_CONSENT_REQUIRED = "Aby wysłać zgłoszenie, proszę zaznaczyć zgodę.";
export const BETA_SIGNUP_FIELDS_REQUIRED = "Proszę wpisać nazwę salonu, miejscowość i adres e-mail.";
export const BETA_SIGNUP_SUCCESS =
  "Dziękujemy za zgłoszenie. Zaproszenie do pilotażu wyślemy na podany adres e-mail.";

type Status = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done" };

/** Tekst błędu z odpowiedzi serwera (polski, z trasy) albo ogólny. */
async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // Treść nie-JSON (np. błąd pośrednika): tekst ogólny.
  }
  return BETA_SIGNUP_GENERIC_ERROR;
}

/**
 * Formularz zapisu do pilotażu (beta). Zgoda jest domyślnie niezaznaczona, a bez niej
 * przycisk jest wyłączony i nic nie wychodzi (serwer i tak wymaga
 * `consent: true`). Wysyłka przez `mutationFetch` (token CSRF).
 */
export function BetaSignupForm() {
  const idPrefix = useId();
  const id = (name: string) => `${idPrefix}-${name}`;
  const [salonName, setSalonName] = useState("");
  const [city, setCity] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [consent, setConsent] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const loading = status.kind === "loading";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    // Druga linia obrony obok wyłączonego przycisku (np. wysłanie klawiszem Enter).
    if (!consent) {
      setStatus({ kind: "error", message: BETA_SIGNUP_CONSENT_REQUIRED });
      return;
    }
    if (!salonName.trim() || !city.trim() || !email.trim()) {
      setStatus({ kind: "error", message: BETA_SIGNUP_FIELDS_REQUIRED });
      return;
    }
    setStatus({ kind: "loading" });
    try {
      const response = await mutationFetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          salonName,
          city,
          email,
          message,
          consent: true,
          [BETA_SIGNUP_HONEYPOT_FIELD]: honeypot,
        }),
      });
      if (!response.ok) {
        setStatus({ kind: "error", message: await errorMessage(response) });
        return;
      }
      setStatus({ kind: "done" });
    } catch {
      setStatus({ kind: "error", message: BETA_SIGNUP_GENERIC_ERROR });
    }
  }

  if (status.kind === "done") {
    return (
      <Card>
        <CardContent className="flex items-start gap-3 pt-6" role="status" data-testid="beta-signup-success">
          <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden="true" />
          <p className="text-base text-foreground">{BETA_SIGNUP_SUCCESS}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="pt-6">
        <form onSubmit={handleSubmit} className="space-y-5" noValidate aria-label="Zgłoszenie salonu do pilotażu">
          <div className="space-y-2">
            <Label htmlFor={id("salon")}>Nazwa salonu</Label>
            <Input
              id={id("salon")}
              value={salonName}
              onChange={(e) => setSalonName(e.target.value)}
              maxLength={BETA_SIGNUP_LIMITS.salonName}
              autoComplete="organization"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("city")}>Miejscowość</Label>
            <Input
              id={id("city")}
              value={city}
              onChange={(e) => setCity(e.target.value)}
              maxLength={BETA_SIGNUP_LIMITS.city}
              autoComplete="address-level2"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("email")}>Adres e-mail</Label>
            <Input
              id={id("email")}
              type="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={BETA_SIGNUP_LIMITS.email}
              autoComplete="email"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("message")}>Krótka wiadomość (opcjonalnie)</Label>
            <Textarea
              id={id("message")}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={BETA_SIGNUP_LIMITS.message}
              rows={4}
              aria-describedby={id("message-count")}
            />
            <p id={id("message-count")} className="text-right text-xs text-muted-foreground">
              {message.length}/{BETA_SIGNUP_LIMITS.message} znaków
            </p>
          </div>
          {/* Pole pułapka: niewidoczne, poza kolejnością klawisza Tab i czytnikiem ekranu. */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label htmlFor={id("hp")}>Strona internetowa</label>
            <input
              id={id("hp")}
              type="text"
              name={BETA_SIGNUP_HONEYPOT_FIELD}
              tabIndex={-1}
              autoComplete="off"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
            />
          </div>
          <div className="flex items-start gap-3">
            <div className="mt-0.5">
              <Checkbox
                id={id("consent")}
                checked={consent}
                onCheckedChange={(checked) => {
                  setConsent(checked);
                  if (checked && status.kind === "error") setStatus({ kind: "idle" });
                }}
              />
            </div>
            <Label htmlFor={id("consent")} className="text-sm font-normal leading-relaxed text-foreground">
              {BETA_CONSENT_TEXT}
            </Label>
          </div>
          {status.kind === "error" && (
            <p role="alert" className="text-base text-destructive" data-testid="beta-signup-error">
              {status.message}
            </p>
          )}
          <Button
            type="submit"
            size="lg"
            className="h-12 w-full rounded-xl text-base"
            disabled={loading || !consent}
          >
            {loading && <Loader2 className="mr-2 size-5 animate-spin" aria-hidden="true" />}
            {loading ? "Wysyłam zgłoszenie…" : "Zgłaszam salon do pilotażu"}
          </Button>
          <p className="text-sm text-muted-foreground">
            Informacje o danych:{" "}
            <Link href={BETA_PRIVACY_HREF} className="text-primary underline underline-offset-4">
              polityka prywatności
            </Link>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
