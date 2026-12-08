"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Download, ImagePlus, Loader2, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mutationFetch } from "@/lib/api-client";

/** Teksty kolejki w jednym miejscu (testy komponentu sprawdzają je po stałej). */
export const PUBLICATION_QUEUE_TEXTS = {
  title: "Gotowe do publikacji",
  intro:
    "Zdjęcia pracy ze zgodą na publikację. Skopiuj opis, pobierz zdjęcie i wklej post na Instagramie albo Facebooku.",
  empty: "Na razie nie ma zdjęć ze zgodą na publikację.",
  captionLabel: "Opis posta",
  copy: "Kopiuj opis",
  copied: "Opis skopiowany",
  copyFailed: "Nie udało się skopiować opisu. Zaznacz tekst i skopiuj go ręcznie.",
  ai: "Napisz z AI",
  aiFailed: "Nie udało się napisać opisu z AI",
  download: "Pobierz zdjęcie",
  markPublished: "Oznacz jako opublikowane",
  markedPublished: "Zapisano publikację",
  markFailed: "Nie udało się zapisać publikacji",
  addToGallery: "Dodaj do galerii salonu",
  addedToGallery: "Zdjęcie dodane do galerii salonu",
  addFailed: "Nie udało się dodać zdjęcia do galerii",
  inGallery: "W galerii salonu",
  publishedOn: "Opublikowane",
  galleryOnly: "Zgoda tylko na galerię salonu (bez mediów społecznościowych).",
  noService: "Zdjęcie pracy",
} as const;

export interface PublicationQueueItemView {
  id: string;
  createdAt: string;
  serviceName: string | null;
  social: boolean;
  gallery: boolean;
  inGallery: boolean;
  caption: string | null;
  captionSource: "szablon" | "ai" | null;
  sharedAt: string | null;
  templateCaption: string;
}

type CaptionSource = "szablon" | "ai";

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
 * Lista kolejki z trasy. null = kolejki nie pokazujemy (flaga, rola, błąd);
 * undefined = żądanie przerwane (komponent odmontowany).
 */
