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
  TRIAL_EXTENSION_MAX_DAYS,
  TRIAL_EXTENSION_REASON_MAX,
  adminTrialExtensionSchema,
  trialEndsAtForDay,
  trialExtensionDayBounds,
} from "@/lib/admin-trial-extension";
import { mutationFetch } from "@/lib/api-client";
import { isDemoSalon } from "@/lib/demo-salon";
import type { SalonPlanRow } from "./salon-plans-table";

const GENERIC_ERROR = "Nie udało się przedłużyć okresu próbnego";

/**
 * Czy wiersz pokazuje akcję przedłużenia. Te same warunki co w trasie
 * `POST /api/admin/salon-trial` (409): tylko `trialing`, bez Stripe, bez salonu demo.
 * Okres zakończony bez zakupu też (wiersz zostaje `trialing`).
 */
export function canExtendTrial(row: SalonPlanRow): boolean {
  return row.status === "trialing" && !row.hasStripe && !isDemoSalon(row.id);
}

function formatDay(dayKey: string): string {
  const [y, m, d] = dayKey.split("-");
  return `${d}.${m}.${y}`;
}

function formatIso(iso: string | null): string {
  if (!iso) return "brak daty";
  return new Date(iso).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

interface ExtendResponse {
  success?: boolean;
  data?: SalonPlanRow;
  error?: unknown;
  details?: Record<string, string>;
}

async function readJson(res: Response): Promise<ExtendResponse | null> {
  try {
    return (await res.json()) as ExtendResponse;
  } catch {
    return null;
  }
}

/**
 * Okno „Przedłuż okres próbny”: data (ostatni dzień, włącznie), powód bez
 * danych osobowych, potem drugi krok z podsumowaniem i potwierdzeniem.
 */
export function ExtendTrialDialog({
  row,
  open,
  onOpenChange,
  onExtended,
}: {
  row: SalonPlanRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExtended: (updated: SalonPlanRow) => void;
}) {
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const bounds = trialExtensionDayBounds(new Date());

  const reset = () => {
    setDay("");
    setReason("");
    setStep("form");
    setError(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (pending) return;
    if (!next) reset();
    onOpenChange(next);
  };

  const goToConfirm = () => {
    // Tylko pola formularza; identyfikator salonu sprawdza trasa.
    const parsed = adminTrialExtensionSchema(new Date())
      .pick({ trialEndsOn: true, reason: true })
      .safeParse({ trialEndsOn: day, reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? GENERIC_ERROR);
      return;
    }
    if (row.trialEndsAt && trialEndsAtForDay(day).getTime() <= new Date(row.trialEndsAt).getTime()) {
      setError("Nowa data musi być późniejsza niż obecny koniec okresu próbnego");
      return;
    }
    setError(null);
    setStep("confirm");
  };

  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      const res = await mutationFetch("/api/admin/salon-trial", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ salonId: row.id, trialEndsOn: day, reason }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success === true && data.data) {
        onExtended(data.data);
        toast.success(`${row.name}: okres próbny do ${formatDay(day)}`);
        reset();
        onOpenChange(false);
        return;
      }
      const detail = data?.details ? Object.values(data.details)[0] : undefined;
      const message = detail ?? (typeof data?.error === "string" ? data.error : GENERIC_ERROR);
      setError(message);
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
          <DialogTitle>Przedłuż okres próbny</DialogTitle>
          <DialogDescription>
            {row.name}. Obecny koniec: {formatIso(row.trialEndsAt)}. Najdalej {TRIAL_EXTENSION_MAX_DAYS} dni od dziś.
            Po nowej dacie salon przejdzie w tryb tylko do odczytu, bez żadnej opłaty.
          </DialogDescription>
        </DialogHeader>

        {step === "form" ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`trial-day-${row.id}`}>Ostatni dzień okresu próbnego</Label>
              <Input
                id={`trial-day-${row.id}`}
                type="date"
                min={bounds.min}
                max={bounds.max}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`trial-reason-${row.id}`}>Powód</Label>
              <Textarea
                id={`trial-reason-${row.id}`}
                maxLength={TRIAL_EXTENSION_REASON_MAX}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="np. beta: porozumienie e-mailem, 60 dni bezpłatnie"
              />
              <p className="text-xs text-muted-foreground">Bez danych osobowych: bez imion, adresów e-mail i telefonów.</p>
            </div>
          </div>
        ) : (
          <p className="text-sm" data-testid="extend-trial-summary">
            Przedłużyć okres próbny salonu {row.name} z {formatIso(row.trialEndsAt)} do {formatDay(day)} (włącznie)?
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
                Potwierdź przedłużenie
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
