"use client";

import { useCallback, useEffect, useState } from "react";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { PhotoConsentRequestButton } from "@/components/visit-photos/photo-consent-request-button";
import { mutationFetch } from "@/lib/api-client";
import { PHOTO_UPLOAD_STATEMENTS, PHOTO_UPLOAD_STATEMENTS_VERSION } from "@/lib/visit-photos/staff-statements";

/** Górna granica pliku po stronie przeglądarki — ta sama co na serwerze (10 MB). */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = "image/jpeg,image/png,image/webp";
const HEIC_PATTERN = /\.(heic|heif)$/i;

export const VISIT_PHOTO_TEXTS = {
  title: "Zdjęcia pracy",
  add: "Zdjęcie pracy",
  privacy:
    "Zdjęcie widzi tylko personel salonu. Bez zgody klientki zostanie usunięte automatycznie po 30 dniach.",
  // Oświadczenia personelu: treść z numerem wersji w jednym miejscu (wersja idzie z formularzem).
  basis: PHOTO_UPLOAD_STATEMENTS.basis,
  noHealth: PHOTO_UPLOAD_STATEMENTS.noHealth,
  submit: "Dodaj zdjęcie",
  cancel: "Anuluj",
  pending: "Czeka na zgodę klientki",
  added: "Zdjęcie dodane",
  deleted: "Zdjęcie usunięte",
  remove: "Usuń zdjęcie",
  heic:
    "Plik HEIC z iPhone'a nie jest obsługiwany. Wybierz zdjęcie przez „Wybierz plik” z galerii telefonu — telefon zapisze je jako JPEG.",
  tooLarge: "Plik jest za duży (najwyżej 10 MB).",
  uploadFailed: "Nie udało się dodać zdjęcia",
  deleteFailed: "Nie udało się usunąć zdjęcia",
} as const;

const STATUS_LABELS: Record<string, string> = {
  czeka_na_zgode: VISIT_PHOTO_TEXTS.pending,
};

interface VisitPhotoSummary {
  id: string;
  status: string;
  createdAt: string;
}

interface VisitPhotoCardProps {
  appointment: { id: string; status: string };
}

/** Plik z iPhone'a w formacie HEIC: typ z przeglądarki albo rozszerzenie nazwy. */
function isHeic(file: File): boolean {
  return file.type === "image/heic" || file.type === "image/heif" || HEIC_PATTERN.test(file.name);
}

/** Komunikat błędu z odpowiedzi; odpowiedź nie musi być JSON-em (np. 502 z proxy). */
async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" && body.error ? body.error : fallback;
  } catch {
    return fallback;
  }
}

/**
 * „Zdjęcie pracy” w szczegółach zakończonej wizyty (autopilot A4a).
 *
 * Karta pyta `GET /api/appointments/[id]/visit-photos`; 404 (flaga
 * `VISIT_PHOTOS_ENABLED` wyłączona, wizyta niedostępna) ukrywa ją w całości.
 * Wgranie wymaga obu oświadczeń personelu (podstawa zrobienia zdjęcia, brak
 * treści o zdrowiu) — serwer sprawdza je ponownie. Miniatury idą przez
 * `/api/visit-photos/[id]`, która sprawdza uprawnienia przy każdym odczycie.
 * Usuwanie: tylko właściciel (jak trasa DELETE). Przy zdjęciu czekającym na zgodę —
 * „Poproś o zgodę e-mailem” (`PhotoConsentRequestButton`).
 */
