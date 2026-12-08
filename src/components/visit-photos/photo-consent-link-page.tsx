"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { mutationFetch } from "@/lib/api-client";
import { PHOTO_CONSENT_PURPOSES, type PhotoConsentPurpose } from "@/lib/consents/constants";
import {
  PHOTO_CONSENT_COMMON,
  PHOTO_PROCESSING_PRIVACY_HREF,
  photoConsentScopeText,
  photoProcessingInfo,
} from "@/lib/consents/texts";

/** Ścieżka strony bez fragmentu — po odczycie tokenu pasek adresu i historia nie trzymają linku. */
const PAGE_PATH = "/zdjecie";
const LINK_ENDPOINT = "/api/visit-photos/link";
const PHOTO_ENDPOINT = "/api/visit-photos/link/photo";
/** Kształt tokenu (jak CONSENT_CONFIRM_TOKEN_PATTERN): zły fragment nie idzie do serwera. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const INVALID_TEXT = "Ten link nie działa. Sprawdź, czy skopiowano go w całości.";
const EXPIRED_TEXT = "Ten link wygasł. Jeśli chcesz zdecydować o zdjęciu, poproś salon o nowy link.";
const WITHDRAWN_TEXT = "Zgoda na to zdjęcie została już wycofana, a zdjęcie usunięte.";
const ERROR_TEXT = "Nie udało się teraz otworzyć strony. Spróbuj ponownie za chwilę.";
const SAVE_ERROR_TEXT = "Nie udało się teraz zapisać. Spróbuj ponownie za chwilę.";

type View =
  | { kind: "loading" }
  | { kind: "message"; text: string }
  // Token przy widokach z formularzem: stan z jednego setView po odpowiedzi, bez setState w ciele efektu.
  | { kind: "pending"; salonName: string; salonContact: string; token: string }
  | { kind: "active"; salonName: string; salonContact: string | null; token: string; preview: boolean }
  | { kind: "decided"; photoDeleted: boolean; withdrawalUrl: string | null; withdrawalEmailed: boolean }
  | { kind: "withdrawnNow" };

type ApiBody = { success?: boolean; error?: unknown; data?: Record<string, unknown> } | null;

/** Odczyt tokenu z fragmentu i natychmiastowe wyczyszczenie adresu (token nie zostaje w historii). */
function takeTokenFromFragment(): string | null {
  const raw = window.location.hash.replace(/^#/, "");
  if (raw) window.history.replaceState(null, "", PAGE_PATH);
  return TOKEN_SHAPE.test(raw) ? raw : null;
}

async function postLink(body: Record<string, unknown>): Promise<{ ok: boolean; body: ApiBody }> {
  const res = await mutationFetch(LINK_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, body: (await res.json().catch(() => null)) as ApiBody };
}

function errorOf(body: ApiBody, fallback: string): string {
  return typeof body?.error === "string" ? body.error : fallback;
}

/** Miniatura zdjęcia z trasy, która sprawdza token po stronie serwera (POST, token w treści). */
function PhotoPreview({ token }: { token: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    const controller = new AbortController();
    mutationFetch(PHOTO_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("photo");
        url = URL.createObjectURL(await res.blob());
        setSrc(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [token]);

  if (failed) return <p className="text-muted-foreground text-sm">Nie udało się wczytać zdjęcia.</p>;
  if (!src) return <div className="bg-muted h-64 w-full animate-pulse rounded-lg" role="status" aria-label="Wczytywanie zdjęcia" />;
  // Obraz z pamięci (blob:), bez optymalizacji next/image.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="Zdjęcie z Twojej wizyty" className="max-h-96 w-full rounded-lg object-contain" data-testid="photo-preview" />;
}

/** Akapit informacji z adresem polityki prywatności zamienionym na odnośnik. */
function ProcessingParagraph({ text }: { text: string }) {
  const parts = text.split(PHOTO_PROCESSING_PRIVACY_HREF);
  return (
    <p>
      {parts.map((part, index) => (
        <span key={index}>
          {part}
          {index < parts.length - 1 && (
            <a href={PHOTO_PROCESSING_PRIVACY_HREF} className="underline" target="_blank" rel="noopener noreferrer">
              {PHOTO_PROCESSING_PRIVACY_HREF}
            </a>
          )}
        </span>
      ))}
    </p>
  );
}

/** Informacja o przetwarzaniu (art. 13, W3) — rozwijana, przy polach zgody i przy wycofaniu. */
function ProcessingInfo({ salonName, salonContact }: { salonName: string; salonContact: string | null }) {
  return (
    <details className="rounded-lg border p-3 text-sm" data-testid="photo-processing-info">
      <summary className="cursor-pointer font-medium">Jak salon i MyHelper używają Twoich danych</summary>
      <div className="mt-2 flex flex-col gap-2">
        {photoProcessingInfo(salonName, salonContact).map((paragraph) => (
          <ProcessingParagraph key={paragraph} text={paragraph} />
        ))}
      </div>
    </details>
  );
}

function DecisionForm({
  token,
  salonName,
  salonContact,
  onDone,
}: {
  token: string;
  salonName: string;
  salonContact: string;
  onDone: (view: View) => void;
}) {
  const [granted, setGranted] = useState<ReadonlySet<PhotoConsentPurpose>>(new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cardGranted = granted.has("zdjecie_karta");

  function toggle(purpose: PhotoConsentPurpose, checked: boolean) {
    setGranted((current) => {
      const next = new Set(current);
      if (checked) next.add(purpose);
      else next.delete(purpose);
      // Zgoda „karta” jest warunkiem pozostałych (A4-Z): jej odznaczenie odznacza też je.
      if (!next.has("zdjecie_karta")) {
        next.delete("zdjecie_social");
        next.delete("zdjecie_galeria");
      }
      return next;
    });
  }

  async function submit() {
    setSending(true);
    setError(null);
    try {
      const { ok, body } = await postLink({ action: "decide", token, granted: [...granted] });
      const data = body?.data;
      if (ok && body?.success && data) {
        onDone({
          kind: "decided",
          photoDeleted: data.photoDeleted === true,
          withdrawalUrl: typeof data.withdrawalUrl === "string" ? data.withdrawalUrl : null,
          withdrawalEmailed: data.withdrawalEmailed === true,
        });
        return;
      }
      setError(errorOf(body, SAVE_ERROR_TEXT));
    } catch {
      setError(SAVE_ERROR_TEXT);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="photo-decision">
      <p className="text-base">{salonName} pyta, co może zrobić z tym zdjęciem. Zdecyduj osobno o każdym miejscu.</p>
      <PhotoPreview token={token} />
      <p className="text-sm">{PHOTO_CONSENT_COMMON}</p>
      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">Zgody na to zdjęcie</legend>
        {PHOTO_CONSENT_PURPOSES.map((purpose) => {
          const dependent = purpose !== "zdjecie_karta";
          const id = `photo-consent-${purpose}`;
          return (
            <div key={purpose} className="flex items-start gap-3">
              <Checkbox
                id={id}
                checked={granted.has(purpose)}
                disabled={sending || (dependent && !cardGranted)}
                onChange={(event) => toggle(purpose, event.currentTarget.checked)}
                data-testid={id}
              />
              <label htmlFor={id} className="text-sm leading-snug">
                {photoConsentScopeText(purpose, salonName)}
              </label>
            </div>
          );
        })}
      </fieldset>
      <p className="text-sm">
        Bez zaznaczenia zgody na zachowanie zdjęcia w karcie zdjęcie zostanie od razu usunięte. Wycofanie zgody
        później usuwa całe zdjęcie, a nie pojedyncze miejsce.
      </p>
      <ProcessingInfo salonName={salonName} salonContact={salonContact} />
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button onClick={submit} disabled={sending} aria-busy={sending} data-testid="photo-decision-submit">
        {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />}
        {granted.size > 0 ? "Zapisz moją decyzję" : "Nie zgadzam się, usuń zdjęcie"}
      </Button>
    </div>
  );
}

function WithdrawForm({
  token,
  salonName,
  salonContact,
  preview,
  onDone,
}: {
  token: string;
  salonName: string;
  /** null: salon bez kontaktu w profilu — wycofanie działa, informacja kieruje przez MyHelper. */
  salonContact: string | null;
  /** false przy wyłączonej funkcji zdjęć: wycofanie bez podglądu (miniatura jest za flagą). */
  preview: boolean;
  onDone: (view: View) => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSending(true);
    setError(null);
    try {
      const { ok, body } = await postLink({ action: "withdraw", token });
      if (ok && body?.success) {
        onDone({ kind: "withdrawnNow" });
        return;
      }
      setError(errorOf(body, SAVE_ERROR_TEXT));
    } catch {
      setError(SAVE_ERROR_TEXT);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="photo-withdraw">
      <p className="text-base">
        Tu wycofasz zgodę na to zdjęcie z wizyty w {salonName}. Wycofanie od razu usuwa całe zdjęcie: z karty,
        z galerii i z serwisu MyHelper. Salon usunie je też ze swoich profili w mediach społecznościowych.
      </p>
      {preview && <PhotoPreview token={token} />}
      <ProcessingInfo salonName={salonName} salonContact={salonContact} />
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button onClick={submit} disabled={sending} aria-busy={sending} data-testid="photo-withdraw-submit">
        {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />}
        Wycofuję zgodę
      </Button>
    </div>
  );
}

function DecidedMessage({ view }: { view: Extract<View, { kind: "decided" }> }) {
  if (view.photoDeleted || !view.withdrawalUrl) {
    return <Message text="Zapisaliśmy Twoją decyzję. Zdjęcie zostało usunięte." />;
  }
  return (
    <div className="flex flex-col gap-3" role="status" data-testid="photo-decided">
      <p className="rounded-lg border p-4 text-base">Zapisaliśmy Twoją decyzję.</p>
      <p className="text-sm">
        Zgodę wycofasz w każdej chwili tym linkiem. Zachowaj go{view.withdrawalEmailed ? " — wysłaliśmy go też e-mailem" : ""}.
      </p>
      <p className="break-all rounded-lg border p-3 font-mono text-sm" data-testid="photo-withdrawal-url">
        {view.withdrawalUrl}
      </p>
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <p className="rounded-lg border p-4 text-base" role="status" data-testid="photo-message">
      {text}
    </p>
  );
}

/**
 * Strona `/zdjecie#<token>` po stronie przeglądarki: token z fragmentu (zaraz usuwany z adresu),
 * stan z `POST /api/visit-photos/link` (`open`), miniatura przez POST, decyzja albo wycofanie
 * dopiero po kliknięciu (nagłówek CSRF z `mutationFetch`). Pola zgody: nic nie jest zaznaczone
 * z góry, „social” i „galeria” dostępne dopiero ze zgodą „karta”.
 */
export function PhotoConsentLinkPage() {
  const [view, setView] = useState<View>({ kind: "loading" });

  useEffect(() => {
    const found = takeTokenFromFragment();
    let cancelled = false;
    // Zły fragment: bez żądania; komunikat ustawia ten sam łańcuch co odpowiedź trasy.
    const opened = found ? postLink({ action: "open", token: found }) : Promise.resolve(null);
    opened
      .then((result) => {
        if (cancelled) return;
        if (!found || !result) {
          setView({ kind: "message", text: INVALID_TEXT });
          return;
        }
        const { ok, body } = result;
        const data = body?.data;
        if (!ok || !body?.success || !data) {
          setView({ kind: "message", text: errorOf(body, ERROR_TEXT) });
          return;
        }
        const salonName = typeof data.salonName === "string" ? data.salonName : "";
        const salonContact = typeof data.salonContact === "string" ? data.salonContact.trim() : "";
        // Decyzja tylko z kontaktem do salonu (informacja art. 13 byłaby niepełna); wycofanie zawsze
        // (art. 7 ust. 3) — bez kontaktu informacja kieruje do salonu przez MyHelper.
        if (data.status === "pending" && salonName && salonContact) {
          setView({ kind: "pending", salonName, salonContact, token: found });
        } else if (data.status === "active" && salonName) {
          setView({ kind: "active", salonName, salonContact: salonContact || null, token: found, preview: data.preview !== false });
        }
        else if (data.status === "expired") setView({ kind: "message", text: EXPIRED_TEXT });
        else if (data.status === "withdrawn") setView({ kind: "message", text: WITHDRAWN_TEXT });
        else setView({ kind: "message", text: INVALID_TEXT });
      })
      .catch(() => {
        if (!cancelled) setView({ kind: "message", text: ERROR_TEXT });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">Zdjęcie z wizyty</h1>
      {view.kind === "loading" && <Loader2 className="h-6 w-6 animate-spin" role="status" aria-label="Wczytywanie" />}
      {view.kind === "message" && <Message text={view.text} />}
      {view.kind === "pending" && (
        <DecisionForm token={view.token} salonName={view.salonName} salonContact={view.salonContact} onDone={setView} />
      )}
      {view.kind === "active" && (
        <WithdrawForm
          token={view.token}
          salonName={view.salonName}
          salonContact={view.salonContact}
          preview={view.preview}
          onDone={setView}
        />
      )}
      {view.kind === "decided" && <DecidedMessage view={view} />}
      {view.kind === "withdrawnNow" && <Message text="Zgoda wycofana. Zdjęcie zostało usunięte." />}
    </main>
  );
}
