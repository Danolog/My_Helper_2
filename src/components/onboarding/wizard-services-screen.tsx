"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useScrollToFirstError } from "@/hooks/use-scroll-to-first-error";
import { useStickyFooterScrollPadding } from "@/hooks/use-sticky-footer-scroll-padding";
import { mutationFetch } from "@/lib/api-client";
import type { WizardServicesMethod } from "@/lib/onboarding/event-constants";
import { serviceTemplatesFor } from "@/lib/onboarding/service-templates";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import {
  SERVICES_NONE_SELECTED,
  SERVICES_SCREEN_COPY,
  servicesErrorCounter,
  servicesMissingPriceCounter,
  servicesPartialSave,
} from "@/lib/onboarding/wizard-copy";
import {
  DURATION_OPTIONS,
  SERVICE_NAME_MAX_LENGTH,
  canSelectMore,
  checkServiceRows,
  createServicePayload,
  emptyServiceRow,
  existingServiceNames,
  isExpandedRow,
  isPendingRow,
  parseWizardPrice,
  rowsFromTemplates,
  servicesToSend,
  withRowEdit,
  type RowProblems,
  type WizardServiceRow,
} from "@/lib/onboarding/wizard-services";
import type { SalonIndustryType } from "@/lib/salon-industry";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import { cn } from "@/lib/utils";

const ID = "wizard-services";
const COPY = SERVICES_SCREEN_COPY;

type Mode = "list" | "manual";

interface ApiBody {
  success?: boolean;
  error?: unknown;
  code?: unknown;
  data?: unknown;
  salon?: unknown;
}

async function readBody(res: Response): Promise<ApiBody> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === "object" ? (body as ApiBody) : {};
  } catch {
    return {};
  }
}

function listOf(body: ApiBody): Array<{ name?: unknown }> {
  return Array.isArray(body.data) ? (body.data as Array<{ name?: unknown }>) : [];
}

/**
 * Komunikat nieudanego zapisu — ta sama reguła co ekran 2: 401 — sesja
 * wygasła; 403 `SALON_READ_ONLY` — komunikat serwera; każda inna odpowiedź
 * (400, 403 innego salonu, 429, 500) — ogólny komunikat z kontaktem.
 */
export function servicesSaveErrorMessage(status: number, body: ApiBody): string {
  if (status === 401) return COPY.sessionExpired;
  if (status === 403 && body.code === SALON_READ_ONLY_CODE && typeof body.error === "string") return body.error;
  return COPY.saveError;
}

const fieldId = (kind: "select" | "name" | "duration" | "price" | "zero" | "error-name" | "error-price", key: string) =>
  `${ID}-${kind}-${key}`;

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="flex items-start gap-1.5 text-sm font-medium text-destructive">
      <span aria-hidden="true" className="font-bold">
        !
      </span>
      {message}
    </p>
  );
}

const CHECKBOX_CLASS =
  "size-5 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed " +
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary focus-visible:ring-offset-2";

export interface WizardServicesScreenProps {
  /** Salon z kontekstu sesji (serwer) — `POST /api/services` porównuje go z sesją. */
  salonId: string;
  /** Salon bez godzin (ekran 2 pominięty albo grafik pusty): ostrzeżenie 3.12. */
  hoursMissing: boolean;
  /**
   * Usługi zapisane (albo salon już je ma) — przejście do „Gotowe”. Po
   * zapisie w tej wizycie: droga i liczba zapisanych usług (zdarzenie pomiaru
   * `wizard_step_completed`); bez argumentu, gdy nic nie zapisano.
   */
  onSaved: (saved?: { method: WizardServicesMethod; count: number }) => void;
  /** „Ustaw godziny” z ostrzeżenia 3.12 — powrót na ekran 2. */
  onSetHours: () => void;
  /** Fokus na tytule po wejściu z innego ekranu. */
  focusHeading?: boolean;
}

