"use client";

import { useId, useState, type FormEvent } from "react";
import { Check, Copy, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mutationFetch } from "@/lib/api-client";
import {
  INSTAGRAM_BIO_MAX_CHARS,
  PROFILE_DESCRIPTION_HONEYPOT_FIELD,
  PROFILE_DESCRIPTION_LIMITS,
  PROFILE_DESCRIPTION_TONES,
  visibleLength,
  type ProfileDescriptionTone,
} from "@/lib/free-tools/profile-description";

const ENDPOINT = "/api/narzedzia/opis-profilu";

/** Etykieta przy wyniku (decyzja prawna: wynik AI oznaczony). */
export const AI_RESULT_LABEL = "Propozycja przygotowana przez AI. Sprawdź przed publikacją.";

/** Ostrzeżenie pod polem tekstu (decyzja prawna). */
export const AI_INPUT_WARNING =
  "Tekst przetworzy model AI Google w Unii Europejskiej. Nie wpisuj danych klientek ani numerów telefonów.";

const GENERIC_ERROR = "Nie udało się przygotować propozycji. Spróbuj ponownie za chwilę.";

/** Ile milisekund pokazujemy „Skopiowano” przy przycisku. */
const COPIED_FEEDBACK_MS = 2000;

const TONE_KEYS = Object.keys(PROFILE_DESCRIPTION_TONES) as ProfileDescriptionTone[];

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "done"; versions: string[] };

/** Tekst błędu z odpowiedzi serwera (polski, z trasy) albo ogólny. */
async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // Treść nie-JSON (np. błąd pośrednika): tekst ogólny.
  }
  return GENERIC_ERROR;
}

function isVersionsBody(body: unknown): body is { versions: string[] } {
  return (
    !!body &&
    typeof body === "object" &&
    "versions" in body &&
    Array.isArray(body.versions) &&
    body.versions.every((v: unknown) => typeof v === "string")
  );
}

/**
 * Formularz opisu profilu. Wysyła dane przez `mutationFetch` (token CSRF),
 * pokazuje trzy propozycje z licznikiem znaków i przyciskiem kopiowania.
 * Pole pułapka jest ukryte przed człowiekiem i czytnikiem ekranu.
 */
export function ProfileDescriptionGenerator() {
  const idPrefix = useId();
  const [specialty, setSpecialty] = useState("");
  const [city, setCity] = useState("");
  const [details, setDetails] = useState("");
  const [tone, setTone] = useState<ProfileDescriptionTone>("cieply");
  const [honeypot, setHoneypot] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const loading = status.kind === "loading";
  const specialtyMissing = specialty.trim().length < 2;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || specialtyMissing) return;
    setStatus({ kind: "loading" });
    setCopiedIndex(null);
    try {
      const response = await mutationFetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          specialty,
          city,
          details,
          tone,
          [PROFILE_DESCRIPTION_HONEYPOT_FIELD]: honeypot,
        }),
      });
      if (!response.ok) {
        setStatus({ kind: "error", message: await errorMessage(response) });
        return;
      }
      const body: unknown = await response.json();
      if (!isVersionsBody(body)) {
        setStatus({ kind: "error", message: GENERIC_ERROR });
        return;
      }
      setStatus({ kind: "done", versions: body.versions });
    } catch {
      setStatus({ kind: "error", message: GENERIC_ERROR });
    }
  }

  async function copy(index: number, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), COPIED_FEEDBACK_MS);
    } catch {
      // Brak dostępu do schowka: tekst jest widoczny, można go zaznaczyć ręcznie.
    }
  }

  const id = (name: string) => `${idPrefix}-${name}`;

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-5" noValidate>
            <div className="space-y-2">
              <Label htmlFor={id("specialty")}>Specjalność salonu</Label>
              <Input
                id={id("specialty")}
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                maxLength={PROFILE_DESCRIPTION_LIMITS.specialty}
                placeholder="np. manicure hybrydowy i pedicure"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("city")}>Miasto (opcjonalnie)</Label>
              <Input
                id={id("city")}
                value={city}
                onChange={(e) => setCity(e.target.value)}
                maxLength={PROFILE_DESCRIPTION_LIMITS.city}
                placeholder="np. Szczecin"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("details")}>Kilka słów o salonie (opcjonalnie)</Label>
              <Textarea
                id={id("details")}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                maxLength={PROFILE_DESCRIPTION_LIMITS.details}
                rows={4}
                placeholder="np. kameralne studio, pracujemy na kosmetykach wegańskich"
                aria-describedby={id("details-warning")}
              />
              <p id={id("details-warning")} className="text-sm text-muted-foreground" data-testid="profile-ai-warning">
                {AI_INPUT_WARNING}
              </p>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-foreground">Ton</legend>
              <div className="flex flex-wrap gap-2">
                {TONE_KEYS.map((key) => (
                  <label
                    key={key}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                  >
                    <input
                      type="radio"
                      name={id("tone")}
                      value={key}
                      checked={tone === key}
                      onChange={() => setTone(key)}
                      className="accent-primary"
                    />
                    {PROFILE_DESCRIPTION_TONES[key].label}
                  </label>
                ))}
              </div>
            </fieldset>
            {/* Pole pułapka: niewidoczne, poza kolejnością klawisza Tab i czytnikiem ekranu. */}
            <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <label htmlFor={id("hp")}>Strona internetowa</label>
              <input
                id={id("hp")}
                type="text"
                name={PROFILE_DESCRIPTION_HONEYPOT_FIELD}
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>
            <Button type="submit" size="lg" className="h-12 w-full rounded-xl text-base" disabled={loading || specialtyMissing}>
              {loading ? (
                <Loader2 className="mr-2 size-5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="mr-2 size-5" aria-hidden="true" />
              )}
              {loading ? "Przygotowuję propozycje…" : "Przygotuj propozycje"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <section aria-live="polite" aria-labelledby={id("result-heading")} data-testid="profile-result">
        <h2 id={id("result-heading")} className="text-xl font-semibold text-foreground">
          Propozycje
        </h2>
        {status.kind === "idle" && (
          <p className="mt-3 text-base text-muted-foreground">
            Wypełnij formularz, a pojawią się tu trzy propozycje opisu do {INSTAGRAM_BIO_MAX_CHARS} znaków.
          </p>
        )}
        {status.kind === "error" && (
          <p role="alert" className="mt-3 text-base text-destructive" data-testid="profile-error">
            {status.message}
          </p>
        )}
        {status.kind === "done" && (
          <>
            <p className="mt-3 text-sm font-medium text-muted-foreground" data-testid="profile-ai-label">
              {AI_RESULT_LABEL}
            </p>
            <ol className="mt-3 space-y-3" data-testid="profile-versions">
              {status.versions.map((version, index) => (
                <li key={index} className="rounded-xl border border-border bg-card p-4" data-testid="profile-version">
                  <p className="whitespace-pre-line text-base text-foreground">{version}</p>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {visibleLength(version)}/{INSTAGRAM_BIO_MAX_CHARS} znaków
                    </span>
                    <Button type="button" variant="outline" size="sm" onClick={() => void copy(index, version)}>
                      {copiedIndex === index ? (
                        <Check className="mr-1 size-4" aria-hidden="true" />
                      ) : (
                        <Copy className="mr-1 size-4" aria-hidden="true" />
                      )}
                      {copiedIndex === index ? "Skopiowano" : `Kopiuj wersję ${index + 1}`}
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
