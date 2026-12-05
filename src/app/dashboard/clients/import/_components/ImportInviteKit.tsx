"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Download, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { BookingLinkQr } from "@/components/dashboard/booking-link-qr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSubscription } from "@/hooks/use-subscription";
import {
  INVITE_CARD_HINT,
  INVITE_CARD_PDF_ERROR,
  INVITE_CARD_PDF_HINT,
  INVITE_CARD_PDF_LABEL,
  INVITE_CARD_TITLE,
  INVITE_COPIED_TEXT,
  INVITE_COPY_ERROR_TEXT,
  INVITE_HEADING_PAGE,
  INVITE_HEADING_RESULT,
  INVITE_INTRO_PAGE,
  INVITE_INTRO_RESULT,
  INVITE_LINK_CHECK_TEXT,
  INVITE_LINK_LABEL,
  INVITE_LINK_TITLE,
  INVITE_LOAD_ERROR_TEXT,
  INVITE_NO_SLUG_TEXT,
  INVITE_POST_TITLE,
  INVITE_PRIVACY_TITLE,
  INVITE_READ_ONLY_MESSAGE,
  INVITE_SET_SLUG_LABEL,
  INVITE_WEEK_STEPS,
  INVITE_WEEK_TITLE,
  PRIVACY_SENTENCE_INTRO,
  inviteCardText,
  invitePostText,
  privacySentenceText,
} from "@/lib/client-import/invite-texts";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE, usePublicAppOrigin } from "@/lib/public-app-origin";
import { salonShortUrl } from "@/lib/salon-slug";

/** Jak długo przycisk pokazuje „Skopiowano” po kliknięciu. */
const COPIED_FEEDBACK_MS = 2000;

/** Jedyne zapytanie sekcji (poza stanem planu z useSubscription): slug salonu. */
const SALON_MINE_URL = "/api/salons/mine";

/** Orientacyjna liczba znaków w wierszu pola na telefonie — wysokość pola bez przewijania. */
const CHARS_PER_ROW = 34;

type SalonState = { kind: "loading" } | { kind: "ready"; slug: string | null } | { kind: "error" };

type CopyKey = "link" | "post" | "card" | "privacy";

/** Liczba wierszy pola z tekstem (zapas dla przeglądarek bez `field-sizing: content`). */
function rowsFor(text: string): number {
  return text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_ROW)), 0);
}

/**
 * Sekcja „Zaproś klientki”: link i kod QR salonu, teksty do skopiowania (post,
 * kartka, zdanie do klauzuli RODO) i plan tygodnia przeprowadzki. Na kroku 6
 * importu (`variant="result"`) i w zwiniętej sekcji strony importu (`"page"`).
 *
 * Niczego nie wysyła klientkom i niczego nie loguje: jedyne działania to zapis
 * do schowka po kliknięciu, pobranie PNG/SVG, kartek PDF i otwarcie linku
 * w nowej karcie.
 * Nie czyta danych klientek — tylko slug salonu z `/api/salons/mine`.
 *
 * Domena linku, kodu QR i tekstów A, B, D wyłącznie z `usePublicAppOrigin()`
 * (NEXT_PUBLIC_APP_URL); bez poprawnego adresu — komunikat zamiast nich.
 * Kolejność stanów: tylko do odczytu > błąd ładowania > brak sluga > brak
 * adresu publicznego > gotowe.
 */
