import type { Metadata } from "next";
import { headers } from "next/headers";
import { ConsentLinkAction } from "@/components/consents/consent-link-action";
import { CONFIRM_BUTTON_TEXT, VISIT_CONFIRM_PROMPT_TEXT } from "@/lib/consents/texts";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { resolveClientIp } from "@/lib/trusted-proxies";
import { isVisitLinkEnabled } from "@/lib/visit-link";
import {
  VISIT_LINK_INVALID_MESSAGE,
  VISIT_LINK_RATE_LIMIT_MESSAGE,
  isVisitLinkIpBlocked,
  logVisitLinkEvent,
  lookupVisitLink,
  recordVisitLinkFailure,
  visitConsentPending,
  visitViewRateLimit,
  type VisitView,
} from "@/lib/visit-link-view";
import { CancelVisit } from "./_components/cancel-visit";

/**
 * `/w/<token>` — strona „Twoja wizyta” z linku w SMS-ie albo z ekranu po
 * rezerwacji online. Bez logowania; tylko GET, niczego nie zmienia (bot
 * podglądu linku nie zużywa tokenu). Odwołanie: POST `/api/w/cancel` z tokenem
 * w treści żądania.
 *
 * Nagłówki: `Referrer-Policy: no-referrer` i `X-Robots-Tag` z next.config.ts
 *; strona dynamiczna (`force-dynamic`), więc Next.js wysyła
 * `Cache-Control: no-store`. Metadane stałe, bez danych wizyty i salonu, bez
 * `og:image`: podgląd linku w komunikatorze nie pokaże terminu ani salonu.
 *
 * Każdy nieaktywny przypadek (zły kształt, nieznany, wygasły, unieważniony,
 * stan końcowy wizyty, wyłączona flaga) daje ten sam tekst bez nazwy salonu.
 * Limit 30 podglądów na minutę na IP i 10 nieudanych tokenów na godzinę na IP;
 * App Router nie ustawia statusu 429 dla strony, więc przekroczenie daje stronę
 * z komunikatem limitu (trasa `/api/w/cancel` odpowiada prawdziwym 429).
 */
export const dynamic = "force-dynamic";

const TITLE = "Twoja wizyta — MyHelper";
const DESCRIPTION = "Szczegóły wizyty w salonie.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  openGraph: { type: "website", locale: "pl_PL", siteName: "MyHelper", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

type PageProps = { params: Promise<{ token: string }> };

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 px-4 py-10">
      <h1 className="text-2xl font-semibold">Twoja wizyta</h1>
      {children}
    </main>
  );
}

function Message({ text }: { text: string }) {
  return (
    <Shell>
      <p className="rounded-lg border p-4 text-base" data-testid="visit-link-message">
        {text}
      </p>
    </Shell>
  );
}

function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} godz.` : `${h} godz. ${m} min`;
}

const STATUS_TEXT: Record<VisitView["status"], string> = {
  scheduled: "Zaplanowana",
  in_progress: "W trakcie",
  after: "Po terminie",
};

function amountText(amount: number): string {
  return `${amount.toFixed(2).replace(".", ",")} zł`;
}

function VisitDetails({ view, token, consentPending }: { view: VisitView; token: string; consentPending: boolean }) {
  const date = formatSalonDate(view.startTime, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return (
    <Shell>
      <section className="rounded-lg border p-4" data-testid="visit-link-details">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-base">
          <dt className="text-muted-foreground">Dzień</dt>
          <dd>{date}</dd>
          <dt className="text-muted-foreground">Godzina</dt>
          <dd>{formatSalonTime(view.startTime)}</dd>
          <dt className="text-muted-foreground">Czas trwania</dt>
          <dd>{durationText(view.durationMinutes)}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>{STATUS_TEXT[view.status]}</dd>
        </dl>
      </section>

      <section className="rounded-lg border p-4">
        <h2 className="mb-2 text-lg font-medium">{view.salon.name}</h2>
        {view.salon.address && <p>{view.salon.address}</p>}
        {view.salon.phone && (
          <p>
            Telefon: <a className="underline" href={`tel:${view.salon.phone.replace(/\s+/g, "")}`}>{view.salon.phone}</a>
          </p>
        )}
        {view.salon.link && (
          <p className="mt-2">
            <a className="underline" href={view.salon.link} rel="noreferrer">
              Strona salonu
            </a>
          </p>
        )}
      </section>

      {view.deposit && (
        <section className="rounded-lg border p-4" data-testid="visit-link-deposit">
          <h2 className="mb-2 text-lg font-medium">Zadatek</h2>
          {view.deposit.paid ? (
            <p>Zadatek wpłacony.</p>
          ) : (
            <>
              <p>Kwota: {amountText(view.deposit.amount)}</p>
              {view.deposit.blik && (
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">BLIK na telefon</dt>
                  <dd>{view.deposit.blik.phone}</dd>
                  <dt className="text-muted-foreground">Odbiorca</dt>
                  <dd>{view.deposit.blik.recipient}</dd>
                  <dt className="text-muted-foreground">Tytuł</dt>
                  <dd>{view.deposit.blik.title}</dd>
                </dl>
              )}
            </>
          )}
        </section>
      )}

      {consentPending && (
        <section className="rounded-lg border p-4">
          <ConsentLinkAction
            endpoint="/api/w/consent"
            token={token}
            prompt={VISIT_CONFIRM_PROMPT_TEXT}
            buttonText={CONFIRM_BUTTON_TEXT}
            errorText="Nie udało się teraz potwierdzić. Spróbuj ponownie za chwilę."
            testId="visit-consent-confirm"
          />
        </section>
      )}

      {view.canCancel ? (
        <CancelVisit token={token} />
      ) : (
        <p className="text-muted-foreground">Wizyty, która już się zaczęła, nie można odwołać przez link.</p>
      )}
    </Shell>
  );
}

export default async function VisitLinkPage({ params }: PageProps) {
  const { token } = await params;
  if (!isVisitLinkEnabled()) return <Message text={VISIT_LINK_INVALID_MESSAGE} />;

  const ip = resolveClientIp(await headers()) ?? "unknown";
  const viewLimit = await visitViewRateLimit.checkAsync(ip);
  if (!viewLimit.success || (await isVisitLinkIpBlocked(ip)).blocked) {
    logVisitLinkEvent("rate_limited");
    return <Message text={VISIT_LINK_RATE_LIMIT_MESSAGE} />;
  }

  const lookup = await lookupVisitLink(token);
  if (lookup.kind === "invalid") {
    const failure = await recordVisitLinkFailure(ip);
    if (failure.blocked) {
      logVisitLinkEvent("rate_limited");
      return <Message text={VISIT_LINK_RATE_LIMIT_MESSAGE} />;
    }
    return <Message text={VISIT_LINK_INVALID_MESSAGE} />;
  }

  logVisitLinkEvent("view", {
    appointmentId: lookup.target.appointmentId,
    salonId: lookup.target.salonId,
    tokenId: lookup.target.tokenId,
  });
  // Przycisk zgody tylko przy linku od salonu i zgodzie czekającej na potwierdzenie;
  // błąd odczytu zgody nie zasłania szczegółów wizyty.
  const consentPending = await visitConsentPending(lookup.target).catch(() => false);
  return <VisitDetails view={lookup.view} token={token} consentPending={consentPending} />;
}
