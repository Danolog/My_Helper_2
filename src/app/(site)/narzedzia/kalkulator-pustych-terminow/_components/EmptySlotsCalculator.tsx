"use client";

import { useId, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  evaluateEmptySlots,
  formatOneDecimal,
  formatPln,
  MONTHS_PER_YEAR,
  WEEKS_PER_YEAR,
  type EmptySlotsField,
  type EmptySlotsFormValues,
} from "@/lib/free-tools/empty-slots";

interface FieldDef {
  key: EmptySlotsField;
  label: string;
  hint: string;
  suffix: string;
  placeholder: string;
  integer?: boolean;
}

const FIELDS: readonly FieldDef[] = [
  { key: "stations", label: "Liczba stanowisk", hint: "Fotele, łóżka albo gabinety, na których równolegle przyjmujecie klientów.", suffix: "", placeholder: "2", integer: true },
  { key: "hoursPerWeek", label: "Godziny pracy w tygodniu", hint: "Na jedno stanowisko, np. 5 dni po 8 godzin to 40.", suffix: "h", placeholder: "40" },
  { key: "visitMinutes", label: "Średni czas wizyty", hint: "Razem z przygotowaniem stanowiska.", suffix: "min", placeholder: "60" },
  { key: "averagePrice", label: "Średnia cena wizyty", hint: "Przeciętna kwota, którą płaci klient.", suffix: "zł", placeholder: "120" },
  { key: "emptyPercent", label: "Odsetek pustych terminów", hint: "Jaka część terminów zostaje bez rezerwacji.", suffix: "%", placeholder: "15" },
  { key: "noShowPercent", label: "Odsetek nieprzyjść", hint: "Jaka część zarezerwowanych wizyt przepada, bo klient nie przychodzi ani nie odwołuje.", suffix: "%", placeholder: "5" },
];

const EMPTY_VALUES: EmptySlotsFormValues = {
  stations: "",
  hoursPerWeek: "",
  visitMinutes: "",
  averagePrice: "",
  emptyPercent: "",
  noShowPercent: "",
};

/**
 * Kalkulator liczy na bieżąco, w przeglądarce. Błąd pola pokazujemy dopiero po
 * opuszczeniu pola (albo gdy coś już w nim jest), żeby pusty formularz nie
 * zaczynał się od listy błędów.
 */
