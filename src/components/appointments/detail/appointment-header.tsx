"use client";

import {
  ArrowLeft,
  Pencil,
  CheckCircle,
  Ban,
  FileText,
} from "lucide-react";
import { useModuleEnabled } from "@/components/dashboard/modules-provider";
import { Button } from "@/components/ui/button";
import { NO_SHOW_STATUS } from "@/lib/no-show";
import type { AppointmentDetail, InvoiceData } from "./types";

interface AppointmentHeaderProps {
  appointment: AppointmentDetail;
  invoice: InvoiceData | null;
  onBack: () => void;
  onEdit: () => void;
  onComplete: () => void;
  /** Gdy podane, wizyta zaplanowana/potwierdzona ma widoczny przycisk „Odwołaj wizytę”. */
  onCancel?: () => void;
  onInvoiceAction: () => void;
}

export function AppointmentHeader({
  appointment,
  invoice,
  onBack,
  onEdit,
  onComplete,
  onCancel,
  onInvoiceAction,
}: AppointmentHeaderProps) {
  const startDate = new Date(appointment.startTime);
  const isActive = appointment.status !== "completed" && appointment.status !== "cancelled";
  const isCompleted = appointment.status === "completed";
  // „Nie przyszedł”: zakończenie i tak skończyłoby się 409 — najpierw cofnięcie
  // oznaczenia (przycisk cofnięcia jest w szczegółach wizyty).
  const canComplete = isActive && appointment.status !== NO_SHOW_STATUS;
  const canCancel =
    !!onCancel &&
    (appointment.status === "scheduled" || appointment.status === "confirmed");
  // Faktury to moduł z rejestru (src/lib/features.ts) — wyłączony albo
  // zamrożony chowa przyciski faktury.
  const invoicesEnabled = useModuleEnabled("invoices");

  return (
    <div className="flex items-center gap-4 mb-6">
      <Button
        variant="outline"
        size="icon"
        onClick={onBack}
        data-testid="back-btn"
      >
        <ArrowLeft className="h-4 w-4" />
      </Button>
      <div className="flex-1">
        <h1 className="text-2xl font-bold" data-testid="appointment-title">
          Szczegóły wizyty
        </h1>
        <p className="text-muted-foreground text-sm">
          {appointment.service?.name || "Wizyta"} -{" "}
          {startDate.toLocaleDateString("pl-PL", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </p>
      </div>
      {isActive && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={onEdit}
            data-testid="edit-appointment-btn"
          >
            <Pencil className="h-4 w-4 mr-2" />
            Edytuj
          </Button>
          {canCancel && (
            <Button
              variant="destructive"
              className="min-h-11 min-w-11"
              onClick={onCancel}
              aria-label={`Odwołaj wizytę ${startDate.toLocaleDateString("pl-PL", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}`}
              data-testid="cancel-appointment-btn"
            >
              <Ban className="h-4 w-4 mr-2" aria-hidden="true" />
              Odwołaj wizytę
            </Button>
          )}
          {canComplete && (
            <Button
              onClick={onComplete}
              data-testid="complete-appointment-btn"
            >
              <CheckCircle className="h-4 w-4 mr-2" />
              Zakończ wizytę
            </Button>
          )}
        </div>
      )}
      {isCompleted && (
        <div className="flex items-center gap-2">
          {invoicesEnabled &&
            (invoice ? (
              <Button
                variant="outline"
                onClick={onInvoiceAction}
                data-testid="view-invoice-btn"
              >
                <FileText className="h-4 w-4 mr-2" />
                Podglad faktury
              </Button>
            ) : (
              <Button
                variant="outline"
                onClick={onInvoiceAction}
                data-testid="generate-invoice-btn"
              >
                <FileText className="h-4 w-4 mr-2" />
                Generuj fakture
              </Button>
            ))}
        </div>
      )}
    </div>
  );
}
