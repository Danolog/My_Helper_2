"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useScrollToFirstError } from "@/hooks/use-scroll-to-first-error";
import { useStickyFooterScrollPadding } from "@/hooks/use-sticky-footer-scroll-padding";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import { DAY_SHORT_NAMES, HOURS_SCREEN_COPY, hoursErrorCounter } from "@/lib/onboarding/wizard-copy";
import {
  checkWeek,
  copyMondayToWorkdays,
  defaultWeek,
  pickWizardProvider,
  schedulesPayload,
  splitAccountName,
  timeOptionsWith,
  weekFromSchedule,
  type WizardEmployee,
  type WizardWeek,
  type WorkScheduleRow,
} from "@/lib/onboarding/wizard-hours";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import { cn } from "@/lib/utils";
import { DAY_NAMES } from "@/lib/work-schedule-defaults";

const ID = "wizard-hours";
const COPY = HOURS_SCREEN_COPY;

/** Limit pól imienia i nazwiska (spec: „Twoje imię” maks. 200). */
const NAME_MAX_LENGTH = 200;

type FieldKey = "firstName" | "lastName";

interface ApiBody {
  success?: boolean;
  error?: unknown;
  code?: unknown;
  data?: unknown;
}

async function readBody(res: Response): Promise<ApiBody> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === "object" ? (body as ApiBody) : {};
  } catch {
    return {};
  }
}

/**
 * Komunikat nieudanego zapisu: 401 — sesja wygasła; 403 `SALON_READ_ONLY` —
 * komunikat serwera (ten sam co w toaście z `mutationFetch`); każda inna
 * odpowiedź (400, 403, 404 — także 404 trasy grafiku dla innej roli niż
 * właściciel, 500) — ogólny komunikat z kontaktem.
 */
export function hoursSaveErrorMessage(status: number, body: ApiBody): string {
  if (status === 401) return COPY.sessionExpired;
  if (status === 403 && body.code === SALON_READ_ONLY_CODE && typeof body.error === "string") return body.error;
  return COPY.saveError;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="flex basis-full items-start gap-1.5 text-sm font-medium text-destructive">
      <span aria-hidden="true" className="font-bold">
        !
      </span>
      {message}
    </p>
  );
}

function TimeSelect({
  id,
  label,
  value,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  invalid?: boolean;
  describedBy?: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      className={cn(
        "h-11 min-w-0 flex-1 rounded-md border border-field bg-background px-2 text-base tabular-nums",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        invalid && "border-2 border-destructive"
      )}
    >
      {timeOptionsWith(value).map((time) => (
        <option key={time} value={time}>
          {time}
        </option>
      ))}
    </select>
  );
}

export interface WizardHoursScreenProps {
  /** Salon z kontekstu sesji (serwer) — `POST /api/employees` porównuje go z sesją. */
  salonId: string;
  /** Tydzień zapisany — przejście dalej. */
  onSaved: () => void;
  /** „Ustawię później” — dalej bez zapisu (ekrany 3 i 4 pokażą ostrzeżenia 3.12 i 4.8). */
  onSkipped: () => void;
  /** Fokus na tytule po wejściu z innego ekranu (nie przy pierwszym wejściu). */
  focusHeading?: boolean;
}

/**
 * Ekran 2 kreatora 4.0 — „Kiedy przyjmujesz?” (spec 1.1, sekcja 3; aneks A
 * 2.1–2.9).
 *
 * Wejście: `GET /api/employees` i — gdy salon ma wykonawcę spoza
 * `NON_PROVIDER_ROLES` — jego grafik z `GET /api/work-schedules`. Bez
 * wykonawcy: osoba z imienia konta (pola rozwinięte same, gdy imię ma jedno
 * słowo) i domyślny tydzień z `DEFAULT_SCHEDULE`.
 *
 * „Dalej” (Z1: przycisk zawsze aktywny poza zapisem): błędy przy polach,
 * licznik nad przyciskami, przewinięcie do pierwszego błędu. Zapis: bez
 * wykonawcy `POST /api/employees` (rola domyślna), potem
 * `POST /api/work-schedules` z 7 dniami. Utworzony wykonawca zostaje
 * w stanie ekranu, a przed każdym `POST /api/employees` idzie świeży
 * `GET /api/employees` — ponowienie po zgubionej odpowiedzi ani druga karta
 * nie tworzą drugiego wykonawcy.
 */