export function EmptySlotsCalculator() {
  const idPrefix = useId();
  const [values, setValues] = useState<EmptySlotsFormValues>(EMPTY_VALUES);
  const [touched, setTouched] = useState<Partial<Record<EmptySlotsField, boolean>>>({});
  const evaluation = useMemo(() => evaluateEmptySlots(values), [values]);

  function fieldError(key: EmptySlotsField): string | undefined {
    if (evaluation.ok) return undefined;
    const showError = touched[key] || values[key].trim() !== "";
    return showError ? evaluation.errors[key] : undefined;
  }

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardContent className="p-6">
          <form noValidate onSubmit={(event) => event.preventDefault()} aria-label="Dane salonu do kalkulatora">
            <div className="grid gap-5">
              {FIELDS.map((field) => {
                const inputId = `${idPrefix}-${field.key}`;
                const hintId = `${inputId}-hint`;
                const errorId = `${inputId}-error`;
                const error = fieldError(field.key);
                return (
                  <div key={field.key} className="grid gap-2">
                    <Label htmlFor={inputId}>{field.label}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id={inputId}
                        name={field.key}
                        inputMode={field.integer ? "numeric" : "decimal"}
                        autoComplete="off"
                        placeholder={`np. ${field.placeholder}`}
                        value={values[field.key]}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                        onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
                        onBlur={() => setTouched((prev) => ({ ...prev, [field.key]: true }))}
                      />
                      {field.suffix ? (
                        <span className="w-10 shrink-0 text-sm text-muted-foreground" aria-hidden="true">
                          {field.suffix}
                        </span>
                      ) : null}
                    </div>
                    <p id={hintId} className="text-sm text-muted-foreground">
                      {field.hint}
                    </p>
                    {error ? (
                      <p id={errorId} className="text-sm font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="empty-slots-result-heading" data-testid="empty-slots-result">
        <h2 id="empty-slots-result-heading" className="text-xl font-semibold text-foreground">
          Wynik
        </h2>
        {/* Wynik przelicza się przy każdym znaku, więc czytnik ekranu dostaje
            tylko jedno zdanie z kwotami, a nie całą sekcję z rachunkiem i poradami.
            Region jest zawsze w drzewie, bo czytniki pomijają region dopiero wstawiony. */}
        <p role="status" aria-live="polite" className="sr-only" data-testid="empty-slots-announcement">
          {evaluation.ok
            ? `Tracisz ${formatPln(evaluation.result.lostPerMonth)} miesięcznie i ${formatPln(evaluation.result.lostPerYear)} rocznie.`
            : ""}
        </p>
        {evaluation.ok ? (
          <div className="mt-4 grid gap-6">
            <dl className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-border bg-card p-5">
                <dt className="text-sm text-muted-foreground">Tracisz miesięcznie</dt>
                <dd className="mt-1 text-3xl font-bold text-primary" data-testid="empty-slots-monthly">
                  {formatPln(evaluation.result.lostPerMonth)}
                </dd>
              </div>
              <div className="rounded-xl border border-border bg-card p-5">
                <dt className="text-sm text-muted-foreground">Tracisz rocznie</dt>
                <dd className="mt-1 text-3xl font-bold text-primary" data-testid="empty-slots-yearly">
                  {formatPln(evaluation.result.lostPerYear)}
                </dd>
              </div>
            </dl>

            <div>
              <h3 className="text-base font-semibold text-foreground">Jak to liczymy</h3>
              <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm text-muted-foreground" data-testid="empty-slots-explanation">
                <li>
                  Terminy w tygodniu: {evaluation.input.stations} × {formatOneDecimal(evaluation.input.hoursPerWeek)} h × 60 min ÷{" "}
                  {formatOneDecimal(evaluation.input.visitMinutes)} min = {formatOneDecimal(evaluation.result.slotsPerWeek)}.
                </li>
                <li>
                  Puste terminy: {formatOneDecimal(evaluation.input.emptyPercent)}% z {formatOneDecimal(evaluation.result.slotsPerWeek)} ={" "}
                  {formatOneDecimal(evaluation.result.emptySlotsPerWeek)} tygodniowo.
                </li>
                <li>
                  Nieprzyjścia: {formatOneDecimal(evaluation.input.noShowPercent)}% z{" "}
                  {formatOneDecimal(evaluation.result.slotsPerWeek - evaluation.result.emptySlotsPerWeek)} zarezerwowanych wizyt ={" "}
                  {formatOneDecimal(evaluation.result.noShowsPerWeek)} tygodniowo.
                </li>
                <li>
                  Razem {formatOneDecimal(evaluation.result.lostVisitsPerWeek)} wizyt tygodniowo × {formatPln(evaluation.input.averagePrice)} ×{" "}
                  {WEEKS_PER_YEAR} tygodnie = kwota roczna. Miesięczna to roczna podzielona przez {MONTHS_PER_YEAR}.
                </li>
              </ol>
              <p className="mt-3 text-sm text-muted-foreground">
                To szacunek z Twoich danych, nie prognoza. Wyniku nie zapisujemy.
              </p>
            </div>

            <div>
              <h3 className="text-base font-semibold text-foreground">Co pomaga odzyskać część tych pieniędzy</h3>
              <ul className="mt-2 list-disc space-y-2 pl-5 text-sm text-muted-foreground">
                <li>Przypomnienie dzień przed wizytą: klient, który nie może przyjść, częściej odwołuje, zamiast nie przyjść.</li>
                <li>Lista oczekujących: zwolniony termin od razu trafia do kogoś, kto na niego czeka.</li>
                <li>Ogłoszenie wolnych okienek na dziś i jutro, np. na Instagramie salonu.</li>
                <li>Rezerwacja online o każdej porze: klient zapisuje się wtedy, gdy o tym myśli, a nie gdy salon odbiera telefon.</li>
              </ul>
            </div>
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground" data-testid="empty-slots-placeholder">
            Uzupełnij wszystkie pola, a wynik pojawi się tutaj.
          </p>
        )}
      </section>
    </div>
  );
}
