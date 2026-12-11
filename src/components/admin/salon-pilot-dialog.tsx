"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  PILOT_DURATION_MONTHS,
  pilotAcceptanceDayBounds,
  pilotDisableFieldsSchema,
  pilotEnableFieldsSchema,
  pilotLastDay,
} from "@/lib/admin-salon-pilot";
import { TRIAL_EXTENSION_REASON_MAX } from "@/lib/admin-trial-extension";
import { mutationFetch } from "@/lib/api-client";
import { isPilotRunning } from "@/lib/subscription-predicates";
import { canExtendTrial } from "./extend-trial-dialog";
import type { SalonPlanRow } from "./salon-plans-table";

const GENERIC_ERROR = "Nie udało się zmienić pilotażu";

/**
 * Czy wiersz pokazuje akcję pilotażu. Te same warunki co trasa
 * `POST /api/admin/salon-pilot` (409): `trialing`, bez Stripe, bez salonu demo —
 * jak przedłużenie okresu próbnego — i pilotaż do włączenia (bez oznaczenia)
 * albo do wyłączenia (trwa). Zakończony pilotaż jest wykorzystany: przysługuje
 * raz, więc bez akcji. Ślad na starszym wierszu salonu sprawdza trasa (409
 * PILOT_ALREADY_USED, komunikat w oknie).
 */
export function canChangePilot(row: SalonPlanRow, now: Date = new Date()): boolean {
  if (!canExtendTrial(row)) return false;
  return row.pilotEndsAt === null || isPilotRunning(row.pilotEndsAt, now);
}

function formatDay(dayKey: string): string {
  const [y, m, d] = dayKey.split("-");
  return `${d}.${m}.${y}`;
}

function formatIso(iso: string | null): string {
  if (!iso) return "brak daty";
  return new Date(iso).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

interface PilotResponse {
  success?: boolean;
  data?: SalonPlanRow;
  error?: unknown;
  details?: Record<string, string>;
}

async function readJson(res: Response): Promise<PilotResponse | null> {
  try {
    return (await res.json()) as PilotResponse;
  } catch {
    return null;
  }
}

/**
 * Okno pilotażu: dla salonu bez oznaczenia włączenie (dzień akceptacji
 * warunków przez salon i powód), dla trwającego pilotażu wyłączenie (powód).
 * Drugi krok z podsumowaniem i potwierdzeniem, jak przy przedłużeniu okresu próbnego.
 */
export function SalonPilotDialog({
  row,
  open,
  onOpenChange,
  onChanged,
}: {
  row: SalonPlanRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: (updated: SalonPlanRow) => void;
}) {
  const enabling = row.pilotEndsAt === null;
  const [acceptedOn, setAcceptedOn] = useState("");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const now = new Date();
  const bounds = pilotAcceptanceDayBounds(now);
  const lastDay = pilotLastDay(now);

  const reset = () => {
    setAcceptedOn("");
    setReason("");
    setStep("form");
    setError(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (pending) return;
    if (!next) reset();
    onOpenChange(next);
  };

  const body = () =>
    enabling ? { salonId: row.id, enabled: true, acceptedOn, reason } : { salonId: row.id, enabled: false, reason };

  const goToConfirm = () => {
    // Tylko pola formularza; identyfikator salonu sprawdza trasa.
    const parsed = enabling
      ? pilotEnableFieldsSchema(new Date()).safeParse({ acceptedOn, reason })
      : pilotDisableFieldsSchema.safeParse({ reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? GENERIC_ERROR);
      return;
    }
    setError(null);
    setStep("confirm");
  };

  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      const res = await mutationFetch("/api/admin/salon-pilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body()),
      });
      const data = await readJson(res);
      if (res.ok && data?.success === true && data.data) {
        onChanged(data.data);
        toast.success(
          enabling
            ? `${row.name}: pilotaż do ${formatIso(data.data.pilotEndsAt)}`
            : `${row.name}: pilotaż wyłączony`
        );
        reset();
        onOpenChange(false);
        return;
      }
      const detail = data?.details ? Object.values(data.details)[0] : undefined;
      setError(detail ?? (typeof data?.error === "string" ? data.error : GENERIC_ERROR));
      setStep("form");
    } catch {
      setError(GENERIC_ERROR);
      setStep("form");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{enabling ? "Włącz pilotaż" : "Wyłącz pilotaż"}</DialogTitle>
          <DialogDescription>
            {enabling
              ? `${row.name}. Plan Pro z pełnym AI przez ${PILOT_DURATION_MONTHS} miesiące, do ${formatDay(lastDay)} (włącznie). Okres próbny trwa co najmniej do tego dnia. Włącz dopiero po akceptacji warunków przez salon.`
              : `${row.name}. Pilotaż do ${formatIso(row.pilotEndsAt)}. Po wyłączeniu pilotaż kończy się od razu, a salon wraca do zwykłego okresu próbnego (tanie AI); okres próbny się nie skraca. Pilotaż przysługuje raz: po wyłączeniu nie da się go włączyć ponownie.`}
          </DialogDescription>
        </DialogHeader>

        {step === "form" ? (
          <div className="flex flex-col gap-4">
            {enabling && (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`pilot-accepted-${row.id}`}>Dzień akceptacji warunków przez salon (e-mail)</Label>
                <Input
                  id={`pilot-accepted-${row.id}`}
                  type="date"
                  min={bounds.min}
                  max={bounds.max}
                  value={acceptedOn}
                  onChange={(e) => setAcceptedOn(e.target.value)}
                />
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor={`pilot-reason-${row.id}`}>Powód</Label>
              <Textarea
                id={`pilot-reason-${row.id}`}
                maxLength={TRIAL_EXTENSION_REASON_MAX}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={enabling ? "np. pilotaż: akceptacja warunków w odpowiedzi na zaproszenie" : "np. salon zrezygnował z pilotażu"}
              />
              <p className="text-xs text-muted-foreground">Bez danych osobowych: bez imion, adresów e-mail i telefonów.</p>
            </div>
          </div>
        ) : (
          <p className="text-sm" data-testid="salon-pilot-summary">
            {enabling
              ? `Włączyć pilotaż salonu ${row.name} do ${formatDay(lastDay)} (akceptacja warunków: ${formatDay(acceptedOn)})?`
              : `Wyłączyć pilotaż salonu ${row.name}?`}
          </p>
        )}

        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        <DialogFooter>
          {step === "form" ? (
            <>
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                Anuluj
              </Button>
              <Button onClick={goToConfirm}>Dalej</Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={pending} onClick={() => setStep("form")}>
                Wróć
              </Button>
              <Button disabled={pending} onClick={() => void submit()}>
                {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {enabling ? "Potwierdź włączenie" : "Potwierdź wyłączenie"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
