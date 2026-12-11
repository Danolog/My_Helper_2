"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { mutationFetch } from "@/lib/api-client";
import { isDemoSalon } from "@/lib/demo-salon";
import { isPilotRunning, isTrialRunning } from "@/lib/subscription-predicates";
import { ExtendTrialDialog, canExtendTrial } from "./extend-trial-dialog";
import { SalonPilotDialog, canChangePilot } from "./salon-pilot-dialog";

/** Wiersz tabeli — pozycja `GET /api/admin/salon-plans` po JSON (data jako napis ISO). */
export interface SalonPlanRow {
  id: string;
  name: string;
  slug: string | null;
  plan: "basic" | "pro" | null;
  status: string | null;
  trialEndsAt: string | null;
  hasStripe: boolean;
  hasScheduledChange: boolean;
  /** Koniec pilotażu (ISO); null = bez oznaczenia; data minęła = pilotaż zakończony (termin albo wyłączenie). */
  pilotEndsAt: string | null;
}

const STATUS_LABELS: Record<string, string> = {
  trialing: "Okres próbny",
  active: "Aktywna",
};

const PLAN_LABELS = { basic: "Basic", pro: "Pro" } as const;

const GENERIC_ERROR = "Nie udało się zmienić planu";

/** Powód blokady dla salonu demonstracyjnego (trasa odpowiada wtedy 409 DEMO_SALON). */
export const DEMO_SALON_PLAN_LOCKED = "Salon demonstracyjny: plan stały";

/**
 * Powód, dla którego przełącznik jest wyłączony, albo null. Te same warunki
 * co w trasie (409/404) — interfejs nie proponuje zmiany, którą trasa odrzuci.
 */
export function disabledReason(row: SalonPlanRow): string | null {
  if (isDemoSalon(row.id)) return DEMO_SALON_PLAN_LOCKED;
  if (row.plan === null) return "Brak bieżącej subskrypcji";
  if (row.hasStripe) return "Subskrypcja płatna przez Stripe, plan zmienia się tam";
  return null;
}

/**
 * Okres próbny po terminie: wiersz `trialing` jest nadal bieżący (trasa zmieni
 * plan), ale odczyt dostępu daje mu tylko podgląd, więc plan Pro nie otworzy
 * funkcji Pro. Ekran mówi to wprost, zamiast pokazywać zwykły „Okres próbny”.
 * Reguła jest ta sama co w dostępie salonu (`isTrialRunning`): brak daty,
 * data nieprawidłowa albo „dokładnie teraz” = okres nie trwa.
 */
export function isTrialExpired(row: SalonPlanRow, now: number = Date.now()): boolean {
  if (row.status !== "trialing") return false;
  return !isTrialRunning(row.trialEndsAt, new Date(now));
}

/**
 * Opis pilotażu w tabeli: „—” bez oznaczenia, „do dd.mm.rrrr” w trakcie,
 * „zakończony dd.mm.rrrr” po terminie albo po wyłączeniu (data końca zostaje).
 * Termin jak w dostępie salonu (`isPilotRunning`): „dokładnie teraz” = koniec.
 */