/**
 * Ekran 3 kreatora 4.0 — „Co oferujesz?” (spec 1.1, sekcja 3; aneks A
 * 3.1–3.12). Drogi „Z listy” (gotowa lista branży, sekcja 5) i „Ręcznie”;
 * „Zdjęcie cennika” poza 4.0. Branża bez listy (Inne, `spa`, `medical`)
 * dostaje od razu „Ręcznie”, bez przełącznika.
 *
 * Wejście: `GET /api/salons/mine` (branża) i `GET /api/services` —
 * pozycje listy, które salon już ma, są oznaczone „zapisana”.
 *
 * Salon, który ma już usługi: nic nie jest wstępnie zaznaczone (lista
 * i pusty wiersz „Ręcznie”), przycisk brzmi „Dalej” i przechodzi do
 * „Gotowe” bez zapisu, dopóki salon nie zaznaczy albo nie wpisze nowej
 * usługi. Pusty wiersz „Ręcznie” przy branży z listą też jest
 * niezaznaczony — zaznacza go pierwszy wpis.
 *
 * Obie drogi to jeden formularz: „Dodaj usługi (N)”, licznik 3.7 i zapis
 * biorą wiersze z listy i wpisane ręcznie. Błąd tylko w drodze
 * niewidocznej przełącza widok na nią.
 *
 * „Dodaj usługi (N)” (Z1: zawsze aktywny poza zapisem): błędy przy
 * wierszach, licznik 3.7, przewinięcie do pierwszego błędu. Zapis: świeży
 * `GET /api/services` i pominięcie nazw, które salon już ma, potem
 * `POST /api/services` po jednej, kolejno, bez `employeeIds`. Błąd w środku
 * zatrzymuje zapis: zapisane zostają („zapisana”), ponowienie wysyła tylko
 * brakujące (3.11).
 */