export function WizardHoursScreen({ salonId, onSaved, onSkipped, focusHeading = false }: WizardHoursScreenProps) {
  const { data: session, isPending } = useSession();
  const accountUserId = session?.user?.id ?? null;
  const accountName = session?.user?.name ?? "";

  const [loadState, setLoadState] = useState<"loading" | "error" | "ready">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [providerName, setProviderName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [personOpen, setPersonOpen] = useState(false);
  const [week, setWeek] = useState<WizardWeek>(defaultWeek);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [focusRequest, setFocusRequest] = useState<string[] | null>(null);

  const { isOnline } = useNetworkStatus();
  const scrollToFirstError = useScrollToFirstError();
  const footerRef = useStickyFooterScrollPadding<HTMLDivElement>();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (focusHeading) headingRef.current?.focus();
  }, [focusHeading]);

  // Fokus na pierwszym błędzie dopiero po renderze — pola osoby mogą się
  // właśnie rozwinąć.
  useEffect(() => {
    if (!focusRequest) return;
    scrollToFirstError(focusRequest);
    setFocusRequest(null);
  }, [focusRequest, scrollToFirstError]);

  useEffect(() => {
    if (isPending) return undefined;
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      setLoadState("loading");
      try {
        const res = await fetch("/api/employees", { signal });
        if (!res.ok) throw new Error(`employees ${res.status}`);
        const body = await readBody(res);
        const employees = Array.isArray(body.data) ? (body.data as WizardEmployee[]) : [];
        const provider = pickWizardProvider(employees, accountUserId);

        if (provider) {
          const scheduleRes = await fetch(
            `/api/work-schedules?employeeId=${encodeURIComponent(provider.id)}`,
            { signal }
          );
          if (!scheduleRes.ok) throw new Error(`work-schedules ${scheduleRes.status}`);
          const scheduleBody = await readBody(scheduleRes);
          const rows = Array.isArray(scheduleBody.data) ? (scheduleBody.data as WorkScheduleRow[]) : [];
          setProviderId(provider.id);
          setProviderName(`${provider.firstName} ${provider.lastName}`.trim());
          setWeek(weekFromSchedule(rows));
        } else {
          const parts = splitAccountName(accountName);
          setFirstName(parts.firstName);
          setLastName(parts.lastName);
          setPersonOpen(!parts.complete);
        }
        setLoadState("ready");
      } catch {
        if (!signal.aborted) setLoadState("error");
      }
    }

    void load();
    return () => controller.abort();
  }, [isPending, accountUserId, accountName, reloadKey]);

  const weekProblems = checkWeek(week);
  const personErrors: Partial<Record<FieldKey, string | undefined>> =
    attempted && !providerId
      ? {
          firstName: firstName.trim() === "" ? COPY.firstNameRequired : undefined,
          lastName: lastName.trim() === "" ? COPY.lastNameRequired : undefined,
        }
      : {};
  const dayErrors = new Set(attempted ? weekProblems.endNotAfterStart : []);
  const noWorkingDayError = attempted && weekProblems.noWorkingDay;
  const errorCount =
    (personErrors.firstName ? 1 : 0) + (personErrors.lastName ? 1 : 0) + dayErrors.size + (noWorkingDayError ? 1 : 0);
  const showPerson = !providerId && (personOpen || Boolean(personErrors.firstName || personErrors.lastName));

  /** Identyfikatory pól z błędem w kolejności na ekranie (bez stanu z renderu). */
  const errorTargets = (): string[] => {
    const ids: string[] = [];
    if (!providerId) {
      if (firstName.trim() === "") ids.push(`${ID}-first-name`);
      if (lastName.trim() === "") ids.push(`${ID}-last-name`);
    }
    if (weekProblems.noWorkingDay) ids.push(`${ID}-works-1`);
    for (const day of week) {
      if (weekProblems.endNotAfterStart.includes(day.dayOfWeek)) ids.push(`${ID}-to-${day.dayOfWeek}`);
    }
    return ids;
  };

  const updateDay = (dayOfWeek: number, patch: Partial<WizardWeek[number]>) => {
    setWeek((current) => current.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, ...patch } : d)));
  };

  const handleNext = async () => {
    if (saving || loadState !== "ready") return;
    setAttempted(true);
    setFormError("");
    const targets = errorTargets();
    if (targets.length > 0) {
      if (!providerId && (firstName.trim() === "" || lastName.trim() === "")) setPersonOpen(true);
      setFocusRequest(targets);
      return;
    }

    setSaving(true);
    try {
      let employeeId = providerId;
      if (!employeeId) {
        // Świeży odczyt przed każdym założeniem osoby (spec 1.1, sekcja 4
        // „Dwie karty”): wykonawca mógł powstać w drugiej karcie albo przy
        // poprzedniej próbie, której odpowiedź zginęła w sieci. Wtedy grafik
        // idzie do niego, a drugi wykonawca nie powstaje.
        const freshRes = await fetch("/api/employees", { cache: "no-store" });
        const freshBody = await readBody(freshRes);
        if (!freshRes.ok) {
          setFormError(hoursSaveErrorMessage(freshRes.status, freshBody));
          return;
        }
        const freshEmployees = Array.isArray(freshBody.data) ? (freshBody.data as WizardEmployee[]) : [];
        const existing = pickWizardProvider(freshEmployees, accountUserId);
        if (existing) {
          employeeId = existing.id;
          setProviderId(existing.id);
          setProviderName(`${existing.firstName} ${existing.lastName}`.trim());
        }
      }
      if (!employeeId) {
        const res = await mutationFetch("/api/employees", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ salonId, firstName: firstName.trim(), lastName: lastName.trim() }),
        });
        const body = await readBody(res);
        const created = body.data as { id?: unknown } | undefined;
        if (res.status !== 201 || typeof created?.id !== "string") {
          setFormError(hoursSaveErrorMessage(res.status, body));
          return;
        }
        employeeId = created.id;
        setProviderId(employeeId);
        setProviderName(`${firstName.trim()} ${lastName.trim()}`);
      }

      const res = await mutationFetch("/api/work-schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId, schedules: schedulesPayload(week) }),
      });
      const body = await readBody(res);
      if (!res.ok || body.success === false) {
        setFormError(hoursSaveErrorMessage(res.status, body));
        return;
      }
      onSaved();
    } catch {
      setFormError(COPY.offline);
    } finally {
      setSaving(false);
    }
  };

  const personDisplayName = providerId ? providerName : `${firstName.trim()} ${lastName.trim()}`.trim();
  const monday = week.find((d) => d.dayOfWeek === 1);

  return (
    <>
      <div className="flex-1 space-y-6 px-4 py-6">
        <div className="space-y-2">
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {COPY.title}
          </h1>
          <p className="text-muted-foreground">{COPY.subtitle}</p>
        </div>

        {loadState === "loading" && (
          <div aria-busy="true" className="space-y-3" data-testid="wizard-hours-loading">
            <p className="sr-only" role="status">
              {COPY.loading}
            </p>
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-80 w-full rounded-lg" />
          </div>
        )}

        {loadState === "error" && (
          <div className="space-y-3">
            <p role="alert" className="text-sm font-medium text-destructive">
              {COPY.loadError}
            </p>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setReloadKey((k) => k + 1)}>
              {COPY.retry}
            </Button>
          </div>
        )}

        {loadState === "ready" && (
          <>
            <div className="space-y-3">
              <div className="flex min-h-11 items-center justify-between gap-3">
                <p className="text-base">
                  <span className="text-muted-foreground">{COPY.personLabel}: </span>
                  <span className="font-medium">{personDisplayName || "—"}</span>
                </p>
                {!providerId && (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-h-11 px-2"
                    aria-expanded={showPerson}
                    aria-controls={`${ID}-person`}
                    onClick={() => setPersonOpen((open) => !open)}
                  >
                    {COPY.personChange}
                  </Button>
                )}
              </div>
              {showPerson && (
                <div id={`${ID}-person`} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor={`${ID}-first-name`}>{COPY.firstNameLabel}</Label>
                    <Input
                      id={`${ID}-first-name`}
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      maxLength={NAME_MAX_LENGTH}
                      autoComplete="given-name"
                      required
                      aria-invalid={personErrors.firstName ? true : undefined}
                      aria-describedby={personErrors.firstName ? `${ID}-first-name-error` : undefined}
                      className={cn("text-base", personErrors.firstName && "border-2")}
                    />
                    <FieldError id={`${ID}-first-name-error`} message={personErrors.firstName} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`${ID}-last-name`}>{COPY.lastNameLabel}</Label>
                    <Input
                      id={`${ID}-last-name`}
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      maxLength={NAME_MAX_LENGTH}
                      autoComplete="family-name"
                      required
                      aria-invalid={personErrors.lastName ? true : undefined}
                      aria-describedby={
                        personErrors.lastName ? `${ID}-last-name-error ${ID}-last-name-hint` : `${ID}-last-name-hint`
                      }
                      className={cn("text-base", personErrors.lastName && "border-2")}
                    />
                    <FieldError id={`${ID}-last-name-error`} message={personErrors.lastName} />
                    <p id={`${ID}-last-name-hint`} className="text-sm text-muted-foreground">
                      {COPY.lastNameHint}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <ul
                aria-label={COPY.weekLabel}
                aria-describedby={noWorkingDayError ? `${ID}-no-working-day` : undefined}
                className="divide-y rounded-lg border"
              >
                {week.map((day) => {
                  const name = DAY_NAMES[day.dayOfWeek] ?? "";
                  const switchId = `${ID}-works-${day.dayOfWeek}`;
                  const errorId = `${ID}-day-${day.dayOfWeek}-error`;
                  const endError = dayErrors.has(day.dayOfWeek);
                  return (
                    <li key={day.dayOfWeek} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
                      {/* Cały blok przełącznika ze skrótem dnia jest etykietą: cel dotyku ≥ 44 px. */}
                      <label htmlFor={switchId} className="flex min-h-11 shrink-0 cursor-pointer items-center gap-3">
                        <Switch
                          id={switchId}
                          checked={!day.isDayOff}
                          onCheckedChange={(works) => updateDay(day.dayOfWeek, { isDayOff: !works })}
                        />
                        <span className="sr-only">{COPY.dayWorks(name)}</span>
                        <abbr title={name} aria-hidden="true" className="w-6 font-medium no-underline">
                          {DAY_SHORT_NAMES[day.dayOfWeek]}
                        </abbr>
                      </label>
                      {day.isDayOff ? (
                        <span className="text-muted-foreground">{COPY.dayOff}</span>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <TimeSelect
                            id={`${ID}-from-${day.dayOfWeek}`}
                            label={COPY.dayFrom(name)}
                            value={day.startTime}
                            onChange={(startTime) => updateDay(day.dayOfWeek, { startTime })}
                          />
                          <span aria-hidden="true">–</span>
                          <TimeSelect
                            id={`${ID}-to-${day.dayOfWeek}`}
                            label={COPY.dayTo(name)}
                            value={day.endTime}
                            invalid={endError}
                            describedBy={endError ? errorId : undefined}
                            onChange={(endTime) => updateDay(day.dayOfWeek, { endTime })}
                          />
                        </div>
                      )}
                      <FieldError id={errorId} message={endError ? COPY.endNotAfterStart : undefined} />
                    </li>
                  );
                })}
              </ul>
              <FieldError id={`${ID}-no-working-day`} message={noWorkingDayError ? COPY.noWorkingDay : undefined} />
            </div>

            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full whitespace-normal"
              disabled={!monday || monday.isDayOff}
              onClick={() => setWeek(copyMondayToWorkdays)}
            >
              {COPY.copyMonday}
            </Button>
            <p className="text-sm text-muted-foreground">{COPY.moreStaff}</p>
          </>
        )}

        <Button
          type="button"
          variant="link"
          className="h-auto min-h-11 px-0"
          onClick={() => exitWizardToPanel(undefined, "godziny")}
        >
          {COPY.exitToPanel}
        </Button>
      </div>

      <div ref={footerRef} className="sticky bottom-0 space-y-2 border-t bg-background px-4 pt-3 pb-[max(1.125rem,env(safe-area-inset-bottom))]">
        {errorCount > 0 && (
          <p role="status" className="text-sm font-medium text-destructive">
            {hoursErrorCounter(errorCount)}
          </p>
        )}
        {!isOnline && !formError && (
          <p role="status" className="text-sm text-muted-foreground">
            {COPY.offline}
          </p>
        )}
        {formError && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {formError}
          </p>
        )}
        <div className="grid grid-cols-[1fr_1.4fr] gap-2">
          <Button type="button" variant="outline" size="lg" disabled={saving} onClick={onSkipped}>
            {COPY.skip}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={saving}
            aria-disabled={loadState !== "ready" ? true : undefined}
            onClick={handleNext}
          >
            {saving ? COPY.saving : COPY.next}
          </Button>
        </div>
      </div>
    </>
  );
}
