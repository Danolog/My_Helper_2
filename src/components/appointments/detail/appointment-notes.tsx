"use client";

import { useState } from "react";
import { FileText, Pencil, Save, X, Sparkles, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { AI_ACCESS_REQUIRED_MESSAGE, aiDenialMessage } from "@/lib/ai/access-message";
import { mutationFetch } from "@/lib/api-client";
import { PLAN_UPGRADE_REQUIRED_CODE } from "@/lib/plan-access";
import {
  VisitSummaryAvailabilityNote,
  VisitSummaryOwnerOnlyNote,
  useVisitSummaryAvailability,
  visitSummaryDisabledMessage,
} from "../visit-summary-availability";
import type { AppointmentDetail } from "./types";

interface AISummary {
  keyPoints: string[];
  productRecommendations: string[];
  followUpTiming: string;
  fullSummary: string;
}

interface AppointmentNotesProps {
  appointment: AppointmentDetail;
  /** Called after notes are saved so the parent can refetch appointment data. */
  onNotesSaved: () => void;
}

export function AppointmentNotes({
  appointment,
  onNotesSaved,
}: AppointmentNotesProps) {
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesValue, setNotesValue] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  const [aiSummary, setAiSummary] = useState<AISummary | null>(null);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  // Opcję salonu czytamy tylko dla zakończonej wizyty — tylko tam jest przycisk.
  // Recepcja i pracownik przycisku nie mają i opcji nie czytają.
  const summaryAvailability = useVisitSummaryAvailability(appointment.status === "completed");

  const handleGenerateSummary = async () => {
    if (!summaryAvailability.canGenerate) return;
    setGeneratingSummary(true);
    try {
      // mutationFetch dokłada x-csrf-token — bez niego proxy odrzuca POST (403 CSRF_MISSING).
      const res = await mutationFetch("/api/ai/appointments/auto-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: appointment.id }),
      });
      const data = await res.json();
      const disabledMessage = visitSummaryDisabledMessage(data);
      if (data.success && data.summary) {
        setAiSummary(data.summary);
      } else if (disabledMessage) {
        // Opcję wyłączono po otwarciu strony: tekst serwera, przycisk nieaktywny.
        summaryAvailability.markDisabled();
        toast.error(disabledMessage);
      } else if (data.code === PLAN_UPGRADE_REQUIRED_CODE) {
        // Tekst serwera: brak subskrypcji albo funkcja spoza planu to różne
        // komunikaty tego samego kodu; własny tekst tylko, gdy serwer go nie podał.
        toast.error(aiDenialMessage(data, AI_ACCESS_REQUIRED_MESSAGE));
      } else {
        toast.error(aiDenialMessage(data, "Nie udało się wygenerować podsumowania"));
      }
    } catch {
      toast.error("Błąd podczas generowania podsumowania AI");
    } finally {
      setGeneratingSummary(false);
    }
  };

  const handleStartEditingNotes = () => {
    setNotesValue(appointment.notes || "");
    setEditingNotes(true);
  };

  const handleCancelEditingNotes = () => {
    setEditingNotes(false);
    setNotesValue("");
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      const res = await mutationFetch(`/api/appointments/${appointment.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: notesValue.trim() || null }),
      });
      const data = await res.json();
      if (data.success) {
        toast.success("Notatki zostały zapisane");
        setEditingNotes(false);
        onNotesSaved();
      } else {
        toast.error(data.error || "Nie udało się zapisać notatek");
      }
    } catch {
      toast.error("Błąd podczas zapisywania notatek");
    } finally {
      setSavingNotes(false);
    }
  };

  return (
    <Card className="mb-6" data-testid="notes-card">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            <CardTitle className="text-lg">Notatki wewnetrzne</CardTitle>
          </div>
          {!editingNotes && appointment.status !== "cancelled" && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleStartEditingNotes}
              data-testid="edit-notes-btn"
            >
              <Pencil className="h-4 w-4 mr-1" />
              {appointment.notes ? "Edytuj" : "Dodaj notatke"}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {editingNotes ? (
          <div className="space-y-3">
            <Textarea
              value={notesValue}
              onChange={(e) => setNotesValue(e.target.value)}
              placeholder="Dodaj notatki wewnętrzne dla personelu (np. preferencje klienta, szczegóły zabiegu, uwagi)..."
              className="min-h-[120px]"
              data-testid="notes-textarea"
              autoFocus
            />
            <div className="flex items-center gap-2 justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={handleCancelEditingNotes}
                disabled={savingNotes}
                data-testid="cancel-notes-btn"
              >
                <X className="h-4 w-4 mr-1" />
                Anuluj
              </Button>
              <Button
                size="sm"
                onClick={handleSaveNotes}
                disabled={savingNotes}
                data-testid="save-notes-btn"
              >
                <Save className="h-4 w-4 mr-1" />
                {savingNotes ? "Zapisywanie..." : "Zapisz notatki"}
              </Button>
            </div>
          </div>
        ) : appointment.notes ? (
          <p className="text-sm whitespace-pre-wrap" data-testid="notes-content">
            {appointment.notes}
          </p>
        ) : (
          <div className="text-center py-6" data-testid="no-notes">
            <FileText className="h-10 w-10 mx-auto mb-3 text-muted-foreground/50" />
            <p className="text-muted-foreground">Brak notatek wewnetrznych</p>
            <p className="text-sm text-muted-foreground mt-1">
              Dodaj notatki widoczne dla calego personelu
            </p>
          </div>
        )}

        {/* AI Summary section */}
        {appointment.status === "completed" && (
          <div className="mt-4 pt-4 border-t" data-testid="ai-summary-section">
            {summaryAvailability.ownerOnly ? (
              <VisitSummaryOwnerOnlyNote />
            ) : aiSummary ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-primary" />
                    <span className="font-semibold text-sm">Podsumowanie AI</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleGenerateSummary}
                      disabled={generatingSummary || !summaryAvailability.canGenerate}
                      data-testid="regenerate-ai-summary-btn"
                    >
                      <Sparkles className="h-3 w-3 mr-1" />
                      Generuj ponownie
                    </Button>
                  </div>
                </div>
                <VisitSummaryAvailabilityNote state={summaryAvailability.state} />

                <p className="text-sm text-muted-foreground">
                  {aiSummary.fullSummary}
                </p>

                {aiSummary.keyPoints.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-1">Kluczowe punkty:</p>
                    <ul className="text-sm space-y-1">
                      {aiSummary.keyPoints.map((point, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <span className="text-primary mt-0.5 shrink-0">•</span>
                          <span>{point}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {aiSummary.productRecommendations.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-1">Rekomendacje produktów:</p>
                    <ul className="text-sm space-y-1">
                      {aiSummary.productRecommendations.map((rec, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <span className="text-primary mt-0.5 shrink-0">•</span>
                          <span>{rec}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <p className="text-xs text-muted-foreground">
                  <span className="font-medium">Następna wizyta:</span> {aiSummary.followUpTiming}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleGenerateSummary}
                  disabled={generatingSummary || !summaryAvailability.canGenerate}
                  className="w-full"
                  data-testid="generate-ai-summary-btn"
                >
                  {generatingSummary ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Generowanie podsumowania...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4 mr-2" />
                      Generuj podsumowanie AI
                    </>
                  )}
                </Button>
                <VisitSummaryAvailabilityNote state={summaryAvailability.state} />
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