export function WizardServicesScreen({
  salonId,
  hoursMissing,
  onSaved,
  onSetHours,
  focusHeading = false,
}: WizardServicesScreenProps) {
  const [loadState, setLoadState] = useState<"loading" | "error" | "ready">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [industry, setIndustry] = useState<SalonIndustryType | null>(null);
  const [hasList, setHasList] = useState(false);
  const [salonHasServices, setSalonHasServices] = useState(false);
  const [mode, setMode] = useState<Mode>("manual");
  const [listRows, setListRows] = useState<WizardServiceRow[]>([]);
  const [manualRows, setManualRows] = useState<WizardServiceRow[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [batchKeys, setBatchKeys] = useState<string[] | null>(null);
  const [focusRequest, setFocusRequest] = useState<string[] | null>(null);
  const nextKey = useRef(0);

  const { isOnline } = useNetworkStatus();
  const scrollToFirstError = useScrollToFirstError();
  const footerRef = useStickyFooterScrollPadding<HTMLDivElement>();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const newKey = () => {
    nextKey.current += 1;
    return `own-${nextKey.current}`;
  };

  useEffect(() => {
    if (focusHeading) headingRef.current?.focus();
  }, [focusHeading]);

  useEffect(() => {
    if (!focusRequest) return;
    scrollToFirstError(focusRequest);
    setFocusRequest(null);
  }, [focusRequest, scrollToFirstError]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      setLoadState("loading");
      try {
        const [salonRes, servicesRes] = await Promise.all([
          fetch("/api/salons/mine", { signal }),
          fetch("/api/services", { signal }),
        ]);
        if (!salonRes.ok || !servicesRes.ok) throw new Error(`services ${salonRes.status}/${servicesRes.status}`);
        const salonBody = await readBody(salonRes);
        const servicesBody = await readBody(servicesRes);
        const salon = salonBody.salon as { industryType?: SalonIndustryType | null } | null | undefined;
        const industryType = salon?.industryType ?? null;
        const existing = existingServiceNames(listOf(servicesBody));
        const templates = serviceTemplatesFor(industryType);

        setIndustry(industryType);
        setHasList(templates !== null);
        setSalonHasServices(existing.size > 0);
        setListRows(templates ? rowsFromTemplates(templates, existing) : []);
        nextKey.current += 1;
        // Zaznaczony tylko wtedy, gdy „Ręcznie” jest jedyną drogą i salon nie ma usług.
        setManualRows([emptyServiceRow(`own-${nextKey.current}`, templates === null && existing.size === 0)]);
        setMode(templates ? "list" : "manual");
        setLoadState("ready");
      } catch {
        if (!signal.aborted) setLoadState("error");
      }
    }

    void load();
    return () => controller.abort();
  }, [reloadKey]);

  const rows = mode === "list" ? listRows : manualRows;
  const setRows = mode === "list" ? setListRows : setManualRows;
  // Obie drogi razem: zapis, liczba w przycisku, licznik błędów i limit.
  const allRows = [...listRows, ...manualRows];
  const check = checkServiceRows(allRows);
  const moreAllowed = canSelectMore(allRows);
  const anySaved = salonHasServices || allRows.some((r) => r.saved);

  const batchRows = batchKeys ? allRows.filter((r) => batchKeys.includes(r.key)) : [];
  const savedInBatch = batchRows.filter((r) => r.saved);
  const missingInBatch = batchRows.filter(isPendingRow);
  const partial = savedInBatch.length > 0 && missingInBatch.length > 0;
  const partialText = partial
    ? servicesPartialSave(
        savedInBatch.length,
        savedInBatch.length + missingInBatch.length,
        missingInBatch.map((r) => r.name.trim())
      )
    : null;

  let counter: string | null = null;
  if (attempted) {
    if (check.pending === 0 && !anySaved) counter = SERVICES_NONE_SELECTED;
    else if (check.missingPrice > 0) counter = servicesMissingPriceCounter(check.missingPrice);
    else if (check.otherErrors > 0) counter = servicesErrorCounter(check.otherErrors);
  }

  const updateRow = (key: string, patch: Partial<WizardServiceRow>) => {
    setRows((current) => current.map((r) => (r.key === key ? withRowEdit(r, patch, moreAllowed) : r)));
  };

  /** Klucze wierszy są niepowtarzalne w obu drogach — oznaczenie w obu listach. */
  const markSaved = (keys: readonly string[]) => {
    if (keys.length === 0) return;
    const mark = (current: WizardServiceRow[]) =>
      current.map((r) => (keys.includes(r.key) ? { ...r, saved: true } : r));
    setListRows(mark);
    setManualRows(mark);
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setAttempted(false);
    setFormError("");
  };

  const addRow = () => {
    if (!moreAllowed) return;
    const row = emptyServiceRow(newKey());
    setRows((current) => [...current, row]);
    setFocusRequest([fieldId("name", row.key)]);
  };

  /** Pola z błędem w kolejności na ekranie. */
  const errorTargets = (problems: Map<string, RowProblems>, inRows: readonly WizardServiceRow[]): string[] => {
    const ids: string[] = [];
    for (const row of inRows) {
      const p = problems.get(row.key);
      if (!p) continue;
      if (p.name) ids.push(fieldId("name", row.key));
      if (p.price === "zeroUnconfirmed") ids.push(fieldId("zero", row.key));
      else if (p.price) ids.push(fieldId("price", row.key));
    }
    return ids;
  };

  const handleSubmit = async () => {
    if (saving || loadState !== "ready") return;
    setAttempted(true);
    setFormError("");
    const current = checkServiceRows(allRows);
    if (current.pending === 0) {
      // Salon ma już usługi (np. powrót z „Gotowe”) — dalej bez zapisu.
      if (anySaved) onSaved();
      return;
    }
    if (current.problems.size > 0) {
      // Najpierw błędy w widocznej drodze; gdy są tylko w drugiej — widok przechodzi na nią.
      const visible = errorTargets(current.problems, rows);
      if (visible.length > 0) {
        setFocusRequest(visible);
      } else {
        const other: Mode = mode === "list" ? "manual" : "list";
        setMode(other);
        setFocusRequest(errorTargets(current.problems, other === "list" ? listRows : manualRows));
      }
      return;
    }

    setSaving(true);
    try {
      const listRes = await fetch("/api/services");
      const listBody = await readBody(listRes);
      if (!listRes.ok) {
        setFormError(servicesSaveErrorMessage(listRes.status, listBody));
        return;
      }
      const { send, duplicates } = servicesToSend(allRows, existingServiceNames(listOf(listBody)));
      const batch = [...new Set([...(batchKeys ?? []), ...send.map((r) => r.key), ...duplicates])];
      setBatchKeys(batch);
      markSaved(duplicates);

      const savedNow = new Set([...duplicates, ...allRows.filter((r) => r.saved).map((r) => r.key)]);
      let failure: { status: number; body: ApiBody } | "offline" | null = null;
      for (const row of send) {
        let res: Response;
        try {
          res = await mutationFetch("/api/services", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(createServicePayload(salonId, row)),
          });
        } catch {
          failure = "offline";
          break;
        }
        if (!res.ok) {
          failure = { status: res.status, body: await readBody(res) };
          break;
        }
        savedNow.add(row.key);
        markSaved([row.key]);
      }

      if (!failure) {
        onSaved({ method: mode === "list" ? "lista" : "recznie", count: savedNow.size });
        return;
      }
      const savedInThisBatch = batch.filter((key) => savedNow.has(key)).length;
      if (failure === "offline") setFormError(COPY.offline);
      else if (failure.status === 401 || failure.status === 403 || savedInThisBatch === 0) {
        setFormError(servicesSaveErrorMessage(failure.status, failure.body));
      }
    } catch {
      setFormError(COPY.offline);
    } finally {
      setSaving(false);
    }
  };

  // Nic nowego do zapisu, a salon ma usługi: „Dalej” (2.7), nie „Dodaj usługi (0)”.
  const submitLabel =
    check.pending === 0 && anySaved
      ? COPY.next
      : partial
        ? COPY.retry(check.pending)
        : COPY.submit(check.pending);

  return (
    <>
      <div className="flex-1 space-y-6 px-4 py-6">
        <div className="space-y-2">
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {COPY.title}
          </h1>
          {loadState === "ready" && (
            <p className="text-muted-foreground">
              {mode === "list" ? COPY.subtitleList : COPY.subtitleManual(industry)}
            </p>
          )}
        </div>

        {loadState === "loading" && (
          <div aria-busy="true" className="space-y-3" data-testid="wizard-services-loading">
            <p className="sr-only" role="status">
              {COPY.loading}
            </p>
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-80 w-full rounded-lg" />
          </div>
        )}

        {loadState === "error" && (
          <div className="space-y-3">
            <p role="alert" className="text-sm font-medium text-destructive">
              {COPY.loadError}
            </p>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setReloadKey((k) => k + 1)}>
              {COPY.retryLoad}
            </Button>
          </div>
        )}

        {loadState === "ready" && (
          <>
            {hasList && (
              <fieldset className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                <legend className="sr-only">{COPY.modeLegend}</legend>
                {(["list", "manual"] as const).map((value) => (
                  <label
                    key={value}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-center justify-center rounded-md px-2 text-sm font-medium",
                      "has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-primary",
                      mode === value ? "bg-background shadow-sm" : "text-muted-foreground"
                    )}
                  >
                    <input
                      type="radio"
                      name={`${ID}-mode`}
                      value={value}
                      checked={mode === value}
                      onChange={() => switchMode(value)}
                      className="sr-only"
                    />
                    {value === "list" ? COPY.modeList : COPY.modeManual}
                  </label>
                ))}
              </fieldset>
            )}

            <ul className="divide-y rounded-lg border" data-testid={`wizard-services-${mode}`}>
              {rows.map((row) => (
                <ServiceRowItem
                  key={row.key}
                  row={row}
                  problems={attempted ? check.problems.get(row.key) : undefined}
                  industry={industry}
                  selectDisabled={row.saved || (!row.selected && !moreAllowed)}
                  onChange={(patch) => updateRow(row.key, patch)}
                  onChangePrice={() => setFocusRequest([fieldId("price", row.key)])}
                />
              ))}
            </ul>

            <div className="space-y-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full"
                disabled={!moreAllowed}
                onClick={addRow}
              >
                {mode === "list" ? COPY.addOwn : COPY.addAnother}
              </Button>
              {!moreAllowed && (
                <p role="status" className="text-sm text-muted-foreground">
                  {COPY.limitReached}
                </p>
              )}
            </div>
          </>
        )}

        <Button type="button" variant="link" className="h-auto min-h-11 px-0" onClick={() => exitWizardToPanel(undefined, "uslugi" /* polish-diacritics-ignore */)}>
          {COPY.exitToPanel}
        </Button>
      </div>

      <div ref={footerRef} className="sticky bottom-0 space-y-2 border-t bg-background px-4 pt-3 pb-[max(1.125rem,env(safe-area-inset-bottom))]">
        {hoursMissing && loadState === "ready" && (
          <div className="space-y-2" data-testid="wizard-services-hours-missing">
            <p className="text-sm font-medium text-foreground">{COPY.hoursMissing(industry)}</p>
            <Button type="button" variant="outline" className="min-h-11" onClick={onSetHours}>
              {COPY.setHours}
            </Button>
          </div>
        )}
        {counter && (
          <p role="status" className="text-sm font-medium text-destructive">
            {counter}
          </p>
        )}
        {!isOnline && !formError && (
          <p role="status" className="text-sm text-muted-foreground">
            {COPY.offline}
          </p>
        )}
        {partialText && (
          <div role="alert" className="space-y-1 text-sm" data-testid="wizard-services-partial">
            <p className="font-medium">{partialText.summary}</p>
            <p>{partialText.detail}</p>
          </div>
        )}
        {formError && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {formError}
          </p>
        )}
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={saving}
          aria-disabled={loadState !== "ready" ? true : undefined}
          onClick={handleSubmit}
        >
          {saving ? COPY.saving : submitLabel}
        </Button>
      </div>
    </>
  );
}