export function pilotLabel(row: SalonPlanRow, now: number = Date.now()): string {
  if (!row.pilotEndsAt) return "—";
  const day = formatDate(row.pilotEndsAt);
  return isPilotRunning(row.pilotEndsAt, new Date(now)) ? `do ${day}` : `zakończony ${day}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

interface ChangeResponse {
  success?: boolean;
  data?: SalonPlanRow;
  error?: unknown;
}

async function readJson(res: Response): Promise<ChangeResponse | null> {
  try {
    return (await res.json()) as ChangeResponse;
  } catch {
    return null;
  }
}

/** Tabela salonów z przełącznikiem Basic/Pro (tylko administrator platformy). */
export function SalonPlansTable({ initialRows }: { initialRows: SalonPlanRow[] }) {
  const [rows, setRows] = useState(initialRows);
  // Salon, którego zmiana jest w toku — przycisk wyłączony do odpowiedzi (bez podwójnego wysłania).
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Salon, dla którego jest otwarte okno przedłużenia okresu próbnego.
  const [extendId, setExtendId] = useState<string | null>(null);
  const extendRow = rows.find((r) => r.id === extendId) ?? null;
  // Salon, dla którego jest otwarte okno pilotażu.
  const [pilotId, setPilotId] = useState<string | null>(null);
  const pilotRow = rows.find((r) => r.id === pilotId) ?? null;
  const replaceRow = (updated: SalonPlanRow) => setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));

  const changePlan = async (row: SalonPlanRow, target: "basic" | "pro") => {
    if (pendingId) return;
    setPendingId(row.id);
    try {
      const res = await mutationFetch("/api/admin/salon-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ salonId: row.id, plan: target }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success === true && data.data) {
        const updated = data.data;
        setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        // Zmiana planu przechodzi, ale po terminie próby odczyt dostępu i tak
        // zostawia podgląd — komunikat mówi to od razu, przycisk zostaje dostępny.
        const expiredNote = isTrialExpired(row) ? ", okres próbny wygasł, funkcje Pro pozostaną zamknięte" : "";
        toast.success(`${row.name}: plan ${PLAN_LABELS[target]}${expiredNote}`);
        return;
      }
      toast.error(typeof data?.error === "string" ? data.error : GENERIC_ERROR);
    } catch {
      toast.error(GENERIC_ERROR);
    } finally {
      setPendingId(null);
    }
  };

  if (rows.length === 0) {
    return <p className="text-muted-foreground">Brak salonów.</p>;
  }

  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left">
          <tr>
            <th className="px-4 py-3 font-medium">Salon</th>
            <th className="px-4 py-3 font-medium">Plan</th>
            <th className="px-4 py-3 font-medium">Status</th>
            <th className="px-4 py-3 font-medium">Koniec okresu próbnego</th>
            <th className="px-4 py-3 font-medium">Pilotaż</th>
            <th className="px-4 py-3 font-medium">Zmiana</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const reason = disabledReason(row);
            const target = row.plan === "pro" ? "basic" : "pro";
            const pending = pendingId === row.id;
            return (
              <tr key={row.id} className="border-t" data-testid={`salon-plan-row-${row.id}`}>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2 font-medium">
                    {row.name}
                    {isDemoSalon(row.id) && <Badge variant="outline">Demo</Badge>}
                  </div>
                  {row.slug && <div className="text-xs text-muted-foreground">/s/{row.slug}</div>}
                </td>
                <td className="px-4 py-3">
                  {row.plan ? (
                    <Badge variant={row.plan === "pro" ? "default" : "secondary"}>{PLAN_LABELS[row.plan]}</Badge>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-3">
                  {isTrialExpired(row) ? (
                    <div className="flex flex-col gap-1">
                      <span>Okres próbny wygasł</span>
                      <span className="text-xs text-muted-foreground">plan nie da dostępu do funkcji Pro</span>
                    </div>
                  ) : row.status ? (
                    (STATUS_LABELS[row.status] ?? row.status)
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-col items-start gap-1">
                    {formatDate(row.trialEndsAt)}
                    {canExtendTrial(row) && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setExtendId(row.id)}>
                        Przedłuż
                      </Button>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-col items-start gap-1" data-testid={`salon-pilot-${row.id}`}>
                    {pilotLabel(row)}
                    {row.pilotEndsAt !== null && !isPilotRunning(row.pilotEndsAt, new Date()) && (
                      <span className="text-xs text-muted-foreground">wykorzystany, przysługuje raz</span>
                    )}
                    {canChangePilot(row) && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setPilotId(row.id)}>
                        {row.pilotEndsAt ? "Wyłącz" : "Włącz"}
                      </Button>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-col items-start gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={reason !== null || pendingId !== null}
                      onClick={() => void changePlan(row, target)}
                    >
                      {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {target === "pro" ? "Ustaw Pro" : "Ustaw Basic"}
                    </Button>
                    {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {extendRow && (
        <ExtendTrialDialog
          row={extendRow}
          open
          onOpenChange={(open) => {
            if (!open) setExtendId(null);
          }}
          onExtended={replaceRow}
        />
      )}
      {pilotRow && (
        <SalonPilotDialog
          row={pilotRow}
          open
          onOpenChange={(open) => {
            if (!open) setPilotId(null);
          }}
          onChanged={replaceRow}
        />
      )}
    </div>
  );
}