export function VisitPhotoCard({ appointment }: VisitPhotoCardProps) {
  const role = useSalonRole();
  const completed = appointment.status === "completed";
  const [photos, setPhotos] = useState<VisitPhotoSummary[] | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [basisConfirmed, setBasisConfirmed] = useState(false);
  const [noHealthData, setNoHealthData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadPhotos = useCallback(
    async (signal: AbortSignal | null = null) => {
      try {
        const res = await fetch(`/api/appointments/${appointment.id}/visit-photos`, { signal });
        if (!res.ok) {
          setPhotos(null);
          return;
        }
        const body = (await res.json()) as { data?: { photos?: VisitPhotoSummary[] } };
        setPhotos(body.data?.photos ?? []);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setPhotos(null);
      }
    },
    [appointment.id]
  );

  useEffect(() => {
    if (!completed) return;
    const controller = new AbortController();
    void loadPhotos(controller.signal);
    return () => controller.abort();
  }, [completed, loadPhotos]);

  if (!completed || photos === null) return null;

  const resetForm = () => {
    setFormOpen(false);
    setFile(null);
    setFileError(null);
    setBasisConfirmed(false);
    setNoHealthData(false);
  };

  const handleFile = (picked: File | null) => {
    setFile(null);
    setFileError(null);
    if (!picked) return;
    if (isHeic(picked)) return setFileError(VISIT_PHOTO_TEXTS.heic);
    if (picked.size > MAX_FILE_BYTES) return setFileError(VISIT_PHOTO_TEXTS.tooLarge);
    setFile(picked);
  };

  const canSubmit = Boolean(file) && basisConfirmed && noHealthData && !busy;

  const handleSubmit = async () => {
    if (!file || !canSubmit) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("basisConfirmed", "true");
      form.append("noHealthData", "true");
      form.append("statementsVersion", PHOTO_UPLOAD_STATEMENTS_VERSION);
      const res = await mutationFetch(`/api/appointments/${appointment.id}/visit-photos`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        toast.error(await readError(res, VISIT_PHOTO_TEXTS.uploadFailed));
        return;
      }
      toast.success(VISIT_PHOTO_TEXTS.added);
      resetForm();
      await loadPhotos();
    } catch {
      toast.error(VISIT_PHOTO_TEXTS.uploadFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (photoId: string) => {
    setDeletingId(photoId);
    try {
      const res = await mutationFetch(`/api/visit-photos/${photoId}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error(await readError(res, VISIT_PHOTO_TEXTS.deleteFailed));
        return;
      }
      toast.success(VISIT_PHOTO_TEXTS.deleted);
      await loadPhotos();
    } catch {
      toast.error(VISIT_PHOTO_TEXTS.deleteFailed);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Card className="mb-6" data-testid="visit-photo-card">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Camera className="h-5 w-5" aria-hidden="true" />
          {VISIT_PHOTO_TEXTS.title}
        </CardTitle>
        {!formOpen && (
          <Button variant="outline" size="sm" onClick={() => setFormOpen(true)} data-testid="visit-photo-add-btn">
            <Camera className="h-4 w-4 mr-1" aria-hidden="true" />
            {VISIT_PHOTO_TEXTS.add}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{VISIT_PHOTO_TEXTS.privacy}</p>

        {photos.length > 0 && (
          <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {photos.map((photo, index) => (
              <li key={photo.id} className="space-y-1">
                {/* Bajty z trasy z kontrolą uprawnień, bez optymalizacji next/image (cache publiczny). */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/visit-photos/${photo.id}`}
                  alt={`Zdjęcie pracy ${index + 1}`}
                  className="aspect-square w-full rounded-md object-cover border"
                />
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs text-muted-foreground">{STATUS_LABELS[photo.status] ?? photo.status}</span>
                  {role === "owner" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={VISIT_PHOTO_TEXTS.remove}
                      disabled={deletingId === photo.id}
                      onClick={() => void handleDelete(photo.id)}
                    >
                      {deletingId === photo.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      )}
                    </Button>
                  )}
                </div>
                {/* Prośba o zgodę tylko dla zdjęcia bez decyzji klientki (trasa i tak odrzuca inne: 409). */}
                {photo.status === "czeka_na_zgode" && <PhotoConsentRequestButton photoId={photo.id} />}
              </li>
            ))}
          </ul>
        )}

        {formOpen && (
          <div className="space-y-3 rounded-md border p-3" data-testid="visit-photo-form">
            <div className="space-y-1">
              <Label htmlFor="visit-photo-file">Plik zdjęcia (JPEG, PNG, WebP, do 10 MB)</Label>
              <input
                id="visit-photo-file"
                type="file"
                accept={ACCEPTED_TYPES}
                className="block w-full text-sm"
                onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
              />
              {fileError && (
                <p role="alert" className="text-sm text-destructive">
                  {fileError}
                </p>
              )}
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="visit-photo-basis"
                checked={basisConfirmed}
                onCheckedChange={(value) => setBasisConfirmed(value === true)}
              />
              <Label htmlFor="visit-photo-basis" className="font-normal leading-snug">
                {VISIT_PHOTO_TEXTS.basis}
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="visit-photo-health"
                checked={noHealthData}
                onCheckedChange={(value) => setNoHealthData(value === true)}
              />
              <Label htmlFor="visit-photo-health" className="font-normal leading-snug">
                {VISIT_PHOTO_TEXTS.noHealth}
              </Label>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={resetForm} disabled={busy}>
                {VISIT_PHOTO_TEXTS.cancel}
              </Button>
              <Button size="sm" onClick={() => void handleSubmit()} disabled={!canSubmit} aria-busy={busy}>
                {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" aria-hidden="true" />}
                {VISIT_PHOTO_TEXTS.submit}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