function ServiceRowItem({
  row,
  problems,
  industry,
  selectDisabled,
  onChange,
  onChangePrice,
}: {
  row: WizardServiceRow;
  problems: RowProblems | undefined;
  industry: SalonIndustryType | null;
  selectDisabled: boolean;
  onChange: (patch: Partial<WizardServiceRow>) => void;
  onChangePrice: () => void;
}) {
  const selectId = fieldId("select", row.key);
  const checkbox = (
    <input
      type="checkbox"
      id={selectId}
      checked={row.selected || row.saved}
      disabled={selectDisabled}
      aria-label={COPY.rowSelect(row.name)}
      onChange={(e) => onChange({ selected: e.target.checked })}
      className={CHECKBOX_CLASS}
    />
  );

  // Zwinięty wiersz: pozycja listy niezaznaczona albo już w salonie — pole wyboru, nazwa, czas.
  if (!isExpandedRow(row)) {
    return (
      <li data-testid={`wizard-services-row-${row.key}`}>
        <label htmlFor={selectId} className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2">
          {checkbox}
          <span className="min-w-0 flex-1 break-words">{row.name}</span>
          <span className="shrink-0 text-sm text-muted-foreground">
            {row.saved ? COPY.savedBadge : COPY.durationOption(row.duration)}
          </span>
        </label>
      </li>
    );
  }

  const price = parseWizardPrice(row.price);
  const askZero = price.ok && price.value === 0 && !row.zeroConfirmed;
  const nameError = problems?.name ? COPY.nameRequired : undefined;
  const priceError =
    problems?.price === "required"
      ? COPY.priceRequired(industry)
      : problems?.price === "invalid"
        ? COPY.priceInvalid
        : undefined;
  const zeroBoxId = `${ID}-zero-box-${row.key}`;
  const priceDescribedBy = [priceError ? fieldId("error-price", row.key) : null, askZero ? zeroBoxId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <li className="flex items-start gap-2 px-1 py-2" data-testid={`wizard-services-row-${row.key}`}>
      {/* Wysokość pola nazwy (h-12): pole wyboru na wysokości nazwy, nie na środku wiersza. */}
      <label htmlFor={selectId} className="flex h-12 min-w-11 shrink-0 cursor-pointer items-center justify-center">
        {checkbox}
      </label>
      <div className="min-w-0 flex-1 space-y-2 pr-2">
        <Input
          id={fieldId("name", row.key)}
          aria-label={COPY.nameLabel}
          placeholder={COPY.nameLabel}
          value={row.name}
          maxLength={SERVICE_NAME_MAX_LENGTH}
          onChange={(e) => onChange({ name: e.target.value })}
          required
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? fieldId("error-name", row.key) : undefined}
          className={cn("text-base", nameError && "border-2 border-destructive")}
        />
        <FieldError id={fieldId("error-name", row.key)} message={nameError} />
        <div className="flex gap-2">
          <select
            id={fieldId("duration", row.key)}
            aria-label={COPY.rowDuration(row.name)}
            value={row.duration}
            onChange={(e) => onChange({ duration: Number(e.target.value) })}
            className={cn(
              "h-11 min-w-0 flex-1 rounded-md border border-field bg-background px-2 text-base tabular-nums",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            )}
          >
            {DURATION_OPTIONS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {COPY.durationOption(minutes)}
              </option>
            ))}
          </select>
          <div className="relative min-w-0 flex-1">
            <Input
              id={fieldId("price", row.key)}
              aria-label={COPY.rowPrice(row.name)}
              placeholder={COPY.priceLabel}
              inputMode="decimal"
              autoComplete="off"
              value={row.price}
              onChange={(e) => onChange({ price: e.target.value })}
              required
              aria-invalid={priceError ? true : undefined}
              aria-describedby={priceDescribedBy || undefined}
              className={cn("pr-9 text-base tabular-nums", priceError && "border-2 border-destructive")}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground"
            >
              {COPY.currency}
            </span>
          </div>
        </div>
        <FieldError id={fieldId("error-price", row.key)} message={priceError} />
        {askZero && (
          <div id={zeroBoxId} className="space-y-2 rounded-md border border-warning bg-warning/10 p-3">
            <p className="text-sm font-medium text-foreground">{COPY.zeroQuestion}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={onChangePrice}>
                {COPY.zeroChange}
              </Button>
              <Button
                type="button"
                id={fieldId("zero", row.key)}
                variant="outline"
                className="min-h-11"
                onClick={() => onChange({ zeroConfirmed: true })}
              >
                {COPY.zeroConfirm}
              </Button>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
