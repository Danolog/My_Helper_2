"use client";

import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck, FileDown, ImageDown, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PRICE_LIST_TOOL } from "@/lib/free-tools/catalog";
import {
  PRICE_LIST_FOOTER,
  PRICE_LIST_LIMITS,
  emptyServiceRow,
  evaluatePriceList,
  formatServiceDuration,
  formatServicePrice,
  mergePastedServices,
  parsePastedServices,
  priceListTitle,
  servicesCountLabel,
  squareImageLayout,
  type PriceListFormValues,
  type ServiceRowField,
  type ServiceRowValues,
} from "@/lib/free-tools/price-list";
import { savePriceListHandoff } from "@/lib/free-tools/price-list-handoff";
import { registrationHref } from "@/lib/registration-params";

const INITIAL_ROWS = 3;

const PDF_ERROR = "Nie udało się przygotować PDF. Sprawdź połączenie z internetem i spróbuj ponownie.";
const IMAGE_ERROR = "Nie udało się przygotować grafiki. Spróbuj ponownie albo użyj innej przeglądarki.";
const HANDOFF_ERROR =
  "Ta przeglądarka nie pozwala zapamiętać usług. Załóż konto przyciskiem niżej i wpisz usługi w kreatorze salonu.";

type Status = { kind: "error" | "info"; text: string } | null;

/** Wiersze formularza mają stałe klucze, żeby usunięcie wiersza nie przenosiło fokusu i wpisów. */
interface KeyedRow extends ServiceRowValues {
  key: number;
}

/**
 * Generator cennika: usługi wpisane ręcznie albo wklejone z notatek, podgląd
 * na żywo, pobranie PDF i grafiki. Wszystko w przeglądarce; pliki powstają
 * dopiero po kliknięciu (moduł eksportu ładowany dynamicznie).
 */