async function fetchQueue(signal: AbortSignal | null): Promise<PublicationQueueItemView[] | null | undefined> {
  try {
    const res = await fetch("/api/visit-photos/queue", { signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { items?: PublicationQueueItemView[] } };
    return body.data?.items ?? [];
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return undefined;
    return null;
  }
}

interface PublicationQueueProps {
  /** Po dodaniu zdjęcia do galerii (odświeżenie listy galerii na stronie). */
  onGalleryChanged?: () => void;
}

/**
 * Kolejka „Gotowe do publikacji” (autopilot A5) na stronie galerii, tylko dla właściciela.
 * Pyta `GET /api/visit-photos/queue`; każda odpowiedź inna niż 200 (flaga wyłączona, inna rola)
 * ukrywa kolejkę w całości. Publikacja jest ręczna: aplikacja nie łączy się z Meta.
 */
export function PublicationQueue({ onGalleryChanged }: PublicationQueueProps) {
  const [items, setItems] = useState<PublicationQueueItemView[] | null>(null);

  const reload = useCallback(async () => {
    const next = await fetchQueue(null);
    if (next !== undefined) setItems(next);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchQueue(controller.signal).then((next) => {
      if (next !== undefined) setItems(next);
    });
    return () => controller.abort();
  }, []);

  if (items === null) return null;

  return (
    <Card className="mb-6" data-testid="publication-queue">
      <CardHeader>
        <CardTitle className="text-lg">{PUBLICATION_QUEUE_TEXTS.title}</CardTitle>
        <p className="text-sm text-muted-foreground">{PUBLICATION_QUEUE_TEXTS.intro}</p>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{PUBLICATION_QUEUE_TEXTS.empty}</p>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {items.map((item) => (
              <PublicationQueueEntry
                key={item.id}
                item={item}
                onChanged={async (galleryChanged) => {
                  await reload();
                  if (galleryChanged) onGalleryChanged?.();
                }}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

interface EntryProps {
  item: PublicationQueueItemView;
  onChanged: (galleryChanged: boolean) => Promise<void>;
}

/** Jedna pozycja kolejki: podgląd, opis do skopiowania i akcje. */
function PublicationQueueEntry({ item, onChanged }: EntryProps) {
  const [caption, setCaption] = useState(item.caption ?? item.templateCaption);
  const [source, setSource] = useState<CaptionSource>(item.captionSource ?? "szablon");
  const [busy, setBusy] = useState<"ai" | "publish" | "gallery" | null>(null);
  const title = item.serviceName ?? PUBLICATION_QUEUE_TEXTS.noService;
  const captionId = `publication-caption-${item.id}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(caption);
      toast.success(PUBLICATION_QUEUE_TEXTS.copied);
    } catch {
      toast.error(PUBLICATION_QUEUE_TEXTS.copyFailed);
    }
  };

  const writeWithAi = async () => {
    setBusy("ai");
    try {
      const res = await mutationFetch("/api/ai/content/photo-caption", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitPhotoId: item.id, platform: "instagram" }),
      });
      if (!res.ok) {
        toast.error(await readError(res, PUBLICATION_QUEUE_TEXTS.aiFailed));
        return;
      }
      const body = (await res.json()) as { caption?: unknown };
      if (typeof body.caption !== "string" || !body.caption) {
        toast.error(PUBLICATION_QUEUE_TEXTS.aiFailed);
        return;
      }
      setCaption(body.caption);
      setSource("ai");
    } catch {
      toast.error(PUBLICATION_QUEUE_TEXTS.aiFailed);
    } finally {
      setBusy(null);
    }
  };

  const markPublished = async () => {
    setBusy("publish");
    try {
      const res = await mutationFetch(`/api/visit-photos/${item.id}/published`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption, captionSource: source }),
      });
      if (!res.ok) {
        toast.error(await readError(res, PUBLICATION_QUEUE_TEXTS.markFailed));
        return;
      }
      toast.success(PUBLICATION_QUEUE_TEXTS.markedPublished);
      await onChanged(false);
    } catch {
      toast.error(PUBLICATION_QUEUE_TEXTS.markFailed);
    } finally {
      setBusy(null);
    }
  };

  const addToGallery = async () => {
    setBusy("gallery");
    try {
      const res = await mutationFetch(`/api/visit-photos/${item.id}/gallery`, { method: "POST" });
      if (!res.ok) {
        toast.error(await readError(res, PUBLICATION_QUEUE_TEXTS.addFailed));
        return;
      }
      toast.success(PUBLICATION_QUEUE_TEXTS.addedToGallery);
      await onChanged(true);
    } catch {
      toast.error(PUBLICATION_QUEUE_TEXTS.addFailed);
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="space-y-3 rounded-md border p-3" data-testid="publication-queue-item">
      <div className="flex gap-3">
        {/* Bajty z trasy z kontrolą uprawnień, bez optymalizacji next/image (cache publiczny). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/visit-photos/${item.id}`}
          alt={title}
          className="h-24 w-24 shrink-0 rounded-md border object-cover"
        />
        <div className="space-y-1 text-sm">
          <p className="font-medium">{title}</p>
          {item.sharedAt && (
            <p className="flex items-center gap-1 text-muted-foreground">
              <Check className="h-4 w-4" aria-hidden="true" />
              {PUBLICATION_QUEUE_TEXTS.publishedOn} {new Date(item.sharedAt).toLocaleDateString("pl-PL")}
            </p>
          )}
          {item.inGallery && <p className="text-muted-foreground">{PUBLICATION_QUEUE_TEXTS.inGallery}</p>}
          {!item.social && <p className="text-muted-foreground">{PUBLICATION_QUEUE_TEXTS.galleryOnly}</p>}
        </div>
      </div>

      {item.social && (
        <div className="space-y-2">
          <Label htmlFor={captionId}>{PUBLICATION_QUEUE_TEXTS.captionLabel}</Label>
          <Textarea
            id={captionId}
            value={caption}
            maxLength={2200}
            rows={4}
            onChange={(event) => setCaption(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void copy()} disabled={!caption.trim()}>
              <Copy className="mr-1 h-4 w-4" aria-hidden="true" />
              {PUBLICATION_QUEUE_TEXTS.copy}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void writeWithAi()} disabled={busy !== null}>
              {busy === "ai" ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="mr-1 h-4 w-4" aria-hidden="true" />
              )}
              {PUBLICATION_QUEUE_TEXTS.ai}
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/visit-photos/${item.id}?download=1`} download>
                <Download className="mr-1 h-4 w-4" aria-hidden="true" />
                {PUBLICATION_QUEUE_TEXTS.download}
              </a>
            </Button>
            <Button size="sm" onClick={() => void markPublished()} disabled={busy !== null || !caption.trim()}>
              {busy === "publish" ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="mr-1 h-4 w-4" aria-hidden="true" />
              )}
              {PUBLICATION_QUEUE_TEXTS.markPublished}
            </Button>
          </div>
        </div>
      )}

      {item.gallery && !item.inGallery && (
        <Button variant="outline" size="sm" onClick={() => void addToGallery()} disabled={busy !== null}>
          {busy === "gallery" ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <ImagePlus className="mr-1 h-4 w-4" aria-hidden="true" />
          )}
          {PUBLICATION_QUEUE_TEXTS.addToGallery}
        </Button>
      )}
    </li>
  );
}