export function ImportInviteKit({ variant }: { variant: "result" | "page" }) {
  // undefined na serwerze i przy hydratacji, null = brak poprawnego adresu publicznego.
  const origin = usePublicAppOrigin();
  // Do końca ładowania planu readOnly jest false — link i D czekają na stan planu.
  const { readOnly, loading } = useSubscription();
  const [salon, setSalon] = useState<SalonState>({ kind: "loading" });
  const [copied, setCopied] = useState<CopyKey | null>(null);
  const [cardsPdfBusy, setCardsPdfBusy] = useState(false);

  const linkRef = useRef<HTMLInputElement>(null);
  const postRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLTextAreaElement>(null);
  const privacyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(SALON_MINE_URL, { signal: controller.signal });
        const data: unknown = await res.json();
        if (controller.signal.aborted) return;
        const body = data as { success?: unknown; salon?: { slug?: unknown } | null } | null;
        if (!res.ok || body?.success !== true || !body.salon) {
          setSalon({ kind: "error" });
          return;
        }
        const slug = typeof body.salon.slug === "string" && body.salon.slug !== "" ? body.salon.slug : null;
        setSalon({ kind: "ready", slug });
      } catch {
        // Przerwanie przy odmontowaniu to nie błąd dla właścicielki.
        if (controller.signal.aborted) return;
        setSalon({ kind: "error" });
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const slug = salon.kind === "ready" ? salon.slug : null;
  const url = slug && origin ? salonShortUrl(origin, slug) : null;
  const privacyText = !loading && origin ? privacySentenceText(origin) : null;
  const link = !loading && !readOnly && url !== null && slug !== null ? { url, slug } : null;
  const noPublicOrigin = !loading && !readOnly && salon.kind === "ready" && slug !== null && origin === null;

  async function copy(key: CopyKey, text: string, field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      toast.success(INVITE_COPIED_TEXT);
    } catch {
      // Brak schowka (stara przeglądarka, http, odmowa): zaznaczamy tekst w polu, żeby dało się skopiować ręcznie.
      setCopied(null);
      field.current?.focus();
      field.current?.select();
      toast.error(INVITE_COPY_ERROR_TEXT);
    }
  }

  /** Kartki PDF: generator i jsPDF ładowane dopiero po kliknięciu. Błędy generatora pokazuje on sam (toast). */
  async function downloadCardsPdf(target: { url: string; slug: string }) {
    if (cardsPdfBusy) return;
    setCardsPdfBusy(true);
    try {
      const { downloadInviteCardsPdf } = await import("@/lib/client-import/invite-card-pdf");
      await downloadInviteCardsPdf(target);
    } catch {
      toast.error(INVITE_CARD_PDF_ERROR);
    } finally {
      setCardsPdfBusy(false);
    }
  }

  function copyButton(key: CopyKey, label: string, text: string, field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>) {
    const done = copied === key;
    return (
      <Button
        type="button"
        variant="outline"
        className="min-h-11 self-start"
        onClick={() => void copy(key, text, field)}
        data-testid={`import-invite-copy-${key}`}
      >
        {done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {done ? INVITE_COPIED_TEXT : label}
      </Button>
    );
  }

  const isResult = variant === "result";
  const Heading = isResult ? "h3" : null;
  const BlockHeading = isResult ? "h4" : "h3";
  const headingId = `import-invite-heading-${variant}`;

  return (
    <section
      {...(Heading ? { "aria-labelledby": headingId } : { "aria-label": INVITE_HEADING_PAGE })}
      aria-busy={salon.kind === "loading"}
      className="flex min-w-0 flex-col gap-6 rounded-lg border p-4"
      data-testid="import-invite"
    >
      <div className="flex flex-col gap-2">
        {Heading && (
          <Heading id={headingId} className="text-lg font-semibold">
            {INVITE_HEADING_RESULT}
          </Heading>
        )}
        <p className="text-base">{isResult ? INVITE_INTRO_RESULT : INVITE_INTRO_PAGE}</p>
      </div>

      {readOnly && (
        <p role="status" className="text-base" data-testid="import-invite-read-only">
          {INVITE_READ_ONLY_MESSAGE}
        </p>
      )}

      {!readOnly && salon.kind === "error" && (
        <p role="alert" className="text-sm text-destructive" data-testid="import-invite-load-error">
          {INVITE_LOAD_ERROR_TEXT}
        </p>
      )}

      {!readOnly && salon.kind === "ready" && slug === null && (
        <div className="flex flex-col gap-3" data-testid="import-invite-no-slug">
          <p className="text-base">{INVITE_NO_SLUG_TEXT}</p>
          <Button asChild variant="outline" className="min-h-11 self-start">
            <Link href="/dashboard/settings/booking-link">
              {INVITE_SET_SLUG_LABEL}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
      )}

      {noPublicOrigin && (
        <p role="status" className="text-base" data-testid="import-invite-no-origin">
          {PUBLIC_LINK_UNAVAILABLE_MESSAGE}
        </p>
      )}

      {link && (
        <>
          <div className="flex min-w-0 flex-col gap-3">
            <BlockHeading className="text-base font-semibold">{INVITE_LINK_TITLE}</BlockHeading>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor="import-invite-link">{INVITE_LINK_LABEL}</Label>
              <Input
                id="import-invite-link"
                ref={linkRef}
                readOnly
                value={link.url}
                className="min-h-11 w-full min-w-0 text-base md:text-base"
                data-testid="import-invite-link"
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {copyButton("link", "Kopiuj link", link.url, linkRef)}
              <Button asChild variant="outline" className="min-h-11">
                <a href={link.url} target="_blank" rel="noopener noreferrer" data-testid="import-invite-open">
                  <ExternalLink aria-hidden="true" />
                  Otwórz
                </a>
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{INVITE_LINK_CHECK_TEXT}</p>
            <BookingLinkQr url={link.url} slug={link.slug} />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <BlockHeading className="text-base font-semibold">{INVITE_POST_TITLE}</BlockHeading>
            <InviteTextField id="import-invite-post" title={INVITE_POST_TITLE} text={invitePostText(link.url)} fieldRef={postRef} />
            {copyButton("post", "Kopiuj post", invitePostText(link.url), postRef)}
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <BlockHeading className="text-base font-semibold">{INVITE_CARD_TITLE}</BlockHeading>
            <InviteTextField id="import-invite-card" title={INVITE_CARD_TITLE} text={inviteCardText(link.url)} fieldRef={cardRef} />
            <p className="text-sm text-muted-foreground">{INVITE_CARD_HINT}</p>
            <div className="flex flex-wrap gap-2">
              {copyButton("card", "Kopiuj tekst kartki", inviteCardText(link.url), cardRef)}
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={cardsPdfBusy}
                aria-busy={cardsPdfBusy}
                onClick={() => void downloadCardsPdf({ url: link.url, slug: link.slug })}
                data-testid="import-invite-card-pdf"
              >
                <Download aria-hidden="true" />
                {INVITE_CARD_PDF_LABEL}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{INVITE_CARD_PDF_HINT}</p>
          </div>
        </>
      )}

      {privacyText !== null && (
        <div className="flex min-w-0 flex-col gap-2">
          <BlockHeading className="text-base font-semibold">{INVITE_PRIVACY_TITLE}</BlockHeading>
          <p className="text-sm text-muted-foreground">{PRIVACY_SENTENCE_INTRO}</p>
          <InviteTextField id="import-invite-privacy" title={INVITE_PRIVACY_TITLE} text={privacyText} fieldRef={privacyRef} />
          {copyButton("privacy", "Kopiuj zdanie", privacyText, privacyRef)}
        </div>
      )}

      {!readOnly && (
        <div className="flex flex-col gap-2">
          <BlockHeading className="text-base font-semibold">{INVITE_WEEK_TITLE}</BlockHeading>
          <ul className="list-disc space-y-1 pl-5 text-base" data-testid="import-invite-week">
            {INVITE_WEEK_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Tekst do skopiowania w polu tylko do odczytu: na iOS uchwyty zaznaczania
 * i kopiowania działają pewnie tylko w polu formularza. Bez `disabled`
 * (zaznaczanie musi działać) i bez uchwytu zmiany rozmiaru.
 */
function InviteTextField({
  id,
  title,
  text,
  fieldRef,
}: {
  id: string;
  title: string;
  text: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
}) {
  return (
    <Textarea
      ref={fieldRef}
      readOnly
      value={text}
      rows={rowsFor(text)}
      aria-label={title}
      className="resize-none text-base md:text-base"
      data-testid={id}
      onFocus={(e) => e.currentTarget.select()}
    />
  );
}