export function PriceListGenerator() {
  const idPrefix = useId();
  const [salonName, setSalonName] = useState("");
  const [nextKey, setNextKey] = useState(INITIAL_ROWS);
  const [rows, setRows] = useState<KeyedRow[]>(() =>
    Array.from({ length: INITIAL_ROWS }, (_, key) => ({ key, ...emptyServiceRow() }))
  );
  const [pasted, setPasted] = useState("");
  const [showAllErrors, setShowAllErrors] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"pdf" | "image" | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const router = useRouter();

  const formValues: PriceListFormValues = useMemo(
    () => ({ salonName, services: rows.map(({ name, price, duration }) => ({ name, price, duration })) }),
    [salonName, rows]
  );
  const evaluation = useMemo(() => evaluatePriceList(formValues), [formValues]);
  const imageLayout = evaluation.ok ? squareImageLayout(evaluation.priceList.services.length) : null;

  function rowError(index: number, rowKey: number, field: ServiceRowField): string | undefined {
    if (evaluation.ok) return undefined;
    if (!showAllErrors && !touched[`${rowKey}-${field}`]) return undefined;
    return evaluation.errors.services[index]?.[field];
  }

  function updateRow(rowKey: number, field: ServiceRowField, value: string) {
    setRows((prev) => prev.map((row) => (row.key === rowKey ? { ...row, [field]: value } : row)));
  }

  function addEmptyRow() {
    if (rows.length >= PRICE_LIST_LIMITS.maxServices) {
      setStatus({ kind: "info", text: `Cennik mieści najwyżej ${PRICE_LIST_LIMITS.maxServices} usług.` });
      return;
    }
    setRows((prev) => [...prev, { key: nextKey, ...emptyServiceRow() }]);
    setNextKey((key) => key + 1);
  }

  function removeRow(rowKey: number) {
    setRows((prev) => (prev.length === 1 ? [{ key: nextKey, ...emptyServiceRow() }] : prev.filter((row) => row.key !== rowKey)));
    if (rows.length === 1) setNextKey((key) => key + 1);
  }

  function insertPasted() {
    const { rows: parsedRows, truncated } = parsePastedServices(pasted);
    if (parsedRows.length === 0) {
      setStatus({ kind: "error", text: "Nie znaleźliśmy usług. Wpisz jedną usługę w linii: nazwa; cena; czas." });
      return;
    }
    // Liczymy z bieżących wierszy, a nie w funkcji przekazanej do setRows, bo
    // komunikat potrzebuje liczby faktycznie wstawionych usług od razu.
    const { kept, inserted, skipped } = mergePastedServices(rows, parsedRows);
    if (inserted.length === 0) {
      setStatus({
        kind: "error",
        text: `Cennik ma już ${servicesCountLabel(kept.length)}, to limit. Usuń którąś, żeby wstawić nowe.`,
      });
      return;
    }
    setRows([...kept, ...inserted.map((row, offset) => ({ key: nextKey + offset, ...row }))]);
    setNextKey((key) => key + inserted.length);
    setPasted("");
    setShowAllErrors(true);
    const omitted = truncated + skipped;
    setStatus({
      kind: "info",
      text:
        omitted > 0
          ? `Wstawiono ${servicesCountLabel(inserted.length)}. Pominięto ${omitted} ponad limit ${PRICE_LIST_LIMITS.maxServices}.`
          : `Wstawiono ${servicesCountLabel(inserted.length)}. Sprawdź je przed pobraniem.`,
    });
  }

  async function download(kind: "pdf" | "image") {
    setShowAllErrors(true);
    if (!evaluation.ok) {
      setStatus({ kind: "error", text: evaluation.errors.list ?? "Popraw zaznaczone pola, a potem pobierz cennik." });
      return;
    }
    setBusy(kind);
    setStatus(null);
    let ok: boolean;
    try {
      // Import też może się nie udać (słaba sieć, nowe wdrożenie podmieniło
      // pliki w trakcie wizyty) — wtedy komunikat błędu i odblokowane przyciski.
      const { downloadPriceListImage, downloadPriceListPdf } = await import("@/lib/free-tools/price-list-export");
      ok = kind === "pdf" ? await downloadPriceListPdf(evaluation.priceList) : await downloadPriceListImage(evaluation.priceList);
    } catch {
      ok = false;
    } finally {
      setBusy(null);
    }
    setStatus(ok ? { kind: "info", text: "Plik jest gotowy. Znajdziesz go w pobranych plikach." } : { kind: "error", text: kind === "pdf" ? PDF_ERROR : IMAGE_ERROR });
  }

  /**
   * „Zrób z tego stronę rezerwacji”: usługi z podglądu zapisane w tej
   * przeglądarce na 24 h (`price-list-handoff.ts`), potem rejestracja ze
   * źródłem narzędzia — `ref` i `utm_*` z adresu strony mają pierwszeństwo
   * (jak `FreeToolSignupCta`). Sam `ref` nie trafia do zapisu.
   */
  function continueToBooking() {
    setShowAllErrors(true);
    if (!evaluation.ok) {
      setStatus({ kind: "error", text: evaluation.errors.list ?? "Popraw zaznaczone pola, a potem przejdź dalej." });
      return;
    }
    if (!savePriceListHandoff(evaluation.priceList)) {
      setStatus({ kind: "error", text: HANDOFF_ERROR });
      return;
    }
    router.push(registrationHref("/register", window.location.search, { ref: PRICE_LIST_TOOL.ref }));
  }

  const salonNameId = `${idPrefix}-salon-name`;
  const pasteId = `${idPrefix}-paste`;

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardContent className="p-6">
          <form noValidate onSubmit={(event) => event.preventDefault()} aria-label="Usługi do cennika">
            <div className="grid gap-2">
              <Label htmlFor={salonNameId}>Nazwa salonu (opcjonalnie)</Label>
              <Input
                id={salonNameId}
                autoComplete="organization"
                maxLength={PRICE_LIST_LIMITS.salonNameMax}
                value={salonName}
                aria-invalid={!evaluation.ok && evaluation.errors.salonName ? true : undefined}
                onChange={(event) => setSalonName(event.target.value)}
              />
            </div>

            <div className="mt-6 grid gap-4">
              {rows.map((row, index) => {
                const base = `${idPrefix}-row-${row.key}`;
                const number = index + 1;
                const fields: Array<{ field: ServiceRowField; label: string; className: string; inputMode?: "decimal" | "numeric"; placeholder: string }> = [
                  { field: "name", label: "Nazwa usługi", className: "sm:col-span-6", placeholder: "np. Strzyżenie damskie" },
                  { field: "price", label: "Cena (zł)", className: "sm:col-span-3", inputMode: "decimal", placeholder: "np. 120" },
                  { field: "duration", label: "Czas (min, opcjonalnie)", className: "sm:col-span-3", inputMode: "numeric", placeholder: "np. 60" },
                ];
                return (
                  <fieldset key={row.key} className="relative rounded-lg border border-border p-4" data-testid="price-list-row">
                    <legend className="px-1 text-sm font-semibold text-foreground">Usługa {number}</legend>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute top-1 right-1"
                      aria-label={`Usuń usługę ${number}`}
                      onClick={() => removeRow(row.key)}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                    <div className="mt-2 grid gap-3 pr-0 sm:grid-cols-12">
                      {fields.map(({ field, label, className, inputMode, placeholder }) => {
                        const inputId = `${base}-${field}`;
                        const error = rowError(index, row.key, field);
                        return (
                          <div key={field} className={`grid gap-2 ${className}`}>
                            <Label htmlFor={inputId}>{label}</Label>
                            <Input
                              id={inputId}
                              autoComplete="off"
                              inputMode={inputMode}
                              placeholder={placeholder}
                              maxLength={field === "name" ? PRICE_LIST_LIMITS.serviceNameMax : 12}
                              value={row[field]}
                              aria-invalid={error ? true : undefined}
                              aria-describedby={error ? `${inputId}-error` : undefined}
                              onChange={(event) => updateRow(row.key, field, event.target.value)}
                              onBlur={() => setTouched((prev) => ({ ...prev, [`${row.key}-${field}`]: true }))}
                            />
                            {error ? (
                              <p id={`${inputId}-error`} className="text-sm font-medium text-destructive">
                                {error}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              })}
            </div>

            <Button type="button" variant="outline" className="mt-4" onClick={addEmptyRow}>
              <Plus className="mr-2 size-4" aria-hidden="true" />
              Dodaj usługę
            </Button>

            <details className="mt-6 rounded-lg border border-border p-4">
              <summary className="cursor-pointer text-sm font-semibold text-foreground">Wklej listę z notatek</summary>
              <div className="mt-3 grid gap-2">
                <Label htmlFor={pasteId}>Jedna usługa w linii: nazwa; cena; czas w minutach</Label>
                <Textarea
                  id={pasteId}
                  rows={5}
                  value={pasted}
                  placeholder={"Strzyżenie damskie; 120; 60\nKoloryzacja; 250; 120"}
                  onChange={(event) => setPasted(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">Z arkusza możesz skopiować trzy kolumny — tabulatory też zadziałają.</p>
                <Button type="button" variant="secondary" className="justify-self-start" onClick={insertPasted}>
                  Wstaw usługi
                </Button>
              </div>
            </details>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="price-list-preview-heading">
        <h2 id="price-list-preview-heading" className="text-xl font-semibold text-foreground">
          Podgląd
        </h2>
        {evaluation.ok ? (
          <div className="mt-4 rounded-xl border border-border bg-card p-6" data-testid="price-list-preview">
            <p className="text-2xl font-bold text-foreground">{priceListTitle(evaluation.priceList)}</p>
            {evaluation.priceList.salonName !== "" ? <p className="text-sm text-muted-foreground">Cennik</p> : null}
            <ul className="mt-4 divide-y divide-border">
              {evaluation.priceList.services.map((service, index) => (
                <li key={index} className="flex items-start justify-between gap-4 py-3">
                  <span>
                    <span className="block text-foreground">{service.name}</span>
                    {service.duration !== null ? (
                      <span className="block text-sm text-muted-foreground">{formatServiceDuration(service.duration)}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-semibold text-primary">{formatServicePrice(service.price)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-center text-xs text-muted-foreground" data-testid="price-list-footer">
              {PRICE_LIST_FOOTER}
            </p>
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
            Podgląd pojawi się, gdy wpiszesz poprawnie co najmniej jedną usługę z ceną.
          </p>
        )}

        <p className="mt-4 text-sm text-muted-foreground" data-testid="price-list-footer-note">
          Na pobranym pliku, na dole, będzie mały dopisek: „{PRICE_LIST_FOOTER}”.
        </p>
        {imageLayout && imageLayout.hiddenCount > 0 ? (
          <p className="mt-2 text-sm text-muted-foreground" data-testid="price-list-image-limit">
            Na grafikę zmieści się {servicesCountLabel(imageLayout.visibleCount)} z {evaluation.ok ? evaluation.priceList.services.length : 0}.
            Pełny cennik będzie w PDF.
          </p>
        ) : null}

        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <Button type="button" onClick={() => void download("pdf")} disabled={busy !== null}>
            <FileDown className="mr-2 size-4" aria-hidden="true" />
            {busy === "pdf" ? "Przygotowuję PDF…" : "Pobierz PDF do druku"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void download("image")} disabled={busy !== null}>
            <ImageDown className="mr-2 size-4" aria-hidden="true" />
            {busy === "image" ? "Przygotowuję grafikę…" : "Pobierz grafikę na Instagram"}
          </Button>
        </div>
        <div className="mt-6 rounded-xl border border-border p-4" data-testid="price-list-handoff">
          <Button type="button" variant="secondary" onClick={continueToBooking} disabled={busy !== null}>
            <CalendarCheck className="mr-2 size-4" aria-hidden="true" />
            Zrób z tego stronę rezerwacji
          </Button>
          <p className="mt-2 text-sm text-muted-foreground">
            Po kliknięciu zapamiętamy te usługi w tej przeglądarce na 24 godziny, żeby po założeniu konta czekały
            w kreatorze salonu. Nic nie wysyłamy, dopóki ich tam nie zatwierdzisz.
          </p>
        </div>
        <p role="status" aria-live="polite" className={`mt-3 text-sm ${status?.kind === "error" ? "font-medium text-destructive" : "text-muted-foreground"}`} data-testid="price-list-status">
          {status?.text ?? ""}
        </p>
      </section>
    </div>
  );
}
